import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { releaseAssetBaseUrl, renderInstaller } from './self-host-release.mjs';
import { assertUnusedProject } from './self-host-safety.mjs';

// Release acceptance: what an operator does with a release, on a built image.
//
//   pnpm release:acceptance -- --image <ref> [--from v0.2.1]
//     --scenario fresh|upgrade|all   fresh install, or upgrade then backup and restore (default all)
//     --revision <40 hex>            commit the image must report (default: its revision label)
//     --output <file>                also write the JSON receipt here
//
// It drives the public HTTP API: sign-in by emailed code, page, upload, publish,
// search and download. It needs Docker Compose, bash and python3 (the documented
// restore uses it), never builds or pushes an image, and refuses to touch a
// Compose project that already exists. All credentials are generated per run.

const root = resolve(import.meta.dirname, '..');
const PORTS = { app: 4450, api: 4451, storage: 9360, mail: 8461 };
const APP = `http://127.0.0.1:${PORTS.app}`;
const API = `http://127.0.0.1:${PORTS.api}`;
const STORAGE = `http://127.0.0.1:${PORTS.storage}`;
const MAIL = `http://127.0.0.1:${PORTS.mail}`;
const SCENARIOS = ['fresh', 'upgrade', 'all'];
const OVERRIDE_FILE = 'docker-compose.override.yml';
const RELEASE_VERSION = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function parseAcceptanceArgs(argv, defaultFrom) {
  const { values } = parseArgs({
    args: argv.filter((arg) => arg !== '--'),
    options: {
      image: { type: 'string' },
      from: { type: 'string', default: defaultFrom },
      scenario: { type: 'string', default: 'all' },
      revision: { type: 'string' },
      output: { type: 'string' },
    },
  });
  if (!/^[a-z0-9][\w./:@-]*$/.test(values.image ?? ''))
    throw new Error('--image must name a container image, for example ghcr.io/lord007tn/nibleaf:v0.2.1');
  if (!RELEASE_VERSION.test(values.from ?? '')) throw new Error('--from must be a published release such as v0.2.1');
  if (!SCENARIOS.includes(values.scenario)) throw new Error(`--scenario must be one of ${SCENARIOS.join(', ')}`);
  if (values.revision !== undefined && !/^[0-9a-f]{40}$/.test(values.revision)) throw new Error('--revision must be a full 40-character commit');
  return { image: values.image, from: values.from, scenario: values.scenario, revision: values.revision, output: values.output };
}

/** A release image is tested with the Compose file its users download; any other image
 *  with the template the next release will be made from. */
export function candidateComposePath(image, version) {
  const tag = /:([\w.-]+)$/.exec(image.split('@', 1)[0])?.[1];
  return tag === version ? 'release/published/docker-compose.yml' : 'docker-compose.prod.yml';
}

export async function candidateInstaller(composePath, version, digest, load = (path) => readFile(join(root, path), 'utf8')) {
  const path = composePath === 'release/published/docker-compose.yml' ? 'release/published/install.sh' : 'scripts/install.sh';
  const template = await load(path);
  assert.ok(template.includes('NIBLEAF_ANSWERS_FILE'), `${path} does not support NIBLEAF_ANSWERS_FILE. Check the installer copied for this release.`);
  return { path, installer: renderInstaller(template, version, digest) };
}

/** What the shipped Compose file leaves to the operator: loopback ports, a mail
 *  server, and (for an image that is not a release yet) which image to run.
 *  JSON is valid YAML, so no value can break out of its string. */
export function composeOverride({ image } = {}) {
  const run = image ? { image, pull_policy: 'never' } : {};
  const services = {
    server: { ...run, ports: [`127.0.0.1:${PORTS.api}:4311`] },
    maxio: { ports: [`127.0.0.1:${PORTS.storage}:9000`] },
    mailpit: { image: 'axllent/mailpit:v1.27', ports: [`127.0.0.1:${PORTS.mail}:8025`] },
  };
  if (image) for (const service of ['migrate', 'worker', 'app']) services[service] = { ...run };
  return `${JSON.stringify({ services }, null, 2)}\n`;
}

/** One Compose file that merges the given files, the later ones over the earlier. */
export const includeFiles = (...path) => `${JSON.stringify({ include: [{ path }] }, null, 2)}\n`;

export function generateSecrets(random = randomBytes) {
  const hex = (bytes) => random(bytes).toString('hex');
  return {
    BETTER_AUTH_SECRET: hex(32),
    INTERNAL_API_SECRET: hex(32),
    POSTGRES_PASSWORD: hex(24),
    STORAGE_ACCESS_KEY_ID: `nibleaf-${hex(8)}`,
    STORAGE_SECRET_ACCESS_KEY: hex(32),
    WORKBENCH_PASS: hex(24),
  };
}

/** The operator's `.env`. It is written once and kept through the upgrade and the restore. */
export function environmentFile(version, secrets) {
  return Object.entries({
    NIBLEAF_VERSION: version,
    APP_URL: APP,
    NIBLEAF_BIND: '127.0.0.1',
    APP_PORT: PORTS.app,
    STORAGE_PUBLIC_ENDPOINT: STORAGE,
    STORAGE_PUBLIC_URL: `${STORAGE}/nibleaf`,
    EMAIL_FROM: 'nibleaf@example.test',
    SMTP_URL: 'smtp://mailpit:1025',
    WORKBENCH_USER: 'admin',
    ...secrets,
  })
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');
}

/** Removes every known secret, and anything shaped like a credential, from text that will be printed. */
export function createRedactor(secrets = []) {
  const known = new Set(secrets.filter(Boolean));
  const redact = (text) => {
    let safe = String(text);
    for (const secret of [...known].sort((a, b) => b.length - a.length)) safe = safe.replaceAll(secret, '[redacted]');
    return safe
      .replace(/(:\/\/[^\s/:@]*):[^\s/@]+@/g, '$1:[redacted]@')
      .replace(/(session_token=)[^\s;"',]+/gi, '$1[redacted]')
      .replace(/(X-Amz-(?:Signature|Credential|Security-Token)=)[^\s&"']+/gi, '$1[redacted]')
      .replace(/(\/assets\/upload\/)[\w-]+/g, '$1[redacted]');
  };
  redact.add = (...values) => {
    // Shorter values (a cookie set to "true") would blank out ordinary words.
    for (const value of values) if (value?.length >= 6) known.add(value);
  };
  return redact;
}

/** Runs named steps and keeps the receipt. `step` stops the scenario on failure;
 *  `check` records the failure and lets the later, independent checks run. */
export function createRecorder({ redact, now = Date.now, log = () => undefined }) {
  const scenarios = [];
  const open = (name) => {
    const scenario = { name, status: 'passed', steps: [] };
    scenarios.push(scenario);
    const run = async (stepName, action) => {
      const started = now();
      try {
        const value = await action();
        scenario.steps.push({ name: stepName, status: 'passed', durationMs: now() - started });
        log(`ok   ${name}: ${stepName}`);
        return { value };
      } catch (error) {
        const message = redact(error instanceof Error ? error.message : error);
        scenario.status = 'failed';
        scenario.steps.push({ name: stepName, status: 'failed', durationMs: now() - started, error: message });
        log(`FAIL ${name}: ${stepName}\n     ${message.replaceAll('\n', '\n     ')}`);
        return { failed: true };
      }
    };
    return {
      check: async (stepName, action) => {
        await run(stepName, action);
      },
      step: async (stepName, action) => {
        const result = await run(stepName, action);
        // The cause is already in the receipt, redacted. Never attach the original error.
        if (result.failed) throw new Error(`${name} stopped at: ${stepName}`);
        return result.value;
      },
    };
  };
  return {
    scenario: open,
    skip: (name, reason) => scenarios.push({ name, status: 'skipped', reason, steps: [] }),
    receipt: (details) => ({
      schemaVersion: 1,
      status: scenarios.length > 0 && scenarios.every((scenario) => scenario.status === 'passed') ? 'passed' : 'failed',
      ...details,
      scenarios,
    }),
  };
}

/** The backup, preparation, restore and start commands exactly as the operator guide prints them, so a mistake
 *  there fails here. Only the values the guide tells the operator to set are filled in.
 *  Each block must work in a shell of its own, so they are returned separately. */
export function documentedRestoreCommands(markdown, values) {
  const sections = markdown.replaceAll('\r\n', '\n').split(/^## /m);
  const only = (what, text, heading = 'Test a restore') => {
    const blocks = sections
      .filter((part) => part.startsWith(`${heading}\n`))
      .flatMap((part) => [...part.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((match) => match[1]));
    const found = blocks.filter((block) => block.replace(/^[ \t]*#.*$/gm, '').includes(text));
    if (found.length !== 1) throw new Error(`Expected one ${what} block under "${heading}" in the backup guide, found ${found.length}`);
    return found[0];
  };
  const backup = only('backup', 'pg_dump', 'Create a backup');
  const restore = only('restore', 'pg_restore');
  let preparation = only('preparation', 'RESTORE_DIR=');
  for (const [name, value] of Object.entries(values)) {
    const lines = [...preparation.matchAll(new RegExp(`^(\\s*(?:export )?${name}=).*$`, 'gm'))];
    if (lines.length !== 1) throw new Error(`The preparation block must set ${name} once, found ${lines.length}`);
    preparation = preparation.replace(lines[0][0], () => `${lines[0][1]}'${value.replaceAll("'", "'\\''")}'`);
  }
  return { backup, preparation, restore, start: only('start', ' up -d\n') };
}

export function assertListedChecksum(checksums, filename, contents) {
  const expected = checksums
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .find(([, name]) => name === filename)?.[0];
  assert.ok(expected, `SHA256SUMS does not list ${filename}`);
  assert.equal(sha256(contents), expected, `${filename} does not match SHA256SUMS`);
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** A real 16x16 PNG with random pixels, so every upload has its own checksum. */
export function randomPng(random = randomBytes) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.from([0, 0, 0, 16, 0, 0, 0, 16, 8, 2, 0, 0, 0]);
  const rows = Buffer.concat(Array.from({ length: 16 }, () => Buffer.concat([Buffer.from([0]), random(48)])));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Letters only, so every search tokenizer keeps it whole. */
const randomWord = () =>
  `quokka${randomBytes(6)
    .toString('hex')
    .replace(/\d/g, (digit) => 'ghijklmnop'[digit])}`;

/** v0.2.1 cannot upload to its own bundled storage: maxio reads the encoded separators in
 *  X-Amz-SignedHeaders as part of one name and answers 403 (#377, fixed after v0.2.1 by
 *  #378 and #407). The signature stays valid when they are written literally. */
export const withLiteralSignedHeaders = (url) =>
  url.replace(/(X-Amz-SignedHeaders=)([^&]+)/, (_, name, value) => name + value.replaceAll(/%3B/gi, ';'));

const until = async (what, probe, timeoutMs = 90_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 1000));
  }
  throw new Error(`${what} did not happen within ${timeoutMs / 1000} s`);
};

/** Only what Docker needs. The caller's shell must not change the operator's Compose settings. */
const processEnvironment = (extra) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|HOME|USER|TMPDIR|XDG_RUNTIME_DIR|DOCKER_\w+)$/.test(key))),
  ...extra,
});

function execute(what, command, args, { cwd, env, timeout = 600_000 } = {}) {
  try {
    return execFileSync(command, args, {
      cwd,
      env: processEnvironment(env),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
    });
  } catch (error) {
    // `error.message` repeats the command line; keep only the program's own last lines.
    const tail = `${error.stderr ?? ''}`.trim().split('\n').slice(-25).join('\n');
    throw new Error(`${what} failed (${error.code === 'ETIMEDOUT' ? 'timed out' : `exit ${error.status}`})${tail ? `\n${tail}` : ''}`);
  }
}

/** One Compose installation in its own directory, as the guided installer leaves it. */
function installation(directory, project, files = `docker-compose.yml:${OVERRIDE_FILE}`) {
  const env = { COMPOSE_PROJECT_NAME: project, COMPOSE_FILE: files };
  const compose = (what, ...args) => execute(what, 'docker', ['compose', ...args], { cwd: directory, env });
  return {
    directory,
    env,
    compose,
    start: () => compose('docker compose up', 'up', '-d', '--wait', '--wait-timeout', '300'),
    logs: () =>
      ['migrate', 'server', 'worker', 'app']
        .map((service) => compose('docker compose logs', 'logs', '--no-color', '--tail', '40', service))
        .join('\n'),
    remove: () => {
      compose('docker compose down', '--profile', '*', 'down', '--volumes', '--remove-orphans', '--timeout', '10');
      // The documented restore creates this volume itself, outside Compose.
      execute('docker volume rm', 'docker', ['volume', 'rm', '--force', `${project}_nibleaf-maxio`]);
    },
  };
}

function client(redact) {
  const request = async (target, { method = 'GET', json, body, headers = {}, cookie, expect = [200] } = {}) => {
    const url = new URL(target, APP);
    const response = await fetch(url, {
      method,
      body: json === undefined ? body : JSON.stringify(json),
      headers: {
        Origin: APP,
        ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(cookie && url.origin === APP ? { Cookie: cookie } : {}),
        ...headers,
      },
      signal: AbortSignal.timeout(60_000),
    });
    if (!expect.includes(response.status)) {
      const problem = await response.text().catch(() => '');
      throw new Error(`${method} ${url.pathname} answered ${response.status}: ${problem.slice(0, 500)}`);
    }
    return response;
  };
  const data = async (target, options) => (await (await request(target, options)).json()).data;

  const signIn = async (email) => {
    await fetch(`${MAIL}/api/v1/messages`, { method: 'DELETE' });
    await request('/api/auth/email-otp/send-verification-otp', { method: 'POST', json: { email, type: 'sign-in' } });
    const otp = await until('The sign-in code email', async () => {
      const { messages = [] } = await (await fetch(`${MAIL}/api/v1/messages`)).json();
      for (const { ID, To } of messages) {
        if (!To?.some(({ Address }) => Address === email)) continue;
        const message = await (await fetch(`${MAIL}/api/v1/message/${ID}`)).json();
        const code = /\b(\d{6})\b/.exec(`${message.Subject} ${message.Text}`)?.[1];
        if (code) return code;
      }
    });
    redact.add(otp);
    // Releases before the terms check ignore acceptTerms.
    const response = await request('/api/auth/sign-in/email-otp', { method: 'POST', json: { email, otp, acceptTerms: true } });
    const pairs = response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]);
    for (const pair of pairs) {
      const value = pair.slice(pair.indexOf('=') + 1);
      redact.add(value, decodeURIComponent(value), value.split('.')[0]);
    }
    assert.ok(
      pairs.some((pair) => pair.includes('session_token=')),
      'Sign-in did not set a session cookie',
    );
    return pairs.join('; ');
  };

  return {
    signIn,
    health: async (expectedRevision) => {
      const health = await (await request(`${API}/health`)).json();
      assert.equal(health.status, 'ok', 'The API is not healthy');
      assert.equal(health.revision, expectedRevision, `The API reports revision ${health.revision}, expected ${expectedRevision}`);
    },
    starterSite: (cookie) =>
      until('The starter site', async () => {
        const id = (await data('/api/app/projects', { cookie }))[0]?.id;
        return id && (await data(`/api/app/projects/${id}/deployments/latest`, { cookie })) ? id : undefined;
      }),
    upload: async ({ cookie, projectId, onKnownUploadBug }) => {
      const bytes = randomPng();
      const file = { contentType: 'image/png', size: bytes.length };
      const assets = `/api/app/projects/${projectId}/assets`;
      const { key, uploadUrl } = await data(`${assets}/presign`, { method: 'POST', cookie, json: { filename: 'acceptance.png', ...file } });
      // v0.2.1 answers with a signed storage URL; later releases with a path on the app.
      const put = (url) => request(url, { method: 'PUT', cookie, body: bytes, headers: { 'Content-Type': file.contentType }, expect: [200, 204] });
      try {
        await put(uploadUrl);
      } catch (error) {
        // Only the previous release may use this: the candidate's own upload must simply work.
        if (!(onKnownUploadBug && error.message.includes('SignatureDoesNotMatch'))) throw error;
        await put(withLiteralSignedHeaders(uploadUrl));
        onKnownUploadBug();
      }
      const asset = await data(`${assets}/confirm`, { method: 'POST', cookie, json: { key, ...file }, expect: [201] });
      return { url: asset.url, sha256: sha256(bytes) };
    },
    createPage: ({ cookie, projectId, word, asset }) =>
      data(`/api/app/projects/${projectId}/pages`, {
        method: 'POST',
        cookie,
        json: { title: `Acceptance ${word}`, content: `The word on this page is ${word}.\n\n![Acceptance image](${asset.url})\n` },
        expect: [201],
      }),
    publish: async ({ cookie, projectId }) => {
      const deployments = `/api/app/projects/${projectId}/deployments`;
      const { id } = await data(deployments, { method: 'POST', cookie, json: { message: 'Release acceptance' }, expect: [201] });
      await until(
        'The publish',
        async () => {
          const deployment = await data(`${deployments}/${id}`, { cookie });
          if (deployment.status === 'FAILED') throw new Error(`The publish failed: ${deployment.error ?? 'no reason recorded'}`);
          return deployment.status === 'READY';
        },
        180_000,
      );
    },
    // Reader checks are anonymous on purpose: a published site is public.
    readPage: async ({ projectId, page, word }) => {
      const html = await (await request(`/sites/${projectId}/${page.path}`)).text();
      assert.ok(html.includes(`The word on this page is ${word}`), 'The published page does not contain its text');
    },
    search: async ({ projectId, page, word }) => {
      const { hits } = await data(`/api/public/sites/${projectId}/search?q=${word}`);
      assert.ok(
        hits.some((hit) => hit.id === page.id),
        `Search returned ${hits.length} results without the published page`,
      );
    },
    download: async ({ asset }) => {
      const bytes = Buffer.from(await (await request(asset.url)).arrayBuffer());
      assert.equal(sha256(bytes), asset.sha256, 'The downloaded file differs from the uploaded one');
    },
    session: async ({ cookie, projectId }) => {
      const projects = await data('/api/app/projects', { cookie });
      assert.ok(
        projects.some((project) => project.id === projectId),
        'The session no longer lists its site',
      );
    },
  };
}

const verifyPublished = async (scenario, http, published, label) => {
  await scenario.check(`${label}: read the page`, () => http.readPage(published));
  await scenario.check(`${label}: search`, () => http.search(published));
  await scenario.check(`${label}: download the file`, () => http.download(published));
};

/** Create, upload, publish, then read it back as a visitor. */
const publishJourney = async (scenario, http, { cookie, projectId }, label, { onKnownUploadBug } = {}) => {
  const word = randomWord();
  const asset = await scenario.step(`${label}: upload an image`, () => http.upload({ cookie, projectId, onKnownUploadBug }));
  const page = await scenario.step(`${label}: create a page`, () => http.createPage({ cookie, projectId, word, asset }));
  await scenario.step(`${label}: publish`, () => http.publish({ cookie, projectId }));
  const published = { projectId, page, word, asset };
  await verifyPublished(scenario, http, published, label);
  return published;
};

const signUp = async (scenario, http, label) => {
  const email = `acceptance-${randomBytes(6).toString('hex')}@example.test`;
  const cookie = await scenario.step(`${label}: sign up with an emailed code`, () => http.signIn(email));
  const projectId = await scenario.step(`${label}: starter site goes live`, () => http.starterSite(cookie));
  return { email, cookie, projectId };
};

const inspectImage = (image) => {
  const [details] = JSON.parse(execute('docker image inspect', 'docker', ['image', 'inspect', image]));
  return {
    ref: image,
    digest: details.RepoDigests?.[0]?.split('@')[1] ?? details.Id,
    revision: details.Config.Labels?.['org.opencontainers.image.revision'] ?? null,
  };
};

const download = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

async function main() {
  const manifest = JSON.parse(await readFile(join(root, 'release', 'self-host.json'), 'utf8'));
  const options = parseAcceptanceArgs(process.argv.slice(2), manifest.upgradeFrom);
  const projects = { fresh: 'nibleaf-acceptance-fresh', upgrade: 'nibleaf-acceptance-upgrade', restore: 'nibleaf-acceptance-restore' };
  for (const project of Object.values(projects)) assertUnusedProject(project);

  const secrets = generateSecrets();
  const redact = createRedactor(Object.values(secrets));
  const recorder = createRecorder({ redact, log: (line) => process.stderr.write(`${line}\n`) });
  const http = client(redact);
  const started = Date.now();
  const workspace = await mkdtemp(join(tmpdir(), 'nibleaf-acceptance-'));
  const owned = [];
  const details = { image: { ref: options.image }, from: null };

  const installPrevious = async (project, compose, version) => {
    const directory = join(workspace, project);
    await mkdir(directory, { mode: 0o700 });
    await writeFile(join(directory, 'docker-compose.yml'), compose);
    await writeFile(join(directory, OVERRIDE_FILE), composeOverride());
    await writeFile(join(directory, '.env'), environmentFile(version, secrets), { mode: 0o600 });
    const stack = installation(directory, project);
    owned.push(stack);
    return stack;
  };
  /** A failed scenario ends here. Service logs are printed only after redaction. */
  const attempt = async (stack, action) => {
    try {
      await action();
      return true;
    } catch (error) {
      process.stderr.write(`${redact(error.message)}\n`);
      try {
        process.stderr.write(`${redact(stack().logs())}\n`);
      } catch {
        process.stderr.write('No service logs are available.\n');
      }
      return false;
    }
  };

  try {
    const composePath = candidateComposePath(options.image, manifest.version);
    const candidateCompose = await readFile(join(root, composePath), 'utf8');
    details.compose = { path: composePath, sha256: sha256(candidateCompose) };
    const candidate = inspectImage(options.image);
    details.image = candidate;
    const revision = options.revision ?? candidate.revision;
    assert.match(revision ?? '', /^[0-9a-f]{40}$/, 'The image has no revision label; pass --revision');
    assert.equal(candidate.revision, revision, 'The image revision label is not the expected commit');

    if (options.scenario !== 'upgrade') {
      const scenario = recorder.scenario('fresh install');
      let stack;
      await attempt(
        () => stack,
        async () => {
          stack = installation(join(workspace, projects.fresh), projects.fresh);
          await scenario.step('run the candidate installer (local Compose, preloaded image, loopback HTTP, Mailpit)', async () => {
            const { path, installer } = await candidateInstaller(composePath, manifest.version, details.compose.sha256);
            details.installer = { path, sha256: sha256(installer) };
            const script = join(workspace, 'install.sh');
            const answers = join(workspace, 'answers');
            await writeFile(script, installer);
            await writeFile(
              answers,
              [
                'SITE_BASE_DOMAIN=',
                'CUSTOM_DOMAIN_CNAME_TARGET=',
                'NIBLEAF_VERSION=',
                'ENABLE_EMAIL=yes',
                'EMAIL_FROM=nibleaf@example.test',
                'EMAIL_PROVIDER=smtp',
                'SMTP_URL=smtp://mailpit:1025',
                '',
              ].join('\n'),
              { mode: 0o600 },
            );
            await mkdir(stack.directory, { mode: 0o700 });
            await writeFile(join(stack.directory, OVERRIDE_FILE), composeOverride({ image: options.image }));
            const environment = join(stack.directory, '.env');
            try {
              execute('install.sh', 'sh', [script], {
                cwd: workspace,
                env: {
                  ...stack.env,
                  SUPPORT_EMAIL: '',
                  ABUSE_EMAIL: '',
                  TERMS_URL: '',
                  PRIVACY_URL: '',
                  APP_PORT: String(PORTS.app),
                  NIBLEAF_INSTALL_DIR: stack.directory,
                  NIBLEAF_ANSWERS_FILE: answers,
                  NIBLEAF_APP_URL: APP,
                  NIBLEAF_STORAGE_PUBLIC_ENDPOINT: STORAGE,
                  NIBLEAF_COMPOSE_URL: pathToFileURL(join(root, composePath)).href,
                },
              });
            } finally {
              // A refusal before the installer writes .env owns no Docker resources.
              const generated = await readFile(environment, 'utf8').catch((error) => {
                if (error.code !== 'ENOENT') throw error;
              });
              if (generated !== undefined) {
                owned.push(stack);
                for (const [, secret] of generated.matchAll(/^\w*(?:SECRET|PASSWORD|KEY|KEY_ID|SALT|PASS)='([^']+)'$/gm)) redact.add(secret);
              }
            }
            assert.equal((await stat(environment)).mode & 0o777, 0o600, 'Installer .env permissions');
            assert.equal(sha256(await readFile(join(stack.directory, 'docker-compose.yml'))), details.compose.sha256);
          });
          // Another "up" could hide an installer that never started the stack.
          await scenario.step('wait for the API, worker and other services with empty operator contacts and legal links', () =>
            until(
              'Healthy installed services',
              () => {
                const running = stack.compose('docker compose ps', 'ps', '--status', 'running', '--format', '{{.Service}} {{.Health}}').split('\n');
                return ['postgres', 'dragonfly', 'maxio', 'server', 'worker', 'app'].every((name) => running.includes(`${name} healthy`));
              },
              300_000,
            ),
          );
          await scenario.check('candidate reports its revision', () => http.health(revision));
          await publishJourney(scenario, http, await signUp(scenario, http, 'candidate'), 'candidate');
        },
      );
      // Both scenarios use the same loopback ports.
      if (options.scenario === 'all' && owned.includes(stack)) stack.compose('docker compose stop', 'stop');
    }

    if (options.scenario !== 'fresh') {
      const { from } = options;
      const scenario = recorder.scenario(`upgrade from ${from}`);
      let stack;
      let account;
      const published = [];
      const upgraded = await attempt(
        () => stack,
        async () => {
          const compose = await scenario.step(`download the ${from} Compose file`, async () => {
            const [file, checksums] = await Promise.all(
              ['docker-compose.yml', 'SHA256SUMS'].map((name) => download(`${releaseAssetBaseUrl(from)}/${name}`)),
            );
            assertListedChecksum(checksums.toString('utf8'), 'docker-compose.yml', file);
            return file;
          });
          stack = await installPrevious(projects.upgrade, compose, from);
          await scenario.step(`start ${from}`, () => {
            stack.compose('docker compose pull', 'pull', '--quiet');
            stack.start();
          });
          details.from = { version: from, ...inspectImage(`ghcr.io/lord007tn/nibleaf:${from}`) };
          await scenario.check(`${from} reports its revision`, () => http.health(details.from.revision));
          account = await signUp(scenario, http, from);
          const onKnownUploadBug = () => {
            details.from.notes = [
              'Uploads to the bundled storage fail in this release (#377). The test file was stored by correcting the signed URL.',
            ];
          };
          published.push(await publishJourney(scenario, http, account, from, { onKnownUploadBug }));

          await scenario.step('upgrade to the candidate', async () => {
            await writeFile(join(stack.directory, 'docker-compose.yml'), candidateCompose);
            await writeFile(join(stack.directory, OVERRIDE_FILE), composeOverride({ image: options.image }));
            // In the guide's order: the new file first, then the stop, so no worker of the
            // previous release can take a job from the new API.
            stack.compose('docker compose stop', '--profile', 'admin', 'stop', 'app', 'admin', 'server', 'worker');
            stack.start();
          });
          await scenario.check('candidate reports its revision', () => http.health(revision));
          await scenario.check(`session from ${from} still works`, () => http.session(account));
          await verifyPublished(scenario, http, published[0], `after the upgrade, ${from} content`);
          account.cookie = await scenario.step('after the upgrade: sign in again', () => http.signIn(account.email));
          published.push(await publishJourney(scenario, http, account, 'after the upgrade'));
        },
      );

      if (upgraded) {
        const restore = recorder.scenario('backup and restore');
        let restored = stack;
        let commands;
        await attempt(
          () => restored,
          async () => {
            const guide = await restore.step('read the backup guide', () =>
              readFile(join(root, 'docs', 'self-hosting', 'backups-upgrades.mdx'), 'utf8'),
            );
            await restore.step('check scripts/backup.sh separately', async () => {
              stack.compose('docker compose stop', '--profile', 'admin', 'stop', 'app', 'admin', 'server', 'worker');
              stack.compose('docker compose stop', 'stop', 'maxio');
              const directory = join(workspace, 'script-backup');
              execute('scripts/backup.sh', 'bash', [join(root, 'scripts', 'backup.sh')], {
                cwd: stack.directory,
                env: { ...stack.env, COMPOSE_FILE: 'docker-compose.yml', BACKUP_DIR: directory },
              });
              const files = await readdir(directory);
              const manifestFile = files.find((file) => file.endsWith('.json'));
              assert.ok(manifestFile, 'scripts/backup.sh left no manifest');
              const backup = JSON.parse(await readFile(join(directory, manifestFile), 'utf8'));
              assert.equal(backup.project, projects.upgrade);
              for (const file of [backup.databaseFile, backup.storageFile]) {
                assert.ok(file && files.includes(file) && (await stat(join(directory, file))).size > 0, 'Missing or empty script backup');
              }
              stack.start();
            });
            const stamp = await restore.step('back up with the documented commands', async () => {
              // Compose discovers docker-compose.override.yml automatically. Leaving COMPOSE_FILE
              // unset lets the guide save just docker-compose.yml, as in a guided installation.
              const { backup } = documentedRestoreCommands(guide, {});
              execute('The documented backup', 'bash', ['-c', backup], {
                cwd: stack.directory,
                env: { COMPOSE_PROJECT_NAME: stack.env.COMPOSE_PROJECT_NAME },
              });
              stack.compose('docker compose stop', 'stop');
              const files = await readdir(join(stack.directory, 'backups'));
              const dumps = files.filter((name) => /^nibleaf-db-.+\.dump$/.test(name));
              assert.equal(dumps.length, 1, 'Expected one database dump from the documented backup');
              return dumps[0].slice('nibleaf-db-'.length, -'.dump'.length);
            });
            restored = await restore.step('restore with the documented commands', async () => {
              const target = installation(join(workspace, projects.restore), projects.restore, 'docker-compose.yml');
              commands = documentedRestoreCommands(guide, {
                STAMP: stamp,
                COMPOSE_PROJECT_NAME: target.env.COMPOSE_PROJECT_NAME,
                BACKUPS: join(stack.directory, 'backups'),
                RESTORE_DIR: target.directory,
              });
              owned.push(target);
              execute('The documented preparation', 'bash', ['-c', commands.preparation], { cwd: workspace });
              // The guide's commands read only docker-compose.yml, and changes to it belong here, before
              // the restore. Including the saved file keeps it exactly as the backup holds it.
              const compose = join(target.directory, 'docker-compose.yml');
              await copyFile(compose, join(target.directory, 'saved-compose.yml'));
              await writeFile(join(target.directory, OVERRIDE_FILE), composeOverride({ image: options.image }));
              await writeFile(compose, includeFiles('saved-compose.yml', OVERRIDE_FILE));
              execute('The documented restore', 'bash', ['-c', commands.restore], { cwd: target.directory });
              return target;
            });
            await restore.step('start the restored installation with the documented commands', () => {
              execute('The documented start', 'bash', ['-c', commands.start], { cwd: restored.directory });
              // The same files again: changes nothing, and waits until every service is healthy.
              restored.start();
            });
            await verifyPublished(restore, http, published[0], `restored ${from} content`);
            await verifyPublished(restore, http, published[1], 'restored candidate content');
            account.cookie = await restore.step('restored: sign in', () => http.signIn(account.email));
            await publishJourney(restore, http, account, 'restored');
          },
        );
      } else recorder.skip('backup and restore', 'the upgrade did not finish');
    }
  } catch (error) {
    details.error = redact(error instanceof Error ? error.message : error);
    process.stderr.write(`Release acceptance could not run: ${details.error}\n`);
  } finally {
    for (const stack of owned) {
      try {
        stack.remove();
      } catch {
        process.stderr.write('An acceptance Compose project could not be removed; look for nibleaf-acceptance-*.\n');
        process.exitCode = 1;
      }
    }
    await rm(workspace, { recursive: true, force: true });
  }

  const receipt = recorder.receipt({ ...details, startedAt: new Date(started).toISOString(), durationMs: Date.now() - started });
  if (details.error) receipt.status = 'failed';
  const text = `${redact(JSON.stringify(receipt, null, 2))}\n`;
  if (options.output) await writeFile(options.output, text);
  process.stdout.write(text);
  if (receipt.status !== 'passed') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
