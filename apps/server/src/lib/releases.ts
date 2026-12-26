import { z } from 'zod';

const RELEASE = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export const releaseSchema = z.string().max(50).regex(RELEASE);

/** The release this image was built as, or null for a commit or local build. */
export const runningRelease = (): string | null => {
  const parsed = releaseSchema.safeParse(process.env.NIBLEAF_IMAGE_VERSION);
  return parsed.success ? parsed.data : null;
};

/** Negative when `a` is older than `b`. A pre-release is older than its release. */
export const compareReleases = (a: string, b: string): number => {
  const left = RELEASE.exec(a);
  const right = RELEASE.exec(b);
  if (!(left && right)) throw new TypeError('Not a release version.');
  for (const part of [1, 2, 3]) {
    const difference = Number(left[part]) - Number(right[part]);
    if (difference !== 0) return difference;
  }
  if (left[4] === right[4]) return 0;
  if (!left[4]) return 1;
  if (!right[4]) return -1;
  return left[4].localeCompare(right[4], 'en', { numeric: true });
};
