import { canEdit } from '@nibleaf/shared/rbac';

export type ProposalState = 'open' | 'returned' | 'publishing' | 'published' | 'publish_failed' | 'withdrawn';

export interface ProposalText {
  title: string;
  description: string | null;
  content: string;
}

/** Whether the author changed anything (an empty description is no description). */
export const textChanged = (from: ProposalText, to: ProposalText): boolean =>
  from.title !== to.title.trim() || (from.description ?? '') !== (to.description ?? '') || from.content !== to.content;

interface TeamMember {
  user: { id: string; name: string | null; email: string };
  role: string;
}

/** Who can approve this author's proposals: people who can edit the site, never the author. */
export const approversFor = (members: readonly TeamMember[], authorId: string | undefined) =>
  members
    .filter((member) => member.user.id !== authorId && canEdit(member.role))
    .map((member) => ({ value: member.user.id, label: member.user.name?.trim() || member.user.email }));

/** One field's change as diff lines, so it reads like the page's text below it. */
export const fieldLines = (before: string | null, after: string | null) => [
  ...(before ? [{ type: 'removed' as const, text: before, oldLine: null, newLine: null }] : []),
  ...(after ? [{ type: 'added' as const, text: after, oldLine: null, newLine: null }] : []),
];
