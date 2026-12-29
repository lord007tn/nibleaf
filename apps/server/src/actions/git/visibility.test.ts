import { expect, it } from 'vitest';
import { gitVisibility } from './visibility';

const file = (fields: string) => ['---', fields, '---', 'Body'].join('\r\n');

it.each([
  'hidden: true # internal',
  'draft: TRUE',
  'published: false',
  'unlisted: true',
  'if: false',
  'if: |\n  team == "example"',
  'Hidden: yes',
  'Draft: on',
  'Unlisted: 1',
  'Published: NO',
  'If: test',
  'hidden: true\nhidden: false',
  'hidden: "true"',
])('hides restricted pages for %s without returning the source value', (fields) => expect(gitVisibility(file(fields))).toEqual({ hidden: true }));

it.each(['noindex: true', 'noIndex: true', 'noRobotsIndex: true', 'robots: [nofollow, noindex]', 'metadata:\n  robots: noindex'])(
  'keeps %s out of search without hiding the page',
  (fields) => expect(gitVisibility(file(fields))).toEqual({ noindex: true }),
);

it.each(['---\nkey: [\n---\nBody', '---\ntitle: secret', '---\n- item\n---\nBody'])('hides unreadable front matter', (raw) => {
  expect(gitVisibility(raw)).toEqual({ hidden: true, unreadable: true });
});

it('keeps a leading Markdown rule visible', () => expect(gitVisibility('---\n\nA paragraph.')).toEqual({}));

it('does not treat body text, a nested example or a negative flag as a restriction', () => {
  expect(gitVisibility(`${file('hidden: false\npublished: true\ndraft: false\nrobots: index\nexample: |\n  if: limited')}\nhidden: true`)).toEqual(
    {},
  );
});

it.each(['---\n---\nBody', file('# comment')])('ignores empty settings in %s', (raw) => expect(gitVisibility(raw)).toEqual({}));

it.each(['restriction: &r true\nhidden: *r', 'name: &key hidden\n*key : true'])('resolves aliases in %s', (fields) =>
  expect(gitVisibility(file(fields))).toEqual({ hidden: true }),
);

it.each([
  'settings: &r {noindex: true}\nmetadata:\n  robots: *r',
  'settings: &m {robots: noindex}\nmetadata: *m',
  'value: &v false\nrobots: {Index: *v}',
  'robots: {NoIndex: true}',
  'metadata: {Robots: {Index: false}}',
  'metadata:\n  robots:\n    noindex: true\n    noindex: false',
  'robots: [{index: false, index: true}]',
])('keeps nested restrictions in %s', (fields) => expect(gitVisibility(file(fields))).toEqual({ noindex: true }));

it.each([
  'hidden: *missing',
  'metadata: {robots: *missing}',
  'defaults: &defaults {hidden: true}\n<<: *defaults',
  '\n# Settings\n\nhidden: true\ntitle: Guide: Setup',
  '\n# Settings\n\nMore text\n\ndraft: true\ntitle: Guide: Setup',
  '\n# Settings\n\n"Hidden": true\ntitle: Guide: Setup',
])('hides ambiguous settings in %s', (fields) => expect(gitVisibility(file(fields))).toEqual({ hidden: true, unreadable: true }));

it('keeps a note between Markdown rules visible', () => expect(gitVisibility(file('\nA paragraph.\n\nNote: more text'))).toEqual({}));
