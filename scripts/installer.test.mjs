import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const template = readFileSync(new URL('./install.sh', import.meta.url), 'utf8');
const refusals = {
  incomplete: 'ENABLE_EMAIL',
  unknown: 'Unknown',
  duplicate: 'Duplicate',
  malformed: 'NAME=value',
  conflict: 'NIBLEAF_APP_URL',
  invalid: 'ENABLE_EMAIL',
  confirmation: 'CONFIRM_NO_EMAIL',
  missingSecret: 'SMTP_URL',
  public: 'chmod 600',
  group: 'chmod 600',
};
const composeVersions = {
  '2.23.0': 'refuse',
  '2.9.0': 'refuse',
  '2.23.1': 'accept',
  '2.30.0': 'accept',
  'v2.24.5-desktop.1': 'accept',
  'vendor-build': 'notice',
  unreadable: 'notice',
};
const scenarios = [
  'architecture',
  'daemon-architecture',
  'env',
  'compose',
  'containers',
  'volumes',
  'unlabelled',
  'inspection',
  'decline',
  'postmark',
  'fresh',
  'smtp',
];
for (const file of [false, true]) {
  for (const name of file ? [...scenarios, ...Object.keys(refusals), ...Object.keys(composeVersions)] : scenarios) {
    test(`installer: ${file ? 'file' : 'terminal'} ${name}`, { skip: process.platform === 'win32' }, () => {
      const expected = composeVersions[name];
      const scenario = expected ? 'fresh' : name;
      const root = mkdtempSync(join(tmpdir(), 'nibleaf-install-test-'));
      try {
        const bin = join(root, 'bin');
        const target = join(root, 'install');
        mkdirSync(bin);
        mkdirSync(target);
        const mock = (name, body) => {
          const path = join(bin, name);
          writeFileSync(path, `#!/bin/sh\n${body}\n`);
          chmodSync(path, 0o755);
        };
        mock('uname', `echo ${scenario === 'architecture' ? 'aarch64' : 'x86_64'}`);
        mock(
          'docker',
          `case "$*" in
        'compose version') exit 0 ;;
        'compose version --short') ${name === 'unreadable' ? 'exit 1' : `echo ${expected ? name : '2.30.0'}`} ;;
        version*) echo ${scenario === 'daemon-architecture' ? 'arm64' : 'amd64'} ;;
        ps*) ${scenario === 'containers' ? 'echo existing' : 'exit 0'} ;;
        'volume ls -q --filter label='*) ${scenario === 'inspection' ? 'exit 1' : scenario === 'volumes' ? 'echo retained' : 'exit 0'} ;;
        'volume ls'*) ${scenario === 'unlabelled' ? 'echo retained' : 'exit 0'} ;;
        *) exit 0 ;;
      esac`,
        );
        mock('curl', 'while [ "$1" != "-o" ]; do shift; done; printf fixture > "$2"');
        if (scenario === 'env') writeFileSync(join(target, '.env'), 'preserved');
        if (scenario === 'compose') writeFileSync(join(target, 'compose.yaml'), 'preserved');
        const script = join(root, 'installer.sh');
        const terminal = template.replace('TTY=/dev/tty', 'TTY=/dev/null').replaceAll('>"$TTY"', '>/dev/null').replaceAll('<"$TTY"', '<&0');
        writeFileSync(script, file ? template : terminal);
        const email = scenario === 'smtp' || scenario === 'postmark';
        const secret = 'literal-$(touch sentinel)=token';
        const input = [
          target,
          'http://localhost:4310',
          'http://localhost:9300',
          '',
          '',
          '',
          ...(email
            ? ['y', 'sender@example.test', scenario, ...(scenario === 'smtp' ? ['smtp://localhost:25'] : [secret, ''])]
            : ['n', scenario === 'fresh' ? 'y' : 'n']),
          '',
        ].join('\n');
        const answers = join(root, 'answers');
        const common = [
          '# installation',
          '',
          `NIBLEAF_INSTALL_DIR=${target}`,
          'NIBLEAF_APP_URL=http://localhost:4310',
          'NIBLEAF_STORAGE_PUBLIC_ENDPOINT=http://localhost:9300',
          'SITE_BASE_DOMAIN=',
          'CUSTOM_DOMAIN_CNAME_TARGET=',
          'NIBLEAF_VERSION=',
        ];
        const smtp = ['ENABLE_EMAIL=y', 'EMAIL_FROM=sender@example.test', 'EMAIL_PROVIDER=smtp', 'SMTP_URL=smtp://localhost:25'];
        const variants = {
          incomplete: [],
          unknown: [...smtp, `INVALID=${secret}`],
          duplicate: [...smtp, 'ENABLE_EMAIL=y'],
          malformed: [...smtp, 'broken'],
          invalid: ['ENABLE_EMAIL=maybe', 'CONFIRM_NO_EMAIL=yes'],
          confirmation: ['ENABLE_EMAIL=no', 'CONFIRM_NO_EMAIL=maybe'],
          missingSecret: smtp.slice(0, -1),
          postmark: [
            'ENABLE_EMAIL=YES',
            'EMAIL_PROVIDER=',
            'EMAIL_FROM=sender@example.test',
            `POSTMARK_API_KEY=${secret}`,
            'POSTMARK_MESSAGE_STREAM=',
          ],
          fresh: ['ENABLE_EMAIL=n', 'CONFIRM_NO_EMAIL=yes'],
          decline: ['ENABLE_EMAIL=no', 'CONFIRM_NO_EMAIL=no'],
        };
        writeFileSync(answers, [...common, ...(variants[scenario] ?? smtp)].join('\n'), { mode: 0o600 });
        if (scenario === 'public' || scenario === 'group') chmodSync(answers, scenario === 'group' ? 0o640 : 0o604);
        const result = spawnSync(process.env.TEST_SHELL || 'sh', [script], {
          cwd: root,
          input: file ? undefined : input,
          encoding: 'utf8',
          env: {
            ...process.env,
            NIBLEAF_ANSWERS_FILE: file ? answers : '',
            PATH: `${bin}:${process.env.PATH}`,
            NIBLEAF_APP_URL: file ? (scenario === 'conflict' ? 'https://other.test' : 'http://localhost:4310') : '',
            NIBLEAF_COMPOSE_SHA256: 'f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d',
          },
        });
        assert.equal(existsSync(join(root, 'sentinel')), false);
        assert.ok(!(result.stdout + result.stderr).includes(secret));
        if (file) assert.ok(!(result.stdout + result.stderr).includes(target));
        if (expected === 'refuse') {
          assert.notEqual(result.status, 0);
          assert.ok(result.stderr.includes(name), result.stderr);
          assert.ok(result.stderr.includes('2.23.1'), result.stderr);
          assert.deepEqual(readdirSync(target), []);
          return;
        }
        if (expected) assert.equal(result.stderr.includes('Could not determine the Docker Compose version'), expected === 'notice', result.stderr);
        if (email || scenario === 'fresh') {
          assert.equal(result.status, 0, result.stdout + result.stderr);
          const env = readFileSync(join(target, '.env'), 'utf8');
          assert.match(env, new RegExp(`EMAIL_DELIVERY_REQUIRED='${email}'`));
          assert.match(env, /STORAGE_PUBLIC_ENDPOINT='http:\/\/localhost:9300'/);
          if (scenario === 'smtp') assert.match(env, /SMTP_URL='smtp:\/\/localhost:25'/);
          if (scenario === 'postmark') {
            assert.ok(env.includes(`POSTMARK_API_KEY='${secret}'`));
            assert.match(env, /POSTMARK_MESSAGE_STREAM='outbound'/);
          }
          assert.match(env, /CLICKHOUSE_PASSWORD='[0-9a-f]{48}'/);
          assert.match(env, /ANALYTICS_HASH_SALT='[0-9a-f]{64}'/);
          assert.match(env, /ANALYTICS_MODE='disabled'/);
          assert.match(env, /COMPOSE_PROFILES=''/);
          const key = env.match(/INTEGRATION_CREDENTIAL_ENCRYPTION_KEY='([^']+)'/)[1];
          assert.equal(Buffer.from(key, 'base64').length, 32);
          assert.ok(
            result.stdout.includes(email ? 'open /sign-up for the first owner' : 'add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET'),
            result.stdout,
          );
        } else {
          assert.notEqual(result.status, 0);
          const reason =
            refusals[scenario] ??
            (scenario.includes('architecture')
              ? 'Unsupported architecture'
              : scenario === 'inspection'
                ? 'Could not inspect'
                : scenario === 'decline'
                  ? 'Cancelled'
                  : 'Existing');
          assert.ok((result.stdout + result.stderr).includes(reason), result.stdout + result.stderr);
          assert.equal(existsSync(join(target, 'docker-compose.yml')), false);
          if (scenario === 'env') assert.equal(readFileSync(join(target, '.env'), 'utf8'), 'preserved');
          else assert.equal(existsSync(join(target, '.env')), false);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}
