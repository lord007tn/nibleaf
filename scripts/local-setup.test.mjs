import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');

test('seeding and development prepare the generated files first', async () => {
  const { scripts } = JSON.parse(await read('package.json'));
  for (const name of ['db:seed', 'dev:server', 'dev:app']) assert.match(scripts[name], /^node scripts\/prepare-local\.mjs && /u, name);
  const dev = await read('scripts/dev.mjs');
  assert.ok(dev.includes('\nprepareLocal();\n'));
  assert.ok(dev.indexOf('\nprepareLocal();\n') < dev.indexOf('spawn(\n'));
});

// dotenv-cli starts a bare command name through cmd.exe in a way that makes
// the Windows launchers look for the program next to the current folder. `tsx watch`
// reads its input, which stalls the program it starts under Turbo on Windows.
test('commands behind with-env start on Windows', async () => {
  for (const file of ['apps/server', 'apps/worker', 'packages/database']) {
    const { scripts } = JSON.parse(await read(`${file}/package.json`));
    const wrapped = Object.entries(scripts).filter(([, command]) => /^pnpm (?:run )?with-env /u.test(command));
    assert.ok(wrapped.length > 0, file);
    for (const [name, command] of wrapped) {
      assert.match(command, /with-env (?:node |\.\.\/\.\.\/node_modules\/\.bin\/)/u, `${file} ${name}`);
      assert.doesNotMatch(command, /tsx watch/u, `${file} ${name}`);
    }
  }
});

const prepareModule = new URL('./prepare-local.mjs', import.meta.url).href;
const message = 'packages/i18n/src/paraglide/messages/settings_import_ghostmore.js';
const localeModule = 'packages/i18n/src/generated/dashboard/messages/en.js';

// Stands in for Turbo: writes what each task creates, notes the task, and
// fails when another task is already running in the same repository.
const fakeTurbo = `
const fs = require('node:fs');
const task = process.argv[3];
fs.mkdirSync('busy');
const write = (file, contents) => { fs.mkdirSync(require('node:path').dirname(file), { recursive: true }); fs.writeFileSync(file, contents); };
if (task === 'setup') {
  write('packages/i18n/src/paraglide/messages/_index.js', "export * from './settings_import_ghostmore.js'");
  write('${message}', 'message');
  write('packages/i18n/src/paraglide/runtime.js', 'export const cookieName = "PARAGLIDE_LOCALE";\\nruntime');
  write('${localeModule}', 'locale');
} else if (process.argv.includes('--filter=@nibleaf/server...')) write('apps/server/dist/rpc.mjs', 'client');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
fs.appendFileSync('tasks.log', task + ' ' + process.argv.find((value) => value.startsWith('--filter=')).slice(9) + '\\n');
fs.rmdirSync('busy');
if (fs.existsSync('fail')) process.exit(7);
`;

async function withRepository(run) {
  const root = `${await mkdtemp(path.join(tmpdir(), 'nibleaf-prepare-'))}${path.sep}`;
  const repository = {
    root,
    lock: path.join(root, '.cache/prepare-local.lock'),
    async write(file, contents) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), contents);
    },
    prepare: () =>
      new Promise((resolve) => {
        const code = `import { prepareLocal } from ${JSON.stringify(prepareModule)}; prepareLocal(${JSON.stringify(root)});`;
        const child = spawn(process.execPath, ['--input-type=module', '-e', code]);
        let output = '';
        for (const stream of [child.stdout, child.stderr])
          stream.on('data', (data) => {
            output += data;
          });
        child.on('close', (status) => resolve({ status, output }));
      }),
    /** The tasks run since the last call. */
    async tasks() {
      const log = await readFile(path.join(root, 'tasks.log'), 'utf8').catch(() => '');
      await rm(path.join(root, 'tasks.log'), { force: true });
      return log.split('\n').filter(Boolean);
    },
  };
  try {
    await repository.write('packages/i18n/package.json', '{}');
    await repository.write('packages/i18n/project.inlang/settings.json', '{}');
    await repository.write('packages/i18n/scripts/generate-dashboard-catalogs.mjs', '');
    await repository.write('packages/i18n/messages/en.json', '{"a":"A"}');
    await repository.write('apps/server/src/rpc.ts', 'client');
    await repository.write('node_modules/turbo/bin/turbo', fakeTurbo);
    await run(repository);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const compile = 'setup @nibleaf/i18n';
const search = 'build @nibleaf/search';
const client = 'build @nibleaf/server...';

test('messages are compiled again when any generated file is missing or changed, and only then', () =>
  withRepository(async ({ root, write, prepare, tasks }) => {
    const expectTasks = async (expected, reason) => {
      const { status, output } = await prepare();
      assert.equal(status, 0, output);
      assert.deepEqual(await tasks(), expected, reason);
    };
    await expectTasks([compile, search, client], 'fresh clone');
    await expectTasks([search], 'current');

    await rm(path.join(root, message));
    await expectTasks([compile, search], 'one missing message module, its index still there');
    assert.equal(await readFile(path.join(root, message), 'utf8'), 'message');
    await write(message, 'changed');
    await expectTasks([compile, search], 'changed message module');
    await write(localeModule, 'changed');
    await expectTasks([compile, search], 'changed dashboard locale module');
    await rm(path.join(root, 'packages/i18n/src/paraglide/runtime.js'));
    await expectTasks([compile, search], 'missing runtime');
    await write('packages/i18n/src/paraglide/runtime.js', 'export const cookieName = "WRONG_COOKIE";\nruntime');
    await expectTasks([compile, search], 'unknown cookie name');
    await write('packages/i18n/messages/en.json', '{"a":"B"}');
    await expectTasks([compile, search], 'edited catalog');

    await write('packages/i18n/src/paraglide/runtime.js', 'export const cookieName = "NIBLEAF_LOCALE";\nruntime');
    await write(message, 'message');
    await expectTasks([search], 'the same files written again by the app');
    await write('apps/server/src/rpc.ts', 'new client');
    await expectTasks([search, client], 'changed client source');
    await write('apps/server/dist/rpc.mjs', 'export const broken=true;');
    await expectTasks([search, client], 'changed client build');
    assert.equal(await readFile(path.join(root, 'apps/server/dist/rpc.mjs'), 'utf8'), 'client');
    await rm(path.join(root, 'apps/server/dist/rpc.mjs'));
    await expectTasks([search, client], 'missing client build');
    await expectTasks([search], 'current again');
  }));

test('two preparations run one after the other, and the second finds the work done', () =>
  withRepository(async ({ root, prepare, tasks }) => {
    const results = await Promise.all([prepare(), prepare(), prepare()]);
    for (const { status, output } of results) assert.equal(status, 0, output);
    assert.deepEqual((await tasks()).sort(), [search, search, search, client, compile].sort());
    assert.deepEqual(await readdir(path.join(root, '.cache')), ['prepare-local.json']);
  }));

test('a lock left by a process that ended is replaced, by one process at a time', () =>
  withRepository(async ({ root, lock, write, prepare, tasks }) => {
    const ended = spawn(process.execPath, ['-e', '']);
    await new Promise((resolve) => ended.on('close', resolve));
    await write('.cache/prepare-local.lock/owner.json', JSON.stringify({ pid: ended.pid, token: 'ended' }));
    const results = await Promise.all([prepare(), prepare(), prepare()]);
    for (const { status, output } of results) assert.equal(status, 0, output);
    assert.equal((await tasks()).filter((task) => task === compile).length, 1);
    assert.deepEqual(await readdir(path.join(root, '.cache')), ['prepare-local.json']);

    // Stopped between creating the lock and naming its process.
    await mkdir(lock);
    const minuteAgo = new Date(Date.now() - 60_000);
    await utimes(lock, minuteAgo, minuteAgo);
    assert.equal((await prepare()).status, 0);
  }));

test('a failed preparation keeps its exit status, frees the lock and is tried again', () =>
  withRepository(async ({ root, lock, write, prepare, tasks }) => {
    await write('fail', '');
    assert.equal((await prepare()).status, 7);
    await assert.rejects(stat(lock), { code: 'ENOENT' });
    await rm(path.join(root, 'fail'));
    await tasks();
    assert.equal((await prepare()).status, 0);
    assert.deepEqual(await tasks(), [compile, search, client]);
  }));

test('preparing without node_modules says to install first', () =>
  withRepository(async ({ root, prepare }) => {
    await rm(path.join(root, 'node_modules'), { recursive: true });
    const { status, output } = await prepare();
    assert.equal(status, 1);
    assert.equal(output.trim(), 'Run pnpm install first.');
  }));
