import GithubSlugger from 'github-slugger';

// Svelte block openers are prose in framework documentation, not anchors.
const svelteBlocks = new Set(['each', 'if', 'await', 'key', 'snippet']);
export function headingId(text: string) {
  const id = /[ \t]\{#([\p{L}\p{N}_][\p{L}\p{M}\p{N}_.:-]*)\}[ \t]*$/u.exec(text)?.[1];
  return id && !svelteBlocks.has(id) ? id : undefined;
}

/*
 * The reader's heading ids: the one id generator the reader's renderer, the
 * search indexer and the chat's citation check all use (through
 * `@nibleaf/shared/reader-headings` for the last two). It is rehype-slug's
 * algorithm: every h1–h6 without an id, in document order, gets the
 * github-slugger slug of its text, so a repeated heading gets `-1`, `-2` and
 * the count runs across all six levels. An id the author set (which the
 * sanitizer has already prefixed) is kept and not counted.
 *
 * Kept free of parsers so the article renderer can import it without growing.
 */

/** The parts of a hast node the id generator reads. */
export interface ReaderHastNode {
  type: string;
  position?: { start: { offset?: number }; end?: { offset?: number } };
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: ReaderHastNode[];
}

const HEADING = /^h[1-6]$/;

/** A node's text as the DOM's `textContent` reads it: its text descendants, in order. */
export const readerHastText = (node: ReaderHastNode): string =>
  node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(readerHastText).join('');

/** The heading level of a hast node (1–6), or 0 when it is not a heading. */
export const readerHeadingRank = (node: ReaderHastNode): number =>
  node.type === 'element' && node.tagName && HEADING.test(node.tagName) ? Number(node.tagName[1]) : 0;

export function explicitSlug(slugger: GithubSlugger, id: string) {
  let result = id;
  while (Object.hasOwn(slugger.occurrences, result)) {
    const next = (slugger.occurrences[id] ?? 0) + 1;
    slugger.occurrences[id] = next;
    result = `${id}-${next}`;
  }
  slugger.occurrences[result] = 0;
  return result;
}

/** rehype plugin: gives the article's headings the reader's ids (see above). */
export function rehypeReaderHeadingIds() {
  return (tree: ReaderHastNode, file?: { value: unknown }) => {
    const source = String(file?.value ?? '');
    const slugger = new GithubSlugger();
    const generated: ReaderHastNode[] = [];
    const visit = (node: ReaderHastNode) => {
      if (readerHeadingRank(node)) {
        node.properties ??= {};
        if (!node.properties.id) {
          const last = node.children?.at(-1);
          const pos = last?.position;
          // Check source as well as rendered text: Markdown drops the backslash on an escaped brace.
          const id = last?.type === 'text' && pos?.end?.offset !== undefined ? headingId(source.slice(pos.start.offset, pos.end.offset)) : undefined;
          if (id && last?.value?.endsWith(`{#${id}}`)) {
            last.value = last.value.slice(0, -id.length - 3).trimEnd();
            node.properties.id = explicitSlug(slugger, id);
          } else generated.push(node);
        }
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(tree);
    for (const node of generated) if (node.properties) node.properties.id = slugger.slug(readerHastText(node));
  };
}
