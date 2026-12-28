import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertListedChecksum,
  candidateComposePath,
  composeOverride,
  createRecorder,
  createRedactor,
  documentedRestoreCommands,
  environmentFile,
  generateSecrets,
  parseAcceptanceArgs,
  randomPng,
  withLiteralSignedHeaders,
} from './release-acceptance.mjs';

const image = 'ghcr.io/lord007tn/nibleaf:v0.3.0';
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const shellPath = (path) => path.replaceAll('\\', '/').replace(/^([A-Z]):/i, (_, drive) => `/${drive.toLowerCase()}`);

test('arguments: defaults, pnpm separator and explicit values', () => {
  assert.deepEqual(parseAcceptanceArgs(['--', '--image', image], 'v0.2.1'), {
    image,
    from: 'v0.2.1',
    scenario: 'all',
    revision: undefined,
    output: undefined,
  });
  const revision = 'a'.repeat(40);
  assert.deepEqual(
    parseAcceptanceArgs(['--image', image, '--from', 'v0.3.0-rc.1', '--scenario', 'upgrade', '--revision', revision, '--output', 'r.json'], 'v0.2.1'),
    { image, from: 'v0.3.0-rc.1', scenario: 'upgrade', revision, output: 'r.json' },
  );
});

test('arguments: refuses anything it cannot run', () => {
  for (const [argv, message] of [
    [[], /--image/],
    [['--image', '-v'], /image/],
    [['--image', 'nibleaf: bad\nservices:'], /--image/],
    [['--image', image, '--from', 'latest'], /--from/],
    [['--image', image, '--from', '../v0.2.1'], /--from/],
    [['--image', image, '--scenario', 'restore'], /--scenario/],
    [['--image', image, '--revision', 'abc123'], /--revision/],
    [['--image', image, '--publish'], /publish/],
  ])
    assert.throws(() => parseAcceptanceArgs(argv, 'v0.2.1'), message);
});

test('Compose file: a release tag selects the published file, any other image the template', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  for (const release of [image, `${image}@${digest}`, 'localhost:5000/nibleaf:v0.3.0'])
    assert.equal(candidateComposePath(release, 'v0.3.0'), 'release/published/docker-compose.yml', release);
  for (const other of [
    'nibleaf:acceptance',
    'nibleaf',
    'ghcr.io/lord007tn/nibleaf:v0.3.0-rc.1',
    'ghcr.io/lord007tn/nibleaf:v0.2.1',
    `ghcr.io/lord007tn/nibleaf:sha-${'b'.repeat(40)}`,
    `ghcr.io/lord007tn/nibleaf@${digest}`,
  ])
    assert.equal(candidateComposePath(other, 'v0.3.0'), 'docker-compose.prod.yml', other);
});

test('override: candidate runs the given image and every port stays on loopback', () => {
  const { services } = JSON.parse(composeOverride({ image }));
  assert.deepEqual(
    Object.keys(services)
      .filter((name) => services[name].image === image)
      .sort(),
    ['app', 'migrate', 'server', 'worker'],
  );
  assert.match(services.mailpit.image, /^axllent\/mailpit:v/);
  const ports = Object.values(services).flatMap((service) => service.ports ?? []);
  assert.equal(ports.length, 3);
  for (const port of ports) assert.match(port, /^127\.0\.0\.1:\d+:\d+$/);
});

test('override: the previous release keeps the image its own Compose file names', () => {
  const { services } = JSON.parse(composeOverride());
  assert.deepEqual(Object.keys(services).sort(), ['mailpit', 'maxio', 'server']);
  assert.equal(services.server.image, undefined);
});

test('environment: sets everything the production Compose file requires', async () => {
  const text = environmentFile('v0.2.1', generateSecrets());
  const keys = new Set([...text.matchAll(/^(\w+)=.+$/gm)].map((match) => match[1]));
  for (const path of ['docker-compose.prod.yml', 'release/published/docker-compose.yml']) {
    const compose = await readFile(path, 'utf8');
    for (const [, name] of compose.matchAll(/\$\{(\w+):\?/g)) assert.ok(keys.has(name), `${path} requires ${name}`);
  }
  assert.match(text, /^NIBLEAF_VERSION=v0\.2\.1$/m);
});

test('receipt: records each step, keeps going after a failed check and stops at a failed step', async () => {
  let clock = 0;
  const now = () => {
    clock += 5;
    return clock;
  };
  const recorder = createRecorder({ redact: createRedactor(), now });
  const scenario = recorder.scenario('fresh install');
  assert.equal(await scenario.step('start', () => 'value'), 'value');
  await scenario.check('search', () => {
    throw new Error('no results');
  });
  await scenario.check('download', () => undefined);
  await assert.rejects(
    scenario.step('publish', () => Promise.reject(new Error('worker stopped'))),
    /^Error: fresh install stopped at: publish$/,
  );
  recorder.skip('backup and restore', 'the upgrade did not finish');
  assert.deepEqual(recorder.receipt({ image: { ref: image } }), {
    schemaVersion: 1,
    status: 'failed',
    image: { ref: image },
    scenarios: [
      {
        name: 'fresh install',
        status: 'failed',
        steps: [
          { name: 'start', status: 'passed', durationMs: 5 },
          { name: 'search', status: 'failed', durationMs: 5, error: 'no results' },
          { name: 'download', status: 'passed', durationMs: 5 },
          { name: 'publish', status: 'failed', durationMs: 5, error: 'worker stopped' },
        ],
      },
      { name: 'backup and restore', status: 'skipped', reason: 'the upgrade did not finish', steps: [] },
    ],
  });
});

test('receipt: passes only when every scenario ran and passed', async () => {
  const recorder = createRecorder({ redact: createRedactor() });
  assert.equal(recorder.receipt({}).status, 'failed', 'an empty run proves nothing');
  await recorder.scenario('fresh install').step('start', () => undefined);
  assert.equal(recorder.receipt({}).status, 'passed');
  recorder.skip('backup and restore', 'not reached');
  assert.equal(recorder.receipt({}).status, 'failed');
});

test('no secret reaches failure output, the log or the receipt', async () => {
  const secrets = generateSecrets();
  const redact = createRedactor(Object.values(secrets));
  const session = 'tokentokentoken.c2lnbmF0dXJl';
  redact.add('482913', session, undefined, '', 'true');
  const lines = [];
  const recorder = createRecorder({ redact, log: (line) => lines.push(line) });
  const leaks = [
    ...Object.entries(secrets).map(([key, value]) => `${key}=${value}`),
    `postgresql://nibleaf:${secrets.POSTGRES_PASSWORD}@postgres:5432/nibleaf`,
    'redis://user:an-unknown-password@dragonfly:6379',
    `cookie: better-auth.session_token=${session}; Path=/`,
    'cookie: better-auth.session_token=never-registered.abc; Path=/',
    'PUT /api/app/projects/p1/assets/upload/one-use-token answered 400',
    'http://127.0.0.1/x?X-Amz-Credential=AKIA123&X-Amz-Signature=deadbeef',
    'Your code is 482913',
  ].join('\n');
  await assert.rejects(
    recorder.scenario('fresh install').step('start', () => {
      throw Object.assign(new Error(leaks), { stderr: leaks, env: secrets });
    }),
    (error) => {
      assert.equal(error.cause, undefined);
      assert.deepEqual(Object.keys(error), []);
      return true;
    },
  );
  const output = `${lines.join('\n')}\n${JSON.stringify(recorder.receipt({}))}`;
  for (const secret of [
    ...Object.values(secrets),
    session,
    'an-unknown-password',
    'never-registered',
    'one-use-token',
    'AKIA123',
    'deadbeef',
    '482913',
  ])
    assert.ok(!output.includes(secret), `leaked ${secret}`);
  // Still useful for diagnosis.
  assert.match(output, /postgres:5432\/nibleaf/);
  assert.equal(redact('ready: true'), 'ready: true');
});

test('secrets differ on every run and are safe in .env and connection URLs', () => {
  const [first, second] = [generateSecrets(), generateSecrets()];
  for (const [key, value] of Object.entries(first)) {
    assert.notEqual(value, second[key]);
    assert.match(value, /^[\w-]{16,}$/, key);
  }
});

const readGuide = async () => (await readFile('docs/self-hosting/backups-upgrades.mdx', 'utf8')).replaceAll('\r\n', '\n');

test('the restore step runs the commands of the operator guide', async () => {
  const guide = await readGuide();
  const { preparation, restore } = documentedRestoreCommands(guide, { STAMP: "it's", COMPOSE_PROJECT_NAME: 'isolated' });
  assert.match(preparation, /^\s*set -eu$/m);
  assert.match(preparation, /^\s*(?:export )?STAMP='it'\\''s'$/m);
  assert.match(preparation, /^\s*(?:export )?COMPOSE_PROJECT_NAME='isolated'$/m);
  assert.match(restore, /^\s*set -eu$/m);
  assert.match(restore, /pg_restore [^\n]*--exit-on-error < "?backups\/nibleaf-db/);
  assert.throws(() => documentedRestoreCommands('## Test a restore\n\nNo commands.\n', {}), /found 0/);
  const withoutDirectory = guide.replace(/^\s*RESTORE_DIR=.*$/m, '');
  assert.throws(() => documentedRestoreCommands(withoutDirectory, {}), /one preparation block/);
  assert.throws(() => documentedRestoreCommands(guide, { UNKNOWN: 'value' }), /must set UNKNOWN once, found 0/);
});

// Records which project and directory each Docker call would act on. EXISTING_CONTAINER and
// EXISTING_VOLUMES describe the host; "compose config" answers like the real command.
const FAKE_DOCKER = String.raw`#!/usr/bin/env bash
printf '%s|%s|%s|%s\n' "$COMPOSE_PROJECT_NAME" "$(printenv COMPOSE_FILE || echo unset)" "$(basename "$PWD")" "$*" >> "$CALL_LOG"
case "$*" in
  ps*) printf '%s' "$EXISTING_CONTAINER" ;;
  'volume inspect '*) case " $EXISTING_VOLUMES " in *" $3 "*) ;; *) exit 1 ;; esac ;;
  *' config '*) cat "$COMPOSE_CONFIG" ;;
  *' psql '*) echo 0 ;;
esac
`;

/** An operator's machine: a live installation with its backups, and the guide's two blocks. */
async function drill(run) {
  const directory = await mkdtemp(join(tmpdir(), 'nibleaf-restore-guide-'));
  try {
    const live = join(directory, 'live');
    const backups = join(live, 'backups');
    const target = join(directory, 'restored');
    const calls = join(directory, 'calls.log');
    await mkdir(backups, { recursive: true });
    await mkdir(join(directory, 'bin'));
    await writeFile(join(directory, 'bin', 'docker'), FAKE_DOCKER, { mode: 0o755 });
    const files = { 'nibleaf-db-S1.dump': 'dump', 'nibleaf-storage-S1.tar.gz': 'archive', 'compose-S1.yml': 'name: nibleaf\n' };
    for (const [name, text] of Object.entries(files)) await writeFile(join(backups, name), text);
    // The guided installer writes the live project name; no final newline on purpose.
    await writeFile(join(backups, 'env-S1'), "COMPOSE_PROJECT_NAME='nibleaf'\nBETTER_AUTH_SECRET='kept'");
    const guide = await readGuide();
    const commands = (values = {}) =>
      documentedRestoreCommands(guide, {
        STAMP: 'S1',
        COMPOSE_PROJECT_NAME: 'isolated',
        BACKUPS: shellPath(backups),
        RESTORE_DIR: shellPath(target),
        ...values,
      });
    // Git Bash cannot set a directory mode under the Windows temporary folder.
    const windows = process.platform === 'win32' ? 'mkdir() { shift 2; command mkdir "$@"; }\n' : '';
    /** Pastes a block into a shell already used for the upgrade guide, and says whether that shell survived unchanged. */
    const paste = async (block, { cwd = live, existing = '', volumes = [], config = { services: {}, volumes: {} } } = {}) => {
      await writeFile(calls, '');
      await writeFile(join(directory, 'config.json'), JSON.stringify(config));
      const state = 'printf "%s|%s|%s|%s" "$-" "$PWD" "$COMPOSE_PROJECT_NAME" "$STAMP"';
      const result = spawnSync(
        bash,
        [
          '-c',
          `export PATH="$FAKE_BIN:$PATH"\n${windows}before=$(${state})\n${block}status=$?\n[ "$before" = "$(${state})" ] && echo unchanged >&2\nexit "$status"`,
        ],
        {
          cwd,
          encoding: 'utf8',
          env: {
            ...process.env,
            FAKE_BIN: shellPath(join(directory, 'bin')),
            CALL_LOG: shellPath(calls),
            COMPOSE_CONFIG: shellPath(join(directory, 'config.json')),
            COMPOSE_FILE: 'docker-compose.prod.yml',
            COMPOSE_PROJECT_NAME: 'nibleaf',
            NIBLEAF_VERSION: 'sha-staged',
            STAMP: 'OLD',
            EXISTING_CONTAINER: existing,
            EXISTING_VOLUMES: volumes.join(' '),
          },
        },
      );
      const lines = (await readFile(calls, 'utf8')).split('\n').filter(Boolean);
      return { status: result.status, stderr: result.stderr, calls: lines, unchanged: result.stderr.includes('unchanged') };
    };
    await run({ live, backups, target, commands, paste });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Calls that start, stop, create or restore something. */
const changing = (calls) => calls.filter((call) => /\|(?:compose .*\b(?:up|stop|exec|down)\b|volume create|run )/.test(call));

test('documented preparation: isolates the restored directory from the live project', () =>
  drill(async ({ target, commands, paste }) => {
    const result = await paste(commands().preparation);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.unchanged, "the operator's shell was changed");
    assert.equal(result.calls.length, 1);
    assert.match(result.calls[0], /\|ps -aq --filter label=com\.docker\.compose\.project=isolated$/);
    const environment = await readFile(join(target, '.env'), 'utf8');
    // Compose uses the last value, so a later command in a new shell stays isolated too.
    assert.equal(environment.match(/^COMPOSE_PROJECT_NAME=.*$/gm).at(-1), 'COMPOSE_PROJECT_NAME=isolated');
    assert.match(environment, /^BETTER_AUTH_SECRET='kept'$/m);
    assert.equal(await readFile(join(target, 'docker-compose.yml'), 'utf8'), 'name: nibleaf\n');
    assert.equal((await readdir(join(target, 'backups'))).length, 2);
  }));

for (const [title, values, options, message] of [
  ['a project that already exists', {}, { existing: 'live-container' }, /Refusing an existing Compose project/],
  ['an empty project name', { COMPOSE_PROJECT_NAME: '' }, {}, /COMPOSE_PROJECT_NAME/],
  ['a missing backup file', { STAMP: 'S2' }, {}, /nibleaf-db-S2\.dump/],
])
  test(`documented preparation: refuses ${title}`, () =>
    drill(async ({ target, commands, paste }) => {
      const result = await paste(commands(values).preparation, options);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
      assert.ok(result.unchanged, 'a refusal must not close or change the shell');
      assert.deepEqual(changing(result.calls), []);
      assert.equal(existsSync(target), false);
    }));

test('documented preparation: a site with files in R2 or S3 has no storage archive', () =>
  drill(async ({ backups, target, commands, paste }) => {
    await rm(join(backups, 'nibleaf-storage-S1.tar.gz'));
    const missing = await paste(commands({ BACKUP_STORAGE: 'bundled' }).preparation);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /nibleaf-storage-S1\.tar\.gz/);
    assert.equal(existsSync(target), false);
    const result = await paste(commands({ BACKUP_STORAGE: 'external' }).preparation);
    assert.equal(result.status, 0, result.stderr);
    assert.equal((await readdir(join(target, 'backups'))).length, 1);
  }));

test('documented restore: a shell left from the upgrade guide cannot stop the live site', () =>
  drill(async ({ live, commands, paste }) => {
    const result = await paste(commands().restore, { cwd: live, existing: 'live-container' });
    assert.notEqual(result.status, 0);
    assert.deepEqual(changing(result.calls), []);
    assert.ok(result.unchanged, 'a refusal must not close or change the shell');
  }));

const volumeConfig = {
  services: { maxio: { volumes: [{ type: 'volume', source: 'maxio', target: '/data' }] } },
  volumes: { pg: { name: 'nibleaf-coolify-pg' }, dragonfly: { name: 'isolated_dragonfly' }, maxio: { name: 'isolated_maxio' } },
};

// These run python3, which the guide needs and Windows does not have.
const linux = { skip: process.platform === 'win32' };

test('documented restore: refuses when any volume exists, not only the storage volume', linux, () =>
  drill(async ({ target, commands, paste }) => {
    const { preparation, restore } = commands();
    assert.equal((await paste(preparation)).status, 0);
    for (const volume of ['nibleaf-coolify-pg', 'isolated_dragonfly', 'isolated_maxio']) {
      const result = await paste(restore, { cwd: target, volumes: [volume], config: volumeConfig });
      assert.notEqual(result.status, 0, volume);
      assert.match(result.stderr, new RegExp(volume));
      assert.deepEqual(changing(result.calls), [], volume);
      assert.ok(result.unchanged);
    }
  }),
);

for (const storage of ['bundled', 'external'])
  test(`documented restore: ${storage} storage, only inside the isolated project`, linux, () =>
    drill(async ({ target, commands, paste }) => {
      const { preparation, restore } = commands({ BACKUP_STORAGE: storage });
      assert.equal((await paste(preparation)).status, 0);
      const result = await paste(restore, { cwd: target, config: volumeConfig });
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.unchanged);
      for (const call of result.calls) assert.match(call, /^isolated\|unset\|restored\|/);
      assert.equal(result.calls.filter((call) => call.includes('pg_restore')).length, 1);
      assert.equal(result.calls.filter((call) => call.includes('|volume create isolated_maxio')).length, storage === 'bundled' ? 1 : 0);
      // The application starts only after the operator has checked the records.
      assert.deepEqual(
        result.calls.filter((call) => /compose .*\bup\b/.test(call)).map((call) => call.split('|').at(-1)),
        ['compose up -d --wait postgres dragonfly'],
      );
    }),
  );

test('the Arabic guide has the same restore commands', async () => {
  const blocks = (text) => text.replaceAll('\r\n', '\n').match(/^```bash\n[\s\S]*?^```/gm);
  assert.deepEqual(blocks(await readFile('docs/ar/self-hosting/backups-upgrades.mdx', 'utf8')), blocks(await readGuide()));
});

test('a downloaded release file must match its published checksum', () => {
  const digest = createHash('sha256').update('services: {}\n').digest('hex');
  const checksums = `${'0'.repeat(64)}  nibleaf-install.sh\n${digest}  docker-compose.yml\n`;
  assert.doesNotThrow(() => assertListedChecksum(checksums, 'docker-compose.yml', 'services: {}\n'));
  assert.throws(() => assertListedChecksum(checksums, 'docker-compose.yml', 'services: { changed: {} }\n'), /does not match SHA256SUMS/);
  assert.throws(() => assertListedChecksum('', 'docker-compose.yml', ''), /does not list/);
});

test('the v0.2.1 upload workaround changes only the signed header separators', () => {
  const url = (separator) =>
    `http://127.0.0.1:9360/nibleaf/a%3Bb.png?X-Amz-SignedHeaders=content-length${separator}content-type${separator}host&X-Amz-Signature=ab%3Bcd`;
  assert.equal(withLiteralSignedHeaders(url('%3B')), url(';'));
  assert.equal(withLiteralSignedHeaders('/api/app/projects/p/assets/upload/token'), '/api/app/projects/p/assets/upload/token');
});

test('uploads are distinct, valid PNG files', () => {
  const png = randomPng();
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 16);
  assert.ok(!png.equals(randomPng()));
});

test('command line: a bad argument stops before Docker', () => {
  const script = fileURLToPath(new URL('./release-acceptance.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '--image', image, '--scenario', 'nope'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: '' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--scenario must be one of/);
});
