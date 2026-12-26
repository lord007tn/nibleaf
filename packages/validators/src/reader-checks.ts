import { z } from 'zod';
import { SEARCH_QUERY_MAX_LENGTH } from './search';

/** Most questions one site can save. */
export const READER_CHECK_LIMIT = 50;
/** Most pages that can count as the answer to one question. */
export const READER_CHECK_TARGET_LIMIT = 5;

/** A page that answers a question and, optionally, the section of it that does. */
export const readerCheckTargetSchema = z
  .object({
    pageId: z.string().min(1).max(64),
    sectionId: z.string().min(1).max(300).optional(),
    sectionTitle: z.string().min(1).max(300).optional(),
  })
  .refine((target) => (target.sectionId === undefined) === (target.sectionTitle === undefined), {
    message: 'A section needs both its id and its title.',
  });
export type ReaderCheckTarget = z.infer<typeof readerCheckTargetSchema>;

const question = z
  .string()
  .transform((value) => value.trim().replace(/\s+/g, ' '))
  .pipe(z.string().min(1).max(SEARCH_QUERY_MAX_LENGTH));

const targets = z
  .array(readerCheckTargetSchema)
  .min(1)
  .max(READER_CHECK_TARGET_LIMIT)
  .refine((list) => new Set(list.map((target) => JSON.stringify([target.pageId, target.sectionId ?? null]))).size === list.length, {
    message: 'Each page and section can be added once.',
  });

export const createReaderCheckBody = z.object({ question, languageCode: z.string().min(1).max(35), targets });
export type CreateReaderCheckBody = z.infer<typeof createReaderCheckBody>;

export const updateReaderCheckBody = createReaderCheckBody
  .partial()
  .refine((body) => Object.values(body).some((value) => value !== undefined), { message: 'Nothing to change.' });
export type UpdateReaderCheckBody = z.infer<typeof updateReaderCheckBody>;

/** `draft` is the hash of the draft being reviewed: people reviewing the same one share a run. */
export const readerCheckResultsQuery = z.object({ draft: z.string().min(1).max(128).optional() });
