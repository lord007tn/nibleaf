import type { Heading } from './site';

/*
 * Finds the section of a translated page that corresponds to a section of the
 * page it translates. Heading ids are slugs of each language's own text, so
 * the only thing two translations share is the order of their headings.
 *
 * A wrong section is worse than the top of the page, so this answers only while
 * the two outlines agree. Known limit: two translated sections that swapped
 * places and share no text (no product name, no heading left untranslated)
 * can't be told apart from sections in the same order.
 */

type OutlineHeading = Pick<Heading, 'depth' | 'text' | 'id'>;

interface OutlineNode {
  heading?: OutlineHeading;
  parent?: OutlineNode;
  children: OutlineNode[];
}

/** The headings as a tree: a heading's parent is the nearest earlier one that is less deep. */
const outlineTree = (headings: readonly OutlineHeading[]): { root: OutlineNode; nodes: OutlineNode[] } => {
  const root: OutlineNode = { children: [] };
  const nodes: OutlineNode[] = [];
  let last = root;
  for (const heading of headings) {
    let parent = last;
    while (parent.heading && parent.parent && parent.heading.depth >= heading.depth) parent = parent.parent;
    last = { heading, parent, children: [] };
    parent.children.push(last);
    nodes.push(last);
  }
  return { root, nodes };
};

/** Index of each text that names exactly one of the headings. */
const uniqueTexts = (nodes: readonly OutlineNode[]): Map<string, number> => {
  const indexes = new Map<string, number>();
  const repeated = new Set<string>();
  for (const [index, node] of nodes.entries()) {
    const text = node.heading?.text.trim().toLowerCase() ?? '';
    if (indexes.has(text)) repeated.add(text);
    indexes.set(text, index);
  }
  for (const text of repeated) indexes.delete(text);
  return indexes;
};

/** Whether two lists of sibling headings line up one to one: the same number at
 * the same depths, and no text both share (an "API" left in English) that sits
 * at a different place in each. */
const siblingsMatch = (source: readonly OutlineNode[], target: readonly OutlineNode[]): boolean => {
  if (source.length !== target.length) return false;
  if (source.some((node, index) => node.heading?.depth !== target[index]?.heading?.depth)) return false;
  const targetTexts = uniqueTexts(target);
  for (const [text, index] of uniqueTexts(source)) {
    const other = targetTexts.get(text);
    if (other !== undefined && other !== index) return false;
  }
  return true;
};

/**
 * The id in `target` of the section `id` names in `source`, matched by position
 * under the same parent, level by level. Where the outlines stop agreeing it
 * returns the nearest parent section that did match, and `null` (open the page
 * at the top) when none did or `id` isn't in `source`.
 */
export function matchSection(source: readonly OutlineHeading[], target: readonly OutlineHeading[], id: string): string | null {
  const from = outlineTree(source);
  const path: OutlineNode[] = [];
  for (let node = from.nodes.find((item) => item.heading?.id === id); node?.heading; node = node.parent) path.unshift(node);
  let sourceParent = from.root;
  let targetParent = outlineTree(target).root;
  for (const node of path) {
    if (!siblingsMatch(sourceParent.children, targetParent.children)) break;
    const mapped = targetParent.children[sourceParent.children.indexOf(node)];
    if (!mapped) break;
    sourceParent = node;
    targetParent = mapped;
  }
  return targetParent.heading?.id ?? null;
}
