// Generates what the seed and the development servers import but Git does not
// hold: the interface messages, the built search package and the API client. Local
// commands run it first; production images already hold these files and never call it.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { messagesCurrent } from '../packages/i18n/scripts/messages-current.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const turboBin = fileURLToPath(new URL('../node_modules/turbo/bin/turbo', import.meta.url));
const apiClient = new URL('../apps/server/dist/rpc.mjs', import.meta.url);

function turbo(...args) {
  const { error, status } = spawnSync(process.execPath, [turboBin, 'run', ...args, '--output-logs=errors-only'], { cwd: root, stdio: 'inherit' });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}

export function prepareLocal() {
  if (!messagesCurrent()) turbo('setup', '--filter=@nibleaf/i18n');
  // `--only` skips the uncached message compile, which the line above covers.
  turbo('build', '--only', '--filter=@nibleaf/search');
  // The dashboard loads a thin client from the server build. It runs the same
  // code whatever the routes are, so build it once rather than on every start.
  if (!existsSync(apiClient)) turbo('build', '--only', '--filter=@nibleaf/server...');
}

if (import.meta.main) prepareLocal();
