import { describe, expect, it } from 'vitest';
import {
  cleanSearchText,
  createDocIndex,
  foldSearchText,
  normalizeArabicSearchText,
  readerRelevanceScore,
  readerSearchFields,
  readerSearchTerms,
  type SearchDoc,
  searchDocs,
} from './index';

const doc = (id: string, title: string, content = ''): SearchDoc => ({ id, title, path: id, content, headings: '', description: '' });
const reader = { relevance: 'reader' as const };

describe('published reader relevance', () => {
  // ReDoS bounds (CodeQL js/polynomial-redos): untrusted queries and page bodies
  // must stay linear. Steady-state latency lives in `pnpm bench:reader`.
  // Their cost is bounded in reader-relevance.growth.test.ts (pnpm test:growth).
  it.each([
    ['spaces, then one letter', (n: number) => `${' '.repeat(n - 1)}x`, 240_000],
    ['letter-space pairs', (n: number) => 'a '.repeat(n / 2), 100_000],
    ['open brackets', (n: number) => '[('.repeat(n / 2), 320_000],
    ['unclosed comments', (n: number) => '<!--'.repeat(n / 4), 400_000],
    ['backticks', (n: number) => '`'.repeat(n), 600_000],
    ['unbalanced code spans', (n: number) => '`a``'.repeat(n / 4), 64_000],
    ['unclosed fences', (n: number) => '```\n'.repeat(n / 4), 64_000],
    ['unclosed tags, then one letter', (n: number) => `${'<T>'.repeat(n / 3)}x`, 78_000],
  ] as const)('reads adversarial input: %s', (_label, build, n) => {
    const large = build(4 * n);
    expect(large.length).toBeGreaterThanOrEqual(4 * n - 3);
    expect(readerSearchTerms(large).size).toBeLessThanOrEqual(2);
    expect(cleanSearchText(large).length).toBeLessThanOrEqual(large.length + 2);
  });

  it('rejects oversized reader queries before retrieval', async () => {
    const index = await createDocIndex([doc('invoice', 'Invoice')]);
    expect(await searchDocs(index, 'invoice '.repeat(12_500), reader)).toEqual([]);
    expect(await searchDocs(index, `${'invoice '.repeat(24)}invoice`, reader)).toEqual([expect.objectContaining({ id: 'invoice' })]);
  });

  // Orama folds accents when it indexes and queries; relevance must fold the same
  // way or it rejects what retrieval found. Display keeps the original text.
  it.each([
    ['cafe', 'Café', 'Order at the café counter.'],
    ['resume', 'Résumé', 'Upload your résumé here.'],
    ['café', 'Cafe', 'Order at the cafe counter.'],
  ])('matches %s to %s through the retrieval tokenizer accent folding', async (query, title, body) => {
    const index = await createDocIndex([doc('page', title, body), doc('other', 'Billing', 'Download your invoice.')]);
    const hits = await searchDocs(index, query, reader);
    expect(hits.map((hit) => hit.id)).toEqual(['page']);
    expect(hits[0]?.title).toBe(title);
    expect(hits[0]?.snippet).toBe(body);
  });

  it('folds accents in French indexes too and centers the snippet on the accented word', async () => {
    const filler = 'Texte d’introduction sans rapport. '.repeat(12);
    const index = await createDocIndex([doc('cv', 'Candidature', `${filler}Joignez votre Résumé au dossier.`)], 'french');
    const [hit] = await searchDocs(index, 'resume', reader);
    expect(hit?.id).toBe('cv');
    expect(hit?.snippet).toContain('Résumé');
  });

  it('keeps identifiers from fenced and inline code searchable', async () => {
    const index = await createDocIndex([
      doc('button', 'Forms', 'Render a save button:\n\n```tsx\n<Button>Save</Button>\n```\n\nThen submit.'),
      doc('generics', 'Collections', 'Use a typed `Map<T>` for lookups.'),
      doc('other', 'Billing', 'Download your invoice.'),
    ]);
    expect((await searchDocs(index, 'Button', reader)).map((hit) => hit.id)).toEqual(['button']);
    expect((await searchDocs(index, 'T', reader)).map((hit) => hit.id)).toEqual(['generics']);
    expect(cleanSearchText('```tsx\n<Button>Save</Button>\n```')).toBe('<Button>Save</Button>');
    expect(cleanSearchText('Use a typed `Map<T>` for lookups.')).toBe('Use a typed Map<T> for lookups.');
  });

  it('removes markup from prose only, keeping code literal', () => {
    expect(cleanSearchText('<Callout>Use **care**</Callout> with `<Callout>` and\n~~~\n# not a heading\n~~~')).toBe(
      'Use care with <Callout> and # not a heading',
    );
    // An unclosed fence runs to the end of the page; an unmatched backtick stays text.
    expect(cleanSearchText('Intro.\n\n````js\nconst a = `x`;\n```\nstill code')).toBe('Intro. const a = `x`; ``` still code');
    expect(cleanSearchText('A lone ` backtick and ``a pair``.')).toBe('A lone ` backtick and a pair.');
    // Author text cannot forge a code placeholder.
    expect(cleanSearchText(`${String.fromCharCode(0xe0_00)}0${String.fromCharCode(0xe0_01)} <b>x</b>`)).toBe('0 x');
  });

  it('rejects nonsense while allowing a validated one-letter typo', async () => {
    const index = await createDocIndex([
      doc('invoice', 'Invoice', 'Download your invoice.'),
      doc('passport', 'Passport records', 'A passwore is a deliberately close typo in unrelated material.'),
      doc('noise', 'Sense of direction', 'No sense in the xyzv example.'),
    ]);
    expect(await searchDocs(index, 'xqzv nonsense', reader)).toEqual([]);
    expect((await searchDocs(index, 'password', reader)).map((hit) => hit.id)).toEqual(['passport']);
    expect((await searchDocs(index, 'invoice', reader))[0]?.id).toBe('invoice');
    expect((await searchDocs(index, 'invoi', reader))[0]?.id).toBe('invoice');
  });

  it('drops weak tails while retaining title, heading and body matches', async () => {
    const index = await createDocIndex([
      doc('cancel', 'Cancel reservation', 'Open the reservation and cancel it.'),
      doc('tail', 'Dashboard', 'The reservation is displayed here.'),
      { ...doc('heading', 'Booking guide', 'Follow the steps.'), headings: 'Cancel reservation' },
      doc('body', 'Billing', 'Download the invoice from your account.'),
    ]);
    expect((await searchDocs(index, 'cancel reservation', reader)).map((hit) => hit.id)).toEqual(['cancel', 'heading']);
    expect((await searchDocs(index, 'invoice', reader))[0]?.id).toBe('body');
  });

  it('applies the relative floor to weak prefix-only body matches', async () => {
    const index = await createDocIndex([
      doc('invoice', 'Invoice'),
      doc('body', 'Billing', 'Download your invoice.'),
      doc('weak-prefix', 'Exports', 'A list of invoices.'),
    ]);
    expect((await searchDocs(index, 'invoice', reader)).map((hit) => hit.id)).toEqual(['invoice', 'body']);
  });

  it('keeps Arabic recall and folds ta marbuta only for matching', async () => {
    const index = await createDocIndex(
      [doc('invoice', 'الفاتورة', 'حمّل الفاتورة من الحساب.'), doc('cancel', 'إلغاء الحجز', 'يمكن إلغاء الحجز هنا.')],
      'arabic',
    );
    expect(normalizeArabicSearchText('الفاتورة')).toBe(normalizeArabicSearchText('الفاتوره'));
    expect((await searchDocs(index, 'الفاتوره', reader))[0]).toMatchObject({ id: 'invoice', title: 'الفاتورة', snippet: 'حمّل الفاتورة من الحساب.' });
    expect((await searchDocs(index, 'إلغاء الحجز', reader))[0]?.id).toBe('cancel');
    expect(await searchDocs(index, 'xqzv nonsense', reader)).toEqual([]);
  });

  it('cleans imported markdown once and centers on the first present query term', async () => {
    const content = `> [!IMPORTANT]\n---\n\\-1- To extend [reservations](https://example.test) use <b>Settings</b>. ![](zvtn4xmp.jpg) \\-6- Save.\n${'Opening text. '.repeat(30)}Download the invoice now. ${'Trailing text. '.repeat(30)}`;
    const index = await createDocIndex([doc('billing', 'Billing', content)]);
    const hit = (await searchDocs(index, 'missing invoice', reader))[0];
    // One body term in a two-term query is intentionally below the floor.
    expect(hit).toBeUndefined();
    const [invoice] = await searchDocs(index, 'invoice', reader);
    expect(invoice?.snippet).toContain('invoice');
    expect(invoice?.snippet).not.toMatch(/\\-|jpg\)|\[!|---|<b>|\]\(/);
    expect(cleanSearchText(content)).toContain('To extend reservations use Settings. Save.');
    expect(cleanSearchText('<section><button>Invoice</button></section>')).toBe('Invoice');
  });
});

// Arabic questions about a product usually name it in Latin letters, among
// words no page repeats ("how do I", "I want to"). The product term decides.
describe('Arabic questions that name an English product term', () => {
  const arabicPages = [
    doc('webhook', 'إعداد webhook', 'أضف عنوان الاستقبال ثم احفظ.'),
    doc('billing', 'الفواتير', 'حمّل الفاتورة من الحساب. يصل إشعار webhook عند الدفع.'),
    doc('members', 'الأعضاء', 'ادعُ زملاءك إلى الفريق.'),
  ];
  const englishPages = [
    doc('webhook', 'Set up a webhook', 'Add the receiving address, then save.'),
    doc('billing', 'Billing', 'Download the invoice. A webhook is sent on payment.'),
    doc('members', 'Members', 'Invite your team.'),
  ];
  const ids = async (pages: SearchDoc[], query: string, language?: 'arabic') =>
    (await searchDocs(await createDocIndex(pages, language), query, reader)).map((hit) => hit.id);

  it.each(['اضبط webhook', 'كيف اضبط webhook', 'وش اسوي عشان افعل webhook'])('finds the page the product term names: %s', async (query) => {
    expect(await ids(arabicPages, query, 'arabic')).toEqual(['webhook']);
    expect(await ids(englishPages, query)).toEqual(['webhook']);
  });

  it('finds the page when the term is in a heading or starts a title word', async () => {
    const heading = { ...doc('heading', 'الإشعارات', 'أضف عنوان الاستقبال.'), headings: 'التحقق من webhook' };
    expect(await ids([heading, doc('members', 'الأعضاء')], 'كيف اتحقق من ال webhook عندي', 'arabic')).toEqual(['heading']);
    expect(await ids([doc('plural', 'كل webhooks')], 'كيف اضبط webhook عندي', 'arabic')).toEqual(['plural']);
  });

  it('ranks a page that also matches the Arabic words first', async () => {
    const pages = [doc('list', 'قائمة webhook'), doc('delete', 'حذف webhook', 'كيف تحذف عنوان الاستقبال.')];
    expect(await ids(pages, 'كيف حذف webhook', 'arabic')).toEqual(['delete', 'list']);
    // Also when the question is so long that both pages rest on the product term.
    const long = [doc('a', 'قائمة webhook'), doc('b', 'حذف webhook')];
    expect(await ids(long, 'لو سمحت وش اسوي عشان اقدر حذف webhook', 'arabic')).toEqual(['b', 'a']);
  });

  it('needs every product term in the title or headings', async () => {
    expect(await ids([doc('webhook', 'إعداد webhook')], 'كيف اربط webhook مع zapier', 'arabic')).toEqual([]);
  });

  it('still answers nothing when no term is on the site', async () => {
    expect(await ids(arabicPages, 'كيف اضبط xqzv', 'arabic')).toEqual([]);
    expect(await ids(arabicPages, 'xqzv nonsense', 'arabic')).toEqual([]);
  });

  // The formula every query used before: average field weight times the share of words found.
  it('scores a question in one language exactly as before', () => {
    const before = (terms: Set<string>, fields: ReturnType<typeof readerSearchFields>) => {
      const weights = [...terms].map((term) =>
        Math.max(
          0,
          ...fields.map(({ terms: words, weight }) => {
            if (words.has(term)) return weight;
            return term.length >= 3 && [...words].some((word) => word.startsWith(term)) ? weight * 0.75 : 0;
          }),
        ),
      );
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      return (total / terms.size) * (weights.filter((weight) => weight > 0).length / terms.size);
    };
    const queries = {
      english: ['webhook', 'set up a webhook', 'how do I set up a webhook', 'invoice payment', 'webhook 401', 'v2 api', 'café webhook'],
      arabic: ['الفاتورة', 'كيف احمل الفاتورة', 'وش اسوي عشان ادعو الأعضاء', 'إشعار عند الدفع', 'خطأ 401', 'x الفاتورة'],
    };
    for (const page of [...arabicPages, ...englishPages]) {
      for (const query of [...queries.english, ...queries.arabic]) {
        const terms = readerSearchTerms(query);
        const fields = readerSearchFields(page);
        expect(readerRelevanceScore(terms, fields), `${query} on ${page.title}`).toBe(before(terms, fields));
      }
    }
  });
});

describe('foldSearchText', () => {
  it('folds page-sized text without overflowing the stack, unit for unit', () => {
    const page = 'Café résumé naïve. '.repeat(200_000);
    const folded = foldSearchText(page);
    expect(folded).toHaveLength(page.length);
    expect(folded.slice(0, 19)).toBe('cafe resume naive. ');
    expect(folded.endsWith('cafe resume naive. ')).toBe(true);
  });
});
