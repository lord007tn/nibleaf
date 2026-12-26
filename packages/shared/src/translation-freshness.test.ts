import { describe, expect, it } from 'vitest';
import { isPageTranslation } from './site';
import { type ChangeGroup, pairTranslations, sourceHighlights } from './translation-freshness';

type Page = { id: string; path: string; translationKey: string | null };
const page = (id: string, path: string, translationKey: string | null = null): Page => ({ id, path, translationKey });

/** The rule the pairing replaced: each source scans the unused candidates in order. */
const oneByOne = (sources: Page[], candidates: Page[]) => {
  const unused = [...candidates];
  const pairs: Array<[string, string]> = [];
  for (const source of sources) {
    const index = unused.findIndex((candidate) => isPageTranslation(source, candidate));
    if (index >= 0) pairs.push([unused.splice(index, 1)[0]?.id ?? '', source.id]);
  }
  return pairs.sort();
};
const paired = (sources: Page[], candidates: Page[]) => [...pairTranslations(sources, candidates)].map(([id, source]) => [id, source.id]).sort();

describe('pairTranslations', () => {
  it('pairs by translation key first, then by path, and uses each candidate once', () => {
    const sources = [page('s1', 'start', 'start'), page('s2', 'copy', 'start'), page('s3', 'faq'), page('s4', 'faq')];
    const candidates = [page('c1', 'bidaya', 'start'), page('c2', 'faq', 'other'), page('c3', 'extra')];
    expect(paired(sources, candidates)).toEqual([
      ['c1', 's1'],
      ['c2', 's3'],
    ]);
  });

  it('gives the same pairs as checking one page at a time, duplicates included', () => {
    // A small deterministic generator, so few keys and paths collide often.
    let seed = 7;
    const pick = (count: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % count;
    };
    const pages = (prefix: string) =>
      Array.from({ length: 12 }, (_, index) => page(`${prefix}${index}`, `p${pick(6)}`, pick(2) ? `k${pick(4)}` : pick(2) ? '' : null));
    for (let run = 0; run < 300; run += 1) {
      const sources = pages('s');
      const candidates = pages('c');
      expect(paired(sources, candidates)).toEqual(oneByOne(sources, candidates));
    }
  });
});

describe('sourceHighlights', () => {
  const only = (group: ChangeGroup, before: string, after: string) => {
    const { [group]: found, ...others } = sourceHighlights(before, after);
    for (const other of Object.values(others)) expect(other).toEqual({ removed: [], added: [], more: 0 });
    return { removed: found.removed, added: found.added };
  };

  it.each<[string, ChangeGroup, string, string, string[], string[]]>([
    ['a number', 'numbers', 'Kept for 7 days.', 'Kept for 14 days.', ['7'], ['14']],
    ['a percentage', 'numbers', 'Save 10%.', 'Save 12.5 %.', ['10%'], ['12.5 %']],
    ['a bold label', 'labels', 'Ask an **Admin**.', 'Ask an **Owner**.', ['Admin'], ['Owner']],
    ['a bold label with an underscore', 'labels', 'Set __MAX_SIZE__.', 'Set __MIN_SIZE__.', ['MAX_SIZE'], ['MIN_SIZE']],
    ['a bold link', 'labels', 'Open **[Team](/team)**.', 'Open **[People](/team)**.', ['Team'], ['People']],
    ['an inline field', 'code', 'Send `user_id`.', 'Send `account_id`.', ['user_id'], ['account_id']],
    ['a fenced command', 'code', '```bash\nnpm i\n```', '```sh\npnpm i\n```', ['npm i'], ['pnpm i']],
    ['a link', 'links', 'See [setup](/guide/v1).', 'See [setup](/guide/v2).', ['/guide/v1'], ['/guide/v2']],
    ['a link with a title', 'links', '[a](</x y> "t")', '[a](/z "t")', ['/x y'], ['/z']],
    ['an image', 'links', '![shot](/a_(1).png)', '![shot](/b_(1).png)', ['/a_(1).png'], ['/b_(1).png']],
    ['an attribute', 'links', '<Card href="/a">x</Card>', '<Card href="/b">x</Card>', ['/a'], ['/b']],
    ['a bare address', 'links', 'Go to https://a.test/x.', 'Go to https://b.test/x.', ['https://a.test/x'], ['https://b.test/x']],
    ['a reference', 'links', '[a]: /one', '[a]: /two', ['/one'], ['/two']],
  ])('reports %s', (_name, group, before, after, removed, added) => {
    expect(only(group, before, after)).toEqual({ removed, added });
  });

  it('compares digits of every script by value', () => {
    expect(only('numbers', 'خلال ٧ أيام و٥٠٪', 'خلال 7 أيام و50%')).toEqual({ removed: [], added: [] });
    expect(only('numbers', 'خلال ٧ أيام', 'خلال ١٤ يومًا')).toEqual({ removed: ['٧'], added: ['١٤'] });
  });

  it('reports nothing for text that only moved, new list numbering or line endings', () => {
    const a = 'Wait **7** days, see [x](/x) and `y`.';
    const b = '```\nrun 3\n```';
    expect(only('numbers', `${a}\n\n${b}`, `${b}\n\n${a}`)).toEqual({ removed: [], added: [] });
    expect(only('numbers', '1. One\n2. Two', '1. One\n2. New\n3. Two')).toEqual({ removed: [], added: [] });
    expect(only('code', b, b.replaceAll('\n', '\r\n'))).toEqual({ removed: [], added: [] });
  });

  it('counts repeats, lists each value once and says how many it left out', () => {
    expect(only('numbers', 'a 5, b 5', 'a 5')).toEqual({ removed: ['5'], added: [] });
    const { code } = sourceHighlights('', Array.from({ length: 15 }, (_, index) => `\`c${index}\` \`c${index}\``).join('\n\n'));
    expect(code.added).toHaveLength(12);
    expect(code.more).toBe(3);
  });

  it('shortens long values without splitting a character', () => {
    const [value] = sourceHighlights('', `\`${'a'.repeat(158)}😀tail\``).code.added;
    expect(value).toBe(`${'a'.repeat(158)}…`);
  });
});
