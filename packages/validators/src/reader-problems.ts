import { z } from 'zod';

/** One thing readers ran into: a failed search, a question the assistant could
 * not answer well, or a page rated not helpful. The key is an opaque hash. */
const readerProblemKindSchema = z.enum(['search', 'question', 'page']);
export type ReaderProblemKind = z.infer<typeof readerProblemKindSchema>;

const readerProblemSignalSchema = z.object({ kind: readerProblemKindSchema, key: z.string().regex(/^[a-f0-9]{24,64}$/u) }).strict();
export type ReaderProblemSignal = z.infer<typeof readerProblemSignalSchema>;

/** The most signals one problem merges, and so the most one dismissal names. */
export const READER_PROBLEM_MAX_SIGNALS = 20;
const signals = z.array(readerProblemSignalSchema).min(1).max(READER_PROBLEM_MAX_SIGNALS);

const readerProblemEvidenceSchema = z
  .object({
    type: z.enum([
      /** Searches that found nothing. */
      'zero_results',
      /** Searches that found something, but no result was opened. */
      'no_clicks',
      /** Conversations with an unanswered question. */
      'unanswered',
      /** Conversations with an answer rated not helpful. */
      'answer_not_helpful',
      /** Not helpful votes on the page. */
      'page_not_helpful',
    ]),
    count: z.number().int().min(1),
  })
  .strict();
export type ReaderProblemEvidence = z.infer<typeof readerProblemEvidenceSchema>;

const readerProblemPageSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    language: z.string(),
    /** Why this page: readers rated it, a badly rated answer cited it, or its title is close to what they asked for. */
    match: z.enum(['rated', 'cited', 'similar_title']),
  })
  .strict();
export type ReaderProblemPage = z.infer<typeof readerProblemPageSchema>;

const readerProblemSchema = z
  .object({
    /** `kind:key` of the leading signal. */
    id: z.string(),
    /** False when the evidence is a one-off report rather than a repeated problem. */
    recurring: z.boolean(),
    /** Untrusted reader wording for a search or question; the page's title for a page. */
    subject: z.object({ kind: readerProblemKindSchema, text: z.string(), language: z.string().nullable() }).strict(),
    evidence: z.array(readerProblemEvidenceSchema).min(1),
    pages: z.array(readerProblemPageSchema).max(3),
    /** The rated page's path, for its analytics. Set with no `pages` when several pages share the path. */
    pagePath: z.string().nullable(),
    conversationId: z.string().nullable(),
    signals,
  })
  .strict();
export type ReaderProblem = z.infer<typeof readerProblemSchema>;

/** Where each kind of evidence stands. With any source `unavailable` (it could
 * not be read) or `partial` (there is more than was checked), the list is not
 * complete, and an empty one does not mean nothing needs attention. */
export const readerProblemsResultSchema = z
  .object({
    problems: z.array(readerProblemSchema).max(10),
    sources: z
      .object({
        /** `private`: search terms are never kept for private sites. `off`: the site does not store them. */
        search: z.enum(['available', 'partial', 'off', 'private', 'not_configured', 'unavailable']),
        /** `off`: the site stopped saving questions; ones saved earlier are still listed. */
        questions: z.enum(['available', 'partial', 'off', 'not_configured', 'unavailable']),
        feedback: z.enum(['available', 'partial', 'unavailable']),
      })
      .strict(),
  })
  .strict();
export type ReaderProblemsResult = z.infer<typeof readerProblemsResultSchema>;

/** Dismiss a problem, or undo it: every signal the problem listed. */
export const readerProblemDismissBody = z.object({ signals }).strict();
export type ReaderProblemDismissBody = z.infer<typeof readerProblemDismissBody>;
