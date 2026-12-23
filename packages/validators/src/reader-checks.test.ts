import { describe, expect, it } from 'vitest';
import { createReaderCheckBody, READER_CHECK_TARGET_LIMIT, updateReaderCheckBody } from './reader-checks';
import { SEARCH_QUERY_MAX_LENGTH } from './search';

const body = { question: 'How do I export my docs?', languageCode: 'en', targets: [{ pageId: 'page-1' }] };

describe('createReaderCheckBody', () => {
  it('trims the question and collapses its whitespace, so a retyped question is the same one', () => {
    expect(createReaderCheckBody.parse({ ...body, question: '  How do\n I   export? ' }).question).toBe('How do I export?');
  });

  it('refuses an empty question and one longer than search accepts', () => {
    expect(createReaderCheckBody.safeParse({ ...body, question: '   ' }).success).toBe(false);
    expect(createReaderCheckBody.safeParse({ ...body, question: 'x'.repeat(SEARCH_QUERY_MAX_LENGTH) }).success).toBe(true);
    expect(createReaderCheckBody.safeParse({ ...body, question: 'x'.repeat(SEARCH_QUERY_MAX_LENGTH + 1) }).success).toBe(false);
  });

  it('needs one to five different answers', () => {
    const pages = (count: number) => Array.from({ length: count }, (_, index) => ({ pageId: `page-${index}` }));
    expect(createReaderCheckBody.safeParse({ ...body, targets: [] }).success).toBe(false);
    expect(createReaderCheckBody.safeParse({ ...body, targets: pages(READER_CHECK_TARGET_LIMIT) }).success).toBe(true);
    expect(createReaderCheckBody.safeParse({ ...body, targets: pages(READER_CHECK_TARGET_LIMIT + 1) }).success).toBe(false);
    expect(createReaderCheckBody.safeParse({ ...body, targets: [{ pageId: 'page-1' }, { pageId: 'page-1' }] }).success).toBe(false);
    const sections = [
      { pageId: 'page-1', sectionId: 'install', sectionTitle: 'Install' },
      { pageId: 'page-1', sectionId: 'update', sectionTitle: 'Update' },
    ];
    expect(createReaderCheckBody.safeParse({ ...body, targets: sections }).success).toBe(true);
  });

  it('takes a section only with both its id and its title', () => {
    expect(createReaderCheckBody.safeParse({ ...body, targets: [{ pageId: 'page-1', sectionId: 'install' }] }).success).toBe(false);
    expect(createReaderCheckBody.safeParse({ ...body, targets: [{ pageId: 'page-1', sectionTitle: 'Install' }] }).success).toBe(false);
  });

  it('drops fields it does not know, so a newer app can talk to an older server', () => {
    expect(createReaderCheckBody.parse({ ...body, audienceId: 'later' })).toEqual(body);
  });
});

describe('updateReaderCheckBody', () => {
  it('takes any one field and refuses an empty change', () => {
    expect(updateReaderCheckBody.parse({ question: ' New  wording ' })).toEqual({ question: 'New wording' });
    expect(updateReaderCheckBody.safeParse({}).success).toBe(false);
    expect(updateReaderCheckBody.safeParse({ audienceId: 'later' }).success).toBe(false);
  });
});
