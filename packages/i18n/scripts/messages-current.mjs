// Tells whether the generated interface messages match the catalogs, so local
// commands can skip a compile that would change nothing. `setup` records a
// fingerprint of its inputs and of the generated message lists when it ends.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const packageRoot = new URL('../', import.meta.url);
const record = '.cache/messages-fingerprint';

function fingerprint(root) {
  const files = [
    // Holds the compiler version and the compile options.
    'package.json',
    'project.inlang/settings.json',
    'scripts/generate-dashboard-catalogs.mjs',
    ...readdirSync(new URL('messages/', root))
      .sort()
      .map((name) => `messages/${name}`),
    // Generated: missing files, or files left by another branch, are not current.
    'src/paraglide/runtime.js',
    'src/paraglide/messages/_index.js',
    'src/generated/dashboard/messages/_index.js',
    'src/generated/dashboard/message-aliases.json',
  ];
  const hash = createHash('sha256');
  for (const file of files) {
    const contents = readFileSync(new URL(file, root));
    // The app's dev server writes its own cookie name here, so only require the file.
    hash
      .update(`${file}\0`)
      .update(file.endsWith('/runtime.js') ? '' : contents)
      .update('\0');
  }
  return hash.digest('hex');
}

export function messagesCurrent(root = packageRoot) {
  try {
    return readFileSync(new URL(record, root), 'utf8') === fingerprint(root);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export function recordMessages(root = packageRoot) {
  mkdirSync(new URL('.cache/', root), { recursive: true });
  writeFileSync(new URL(record, root), fingerprint(root));
}

if (import.meta.main) recordMessages();
