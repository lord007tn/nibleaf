/*
 * Published readers have footnotes and the editor does not: it shows `[^1]: After ninety
 * days.` as that text. markdown-it reads a footnote of one word (`[^1]: Soon`) as a link
 * definition instead, so the editor hid it, made its calls links to "Soon", and a footnote
 * edited down to one word was lost. Here every footnote is text to the editor.
 */

/** The label a footnote opens with, for published readers (GFM). */
const OPENING = String.raw`\[\^(?:\\.|[^\\[\]\s])+\]:`;
const FOOTNOTE_START = new RegExp(`^${OPENING}`);
/** The same, on a line of its own. */
export const FOOTNOTE_LINE = new RegExp(`^ {0,3}${OPENING}`);

/** Labels are the same whatever their case and spaces, also to published readers. */
export const labelKey = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();

interface BlockState {
  src: string;
  bMarks: number[];
  tShift: number[];
  eMarks: number[];
}
type BlockRule<T extends BlockState> = (state: T, startLine: number, endLine: number, silent: boolean) => boolean;
interface BlockRuler<T extends BlockState> {
  getRules(chain: string): BlockRule<T>[];
  disable(name: string): unknown;
  enable(name: string): unknown;
  at(name: string, rule: BlockRule<T>): void;
}

/** Keep markdown-it's link definitions from taking in a footnote. Once per parser: the paragraph's setup sees to that. */
export function readFootnotesAsText<T extends BlockState>({ block: { ruler } }: { block: { ruler: BlockRuler<T> } }): void {
  // markdown-it has no way to read a rule by name: it is the one missing once disabled.
  const rules = ruler.getRules('');
  ruler.disable('reference');
  const others = new Set(ruler.getRules(''));
  ruler.enable('reference');
  const reference = rules.find((rule) => !others.has(rule));
  if (!reference) return;
  ruler.at('reference', (state, startLine, endLine, silent) => {
    const from = (state.bMarks[startLine] ?? 0) + (state.tShift[startLine] ?? 0);
    return !FOOTNOTE_START.test(state.src.slice(from, state.eMarks[startLine])) && reference(state, startLine, endLine, silent);
  });
}
