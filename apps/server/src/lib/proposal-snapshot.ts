import { pageDiffLimit } from '@nibleaf/shared/page-history';
import { interpolateVariables, type SiteSnapshot, type SnapshotPage, variablesFromConfig } from '@nibleaf/shared/site';
import type { DeploymentDiffLine } from '@/actions/deployments';
import { hunksOf, mergeLines } from './merge-lines';

/** The fields a proposal can change, as an author writes them (with `{{ variables }}`). */
export interface ProposalText {
  title: string;
  description: string | null;
  content: string;
}

export const livePage = (live: SiteSnapshot, pageId: string): SnapshotPage | null =>
  live.pages.find((page) => page.id === pageId && page.kind === 'PAGE') ?? null;

/** An empty description and none are the same thing to a reader. */
export const sameText = (a: ProposalText, b: ProposalText): boolean =>
  a.title === b.title && (a.description || null) === (b.description || null) && a.content === b.content;

/** `text` as readers of the live version would see it: a snapshot stores its
 *  pages with the variables already replaced. */
export const publishedText = (live: SiteSnapshot, text: ProposalText): ProposalText => {
  const variables = variablesFromConfig(live.project.config);
  return {
    title: interpolateVariables(text.title, variables),
    description: text.description ? interpolateVariables(text.description, variables) : text.description,
    content: interpolateVariables(text.content, variables),
  };
};

/**
 * What a new proposal starts from. The draft only when it publishes exactly what
 * is live, which keeps its `{{ variables }}`; otherwise the live text, so
 * nobody's unpublished edit is shown to the author or carried into the proposal.
 * Decided for the whole page, so the base is one consistent copy.
 */
export const proposalBase = (live: SiteSnapshot, page: SnapshotPage, draft: ProposalText): ProposalText => {
  const { title, description, content } = !pageDiffLimit(draft.content) && sameText(publishedText(live, draft), page) ? draft : page;
  return { title, description, content };
};

/**
 * The live version with one page's text replaced. Everything else (settings,
 * languages, navigation, redirects and every other page) stays exactly as it is
 * live, so nothing unpublished can go out with it. Never build this from drafts.
 */
export const proposalSnapshot = (live: SiteSnapshot, pageId: string, text: ProposalText, now: string): SiteSnapshot => ({
  ...live,
  generatedAt: now,
  pages: live.pages.map((page) => {
    if (page.id !== pageId) return page;
    // The publish worker measures the page's images again.
    const { imageDimensions: _imageDimensions, ...rest } = page;
    return { ...rest, ...publishedText(live, text), updatedAt: now };
  }),
});

const mergeValue = <T>(base: T, ours: T, theirs: T): { value: T } | null => {
  if (theirs === base || ours === theirs) return { value: ours };
  return ours === base ? { value: theirs } : null;
};

/** The shared draft with the proposal's change added, or null when the draft has
 *  different edits in the same place (or is too large to compare). */
export const mergeProposal = (base: ProposalText, draft: ProposalText, proposed: ProposalText): ProposalText | null => {
  if (pageDiffLimit(draft.content)) return null;
  const title = mergeValue(base.title, draft.title, proposed.title);
  const description = mergeValue(base.description || null, draft.description || null, proposed.description || null);
  const content = mergeLines(base.content, draft.content, proposed.content);
  return title && description && content !== null ? { title: title.value, description: description.value, content } : null;
};

/** Whether the live page already has the proposal's change, with or without
 *  other edits elsewhere on it. */
export const carriesChange = (live: SiteSnapshot, page: SnapshotPage, base: ProposalText, proposed: ProposalText): boolean => {
  const before = publishedText(live, base);
  const after = publishedText(live, proposed);
  if (sameText(before, after)) return false;
  if (sameText(after, page)) return true;
  if (pageDiffLimit(page.content)) {
    // Never split or diff a large live page. Check changed fields only. For
    // added sections require the complete proposed body at a line boundary,
    // and reject an ambiguous match (e.g. a deletion leaving just a prefix).
    if (before.title !== after.title && page.title !== after.title) return false;
    if ((before.description || null) !== (after.description || null) && (page.description || null) !== (after.description || null)) return false;
    if (before.content === after.content || page.content === after.content) return true;
    const includesBody = (body: string) => page.content.startsWith(`${body}\n`) || page.content.endsWith(`\n${body}`);
    return after.content !== '' && page.content !== before.content && includesBody(after.content) && !includesBody(before.content);
  }
  const merged = mergeProposal(before, page, after);
  return merged !== null && sameText(merged, page);
};

/**
 * The changes, as written, to text that has a variable before or after. A diff of
 * what readers see hides a variable that was added, removed or moved ("Acme" and
 * `{{product}}` look the same), and approving still puts it in the shared draft.
 * A name that is no variable of the live version shows as it is in that diff already.
 */
export const variableLines = (live: SiteSnapshot, base: ProposalText, proposed: ProposalText): DeploymentDiffLine[] => {
  const variables = variablesFromConfig(live.project.config);
  const hasVariable = (text: string) => [...text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].some(([, key = '']) => Object.hasOwn(variables, key));
  const field = (before: string, after: string): DeploymentDiffLine[] =>
    before === after || !(hasVariable(before) || hasVariable(after))
      ? []
      : [
          ...(before ? [{ type: 'removed' as const, text: before, oldLine: null, newLine: null }] : []),
          ...(after ? [{ type: 'added' as const, text: after, oldLine: null, newLine: null }] : []),
        ];
  const before = base.content.split('\n');
  let shift = 0;
  const content = hunksOf(before, proposed.content.split('\n')).flatMap(({ start, end, lines }): DeploymentDiffLine[] => {
    const first = start + shift + 1;
    shift += lines.length - (end - start);
    const removed = before.slice(start, end);
    if (!(hasVariable(removed.join('\n')) || hasVariable(lines.join('\n')))) return [];
    return [
      ...removed.map((text, index) => ({ type: 'removed' as const, text, oldLine: start + index + 1, newLine: null })),
      ...lines.map((text, index) => ({ type: 'added' as const, text, oldLine: null, newLine: first + index })),
    ];
  });
  return [...field(base.title, proposed.title), ...field(base.description ?? '', proposed.description ?? ''), ...content];
};
