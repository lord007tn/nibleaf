import { Worker } from 'node:worker_threads';
import { ImportError } from '@/errors';

export const MAX_MINTIGNORE_BYTES = 65_536;
const MAX_RULES = 1024;
const MAX_WILDCARDS = 8;
const MATCH_TIMEOUT_MS = 1500;

export const mintignoreLimit = () =>
  new ImportError({
    code: 'import:limit',
    message: 'Simplify .mintignore and try again. Use up to 64 KiB, 1024 rules and 8 wildcards per rule.',
    details: { reason: 'mintignore_limit' },
  });

// ignore compiles repository patterns to regular expressions. Keep compilation
// and matching off the request thread, with one deadline for the entire tree.
export const ignoredMintlifyFiles = async (text: string, paths: Set<string>, baseDir: string) => {
  if (Buffer.byteLength(text) > MAX_MINTIGNORE_BYTES) throw mintignoreLimit();
  const rules = text.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith('#'));
  if (rules.length > MAX_RULES || rules.some((rule) => (rule.match(/[?*[]/g)?.length ?? 0) > MAX_WILDCARDS)) throw mintignoreLimit();
  if (!rules.length) return new Set<string>();

  const worker = new Worker(new URL('./mintignore-worker.mjs', import.meta.url), {
    workerData: { rules, paths: [...paths], baseDir },
    execArgv: [],
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const ignored = await new Promise<string[]>((resolve, reject) => {
      timer = setTimeout(() => reject(mintignoreLimit()), MATCH_TIMEOUT_MS);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Mintlify exclusion worker exited without a result.')));
    });
    return new Set(ignored);
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
};
