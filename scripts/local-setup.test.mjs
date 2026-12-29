import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { messagesCurrent, recordMessages } from '../packages/i18n/scripts/messages-current.mjs';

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

test('messages are current only while the catalogs and the generated files match the record', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'nibleaf-messages-'));
  const root = pathToFileURL(`${directory}${path.sep}`);
  const write = async (file, contents) => {
    await mkdir(path.dirname(path.join(directory, file)), { recursive: true });
    await writeFile(path.join(directory, file), contents);
  };
  try {
    await write('package.json', '{}');
    await write('project.inlang/settings.json', '{}');
    await write('scripts/generate-dashboard-catalogs.mjs', '');
    await write('messages/en.json', '{"a":"A"}');
    assert.equal(messagesCurrent(root), false, 'nothing generated');

    await write('src/paraglide/runtime.js', '');
    await write('src/paraglide/messages/_index.js', 'a');
    await write('src/generated/dashboard/messages/_index.js', 'a');
    await write('src/generated/dashboard/message-aliases.json', '{}');
    assert.equal(messagesCurrent(root), false, 'nothing recorded');
    recordMessages(root);
    assert.equal(messagesCurrent(root), true);

    await write('messages/en.json', '{"a":"B"}');
    assert.equal(messagesCurrent(root), false, 'catalog edited');
    recordMessages(root);
    await write('src/paraglide/messages/_index.js', 'a b');
    assert.equal(messagesCurrent(root), false, 'generated files from another branch');
    recordMessages(root);
    await rm(path.join(directory, 'src/paraglide'), { recursive: true });
    assert.equal(messagesCurrent(root), false, 'generated files deleted');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
