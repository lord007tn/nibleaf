// Generates what the seed and the development servers import but Git does not
// hold: the interface messages, the built search package and the API client.
// Only local commands run it. CI and image builds call the package scripts.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const recordFile = '.cache/prepare-local.json';
const generatedDirectories = ['packages/i18n/src/paraglide', 'packages/i18n/src/generated/dashboard'];
const compileInputs = [
  'packages/i18n/package.json',
  'packages/i18n/project.inlang/settings.json',
  'packages/i18n/scripts/generate-dashboard-catalogs.mjs',
];
const catalogDirectory = 'packages/i18n/messages';
const clientSource = 'apps/server/src/rpc.ts';
const clientBuild = 'apps/server/dist/rpc.mjs';

const sha256 = (contents) => createHash('sha256').update(contents).digest('hex');

function hashFiles(root, files) {
  return sha256(files.map((file) => `${file} ${sha256(readFileSync(join(root, file)))}\n`).join(''));
}

export function hashMessageInputs(root) {
  const catalogs = readdirSync(join(root, catalogDirectory))
    .sort()
    .map((name) => `${catalogDirectory}/${name}`);
  return hashFiles(root, [...compileInputs, ...catalogs]);
}

function hashGenerated(file) {
  const contents = readFileSync(file);
  // `setup` writes the first cookie name and the app's dev server the second.
  // Both are expected; any other difference is not.
  if (file.endsWith('runtime.js'))
    return sha256(contents.toString().replace(/^export const cookieName = "(?:PARAGLIDE_LOCALE|NIBLEAF_LOCALE)";$/m, 'export const cookieName;'));
  return sha256(contents);
}

/** Every generated file with its size, time and hash. Like Git's index, a file
 * whose size and time match the previous record is not read again. */
export function listGenerated(root, previous = {}) {
  const files = {};
  for (const directory of generatedDirectories) {
    if (!existsSync(join(root, directory))) continue;
    for (const entry of readdirSync(join(root, directory), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      const { size, mtimeMs } = statSync(file);
      const name = file.slice(root.length).replaceAll('\\', '/');
      const known = previous[name];
      files[name] = known?.size === size && known.mtimeMs === mtimeMs ? known : { size, mtimeMs, hash: hashGenerated(file) };
    }
  }
  return files;
}

/** Whether every file of the last successful compile is still there, unchanged. */
export function sameGenerated(recorded, found) {
  const names = Object.keys(recorded);
  return names.length > 0 && names.every((name) => found[name]?.hash === recorded[name].hash);
}

/** The API client's source and build, or nothing when it is not built. */
function hashClient(root) {
  return existsSync(join(root, clientBuild)) ? hashFiles(root, [clientSource, clientBuild]) : undefined;
}

function readRecord(root) {
  try {
    return JSON.parse(readFileSync(join(root, recordFile), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}

function writeRecord(root, record) {
  const temporary = join(root, `${recordFile}.tmp`);
  writeFileSync(temporary, JSON.stringify(record));
  renameSync(temporary, join(root, recordFile));
}

function processRuns(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

const age = (path) => {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
};

function readOwner(lock) {
  try {
    return JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'));
  } catch {
    // Being created, being removed, or left half-made.
  }
}

/** A lock is abandoned when its process ended, when it never named one, or
 * after 15 minutes, in case the system gave the process number to another. */
function abandoned(lock) {
  const owner = readOwner(lock);
  if (!owner) return age(lock) > 10_000;
  return !processRuns(owner.pid) || age(lock) > 15 * 60_000;
}

function makeDirectory(path) {
  try {
    mkdirSync(path);
    return true;
  } catch (error) {
    // Windows reports a directory that is being removed as EPERM.
    if (error.code === 'EEXIST' || (error.code === 'EPERM' && process.platform === 'win32')) return false;
    throw error;
  }
}

/** Takes the lock directory, waiting for its owner, and returns the release. */
export function takeLock(lock) {
  const token = randomUUID();
  const breaker = `${lock}.break`;
  let announced = false;
  while (!makeDirectory(lock)) {
    if (abandoned(lock)) {
      // One process at a time removes it, after a second look: another may
      // already have removed the abandoned lock and taken a new one.
      if (makeDirectory(breaker)) {
        if (abandoned(lock)) rmSync(lock, { recursive: true, force: true });
        rmSync(breaker, { recursive: true, force: true });
      } else if (age(breaker) > 10_000) rmSync(breaker, { recursive: true, force: true });
    } else if (!announced) {
      console.log('Waiting for another terminal to finish preparing the generated files.');
      announced = true;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token }));
  return () => {
    if (readOwner(lock)?.token === token) rmSync(lock, { recursive: true, force: true });
  };
}

function prepare(root, turbo) {
  const record = readRecord(root);
  // Read before compiling, so an edit made meanwhile is noticed next time.
  const inputs = hashMessageInputs(root);
  let generated = listGenerated(root, record.generated);
  if (record.inputs !== inputs || !sameGenerated(record.generated ?? {}, generated)) {
    turbo('setup', '--filter=@nibleaf/i18n');
    generated = listGenerated(root);
  }
  // `--only` skips the uncached message compile, which the step above covers.
  turbo('build', '--only', '--filter=@nibleaf/search');
  let client = hashClient(root);
  if (!client || record.client !== client) {
    turbo('build', '--only', '--filter=@nibleaf/server...');
    client = hashClient(root);
  }
  writeRecord(root, { inputs, generated, client });
}

export function prepareLocal(root = repositoryRoot) {
  const turboBin = join(root, 'node_modules/turbo/bin/turbo');
  if (!existsSync(turboBin)) {
    console.error('Run pnpm install first.');
    process.exit(1);
  }
  mkdirSync(join(root, '.cache'), { recursive: true });
  const release = takeLock(join(root, '.cache/prepare-local.lock'));
  let failure;
  try {
    prepare(root, (...args) => {
      const { error, status } = spawnSync(process.execPath, [turboBin, 'run', ...args, '--output-logs=errors-only'], { cwd: root, stdio: 'inherit' });
      if (error) throw error;
      if (status !== 0) {
        failure = status ?? 1;
        throw new Error('Preparing the generated files failed.');
      }
    });
  } catch (error) {
    if (!failure) throw error;
  } finally {
    release();
  }
  if (failure) process.exit(failure); // Turbo has already printed the reason.
}

if (import.meta.main) prepareLocal();
