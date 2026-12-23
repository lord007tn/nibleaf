import { PAGE_DIFF_MAX_BYTES } from '@nibleaf/shared/page-history';
import { z } from 'zod';

/** Far above the longest reviewable page, which the server refuses with a reason
 *  the author can act on. This only bounds what is read at all. */
const content = z.string().max(4 * PAGE_DIFF_MAX_BYTES);

/** The page fields a proposal can change. The same limits as `updatePageBody`;
 *  the server also refuses text too long to review as a diff. */
const proposalText = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(500).nullable(),
  content,
});

const revision = z.number().int().positive();
const reviewerId = z.string().min(1).max(200);
const comment = z.string().trim().min(1).max(4000);

export const createChangeProposalBody = proposalText.extend({
  pageId: z.string().min(1).max(200),
  /** The text the author started from, as `GET /base` returned it. */
  base: z.object({ title: z.string().max(4000), description: z.string().max(4000).nullable(), content }),
  reviewerId,
  note: z.string().trim().max(1000).optional(),
});
export type CreateChangeProposalBody = z.infer<typeof createChangeProposalBody>;

export const updateChangeProposalBody = proposalText.extend({ expectedRevision: revision, reviewerId });
export type UpdateChangeProposalBody = z.infer<typeof updateChangeProposalBody>;

export const commentChangeProposalBody = z.object({ body: comment });

export const returnChangeProposalBody = z.object({ revision, body: comment });
export type ReturnChangeProposalBody = z.infer<typeof returnChangeProposalBody>;

export const approveChangeProposalBody = z.object({
  revision,
  /** The digest of the exact site version the approver reviewed. */
  scopeHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ApproveChangeProposalBody = z.infer<typeof approveChangeProposalBody>;
