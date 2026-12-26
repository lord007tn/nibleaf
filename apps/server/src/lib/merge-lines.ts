import { diffArrays } from 'diff';

/** One changed stretch of the base: lines [start, end) become `lines`. */
interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

/** Where `changed` differs from `base`, in order. */
export const hunksOf = (base: string[], changed: string[]): Hunk[] => {
  const hunks: Hunk[] = [];
  let at = 0;
  let open: Hunk | null = null;
  for (const part of diffArrays(base, changed)) {
    if (!(part.added || part.removed)) {
      at += part.value.length;
      open = null;
      continue;
    }
    if (!open) {
      open = { start: at, end: at, lines: [] };
      hunks.push(open);
    }
    if (part.removed) {
      at += part.value.length;
      open.end = at;
    } else {
      open.lines.push(...part.value);
    }
  }
  return hunks;
};

const sameHunk = (a: Hunk, b: Hunk) =>
  a.start === b.start && a.end === b.end && a.lines.length === b.lines.length && a.lines.every((line, index) => line === b.lines[index]);

/**
 * Apply both sides' changes to `base`, or null when they conflict. The same
 * change on both sides counts once. Different changes must have an unchanged
 * line between them: neighbouring edits are a conflict, because which one comes
 * first is a guess. Positions come from the base alone, so a repeated block is
 * never mistaken for another (`applyPatch` searches for a place that fits).
 */
export const mergeLines = (base: string, ours: string, theirs: string): string | null => {
  if (ours === base || ours === theirs) return theirs;
  if (theirs === base) return ours;
  // Split on the newline itself, so a missing final newline survives the join.
  const lines = base.split('\n');
  const merged: Hunk[] = [];
  const hunks = [...hunksOf(lines, ours.split('\n')), ...hunksOf(lines, theirs.split('\n'))];
  for (const hunk of hunks.sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = merged.at(-1);
    if (last && sameHunk(last, hunk)) continue;
    if (last && hunk.start <= last.end) return null;
    merged.push(hunk);
  }
  const result: string[] = [];
  let at = 0;
  for (const hunk of merged) {
    result.push(...lines.slice(at, hunk.start), ...hunk.lines);
    at = hunk.end;
  }
  return [...result, ...lines.slice(at)].join('\n');
};
