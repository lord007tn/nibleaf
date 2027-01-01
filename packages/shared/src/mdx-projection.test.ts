import { describe, expect, it } from 'vitest';
import { buildMdxTree, tokenizeMdx } from './mdx-tokens';
import { normalizePublicMarkdownContent as md, portablePublicMdxMarkdown as portable } from './public-markdown-content';
import { readerNodes, readerTree } from './testing/reader-tree';

const PRIVATE_USE = /[-]/;
const collapse = (value: string) => value.replace(/\n{3,}/g, '\n\n');

describe('the shared MDX tokenizer (#341)', () => {
  const kinds = (source: string) => tokenizeMdx(source, new Set(['note', 'card'])).map((token) => token.kind);

  it('reads fences of any length and marker, inside containers too, as opaque code', () => {
    expect(kinds('a\n~~~~\n<Note>\n~~~~\nb')).toEqual(['text', 'code', 'text']);
    expect(kinds('> ```js\n> <Note>\n> ```')).toEqual(['code']);
    // A shorter closing run does not close a longer fence.
    expect(tokenizeMdx('````\n```\n<Note>\n````\nafter', new Set(['note']))[0]).toMatchObject({ kind: 'code', value: '````\n```\n<Note>\n````' });
  });

  it('keeps inline code within its paragraph', () => {
    expect(kinds('`<Note>` text')).toEqual(['code', 'text']);
    expect(kinds('a `b\n\nc` d')).toEqual(['text']);
  });

  it('reads quote-aware attributes, and a lone quote as text', () => {
    expect(tokenizeMdx('<Card title="a > b">x</Card>', new Set(['card']))[0]).toMatchObject({ kind: 'open', attributes: ' title="a > b"' });
    expect(tokenizeMdx("<Card title=don't>x</Card>", new Set(['card']))[0]).toMatchObject({ kind: 'open', attributes: " title=don't" });
  });

  it('falls back to text for unmatched tags', () => {
    expect(buildMdxTree(tokenizeMdx('</Note> <Note>open', new Set(['note'])))).toEqual([
      { kind: 'text', value: '</Note>' },
      { kind: 'text', value: ' ' },
      { kind: 'text', value: '<Note>' },
      { kind: 'text', value: 'open' },
    ]);
  });
});

describe('restored projection behaviours (#341 checklist, #320 oracle)', () => {
  it('projects components around code blocks and keeps the code literal', () => {
    expect(md('<CodeGroup>\n\n```js title="a.js"\nconst a = 1 < 2;\n```\n\n</CodeGroup>')).toBe('```js title="a.js"\nconst a = 1 < 2;\n```');
    expect(collapse(md('<Card title="T" href="/x">\n\n```sh\nnpm i <pkg>\n```\n\n</Card>\n\nAfter.'))).toBe(
      '### [T](/x)\n\n```sh\nnpm i <pkg>\n```\n\nAfter.',
    );
    expect(md('<Tabs>\n<Tab title="npm">\n\n```bash\nnpm i\n```\n\n</Tab>\n</Tabs>')).toBe('### npm\n\n```bash\nnpm i\n```');
  });

  it('keeps blockquotes, including the ones callouts become, as Markdown', () => {
    expect(md('<Note>\n\nhello\n\n</Note>\n\n> quoted & kept\n> > nested')).toBe('> hello\n\n> quoted &amp; kept\n> > nested');
    // Only a marker at the start of a line: elsewhere `>` is escaped.
    expect(md('a > b')).toBe('a &gt; b');
  });

  it('quotes every line of a code block inside a callout, once per level', () => {
    const quotedCode = '> ```html\n> <div>hi</div>\n> line2\n> ```';
    const source = '<Note>\nRun this:\n\n```html\n<div>hi</div>\nline2\n```\n\nafter\n</Note>\n\nnext para';
    expect(portable(source)).toContain(quotedCode);
    const output = md(source);
    expect(output).toContain(quotedCode);
    expect(output).toContain('> after');
    expect(output.endsWith('next para')).toBe(true);
    expect(output.match(/```/g)).toHaveLength(2);
    expect(portable('<Note>\n<Warning>\n\n```js\nconst a = 1;\n```\n\n</Warning>\n</Note>')).toContain('> > ```js\n> > const a = 1;\n> > ```');
  });

  it('indents every line inside a Folder or a RelatedCard', () => {
    expect(portable('<Folder name="src">\n\n```txt\na\nb\n```\n\n</Folder>').trimEnd()).toBe('- **src/**\n  ```txt\n  a\n  b\n  ```');
    expect(portable('<RelatedCard title="R">\n\nOne\nTwo\n\n</RelatedCard>')).toBe('- R\n  One\n  Two');
  });

  it('projects a tooltip as its text and tip', () => {
    expect(portable('<Tooltip tip="Application programming interface">API</Tooltip>')).toBe('API (Application programming interface)');
    expect(md('An <Tooltip tip="a {b} &amp; c">API</Tooltip>.')).toBe('An API (a {b} &amp; c).');
  });

  it('reads an attribute value containing ">" whole, and a lone quote as text', () => {
    expect(portable('<Tooltip tip="a > b">API</Tooltip>')).toBe('API (a &gt; b)');
    expect(portable("<Card title=don't>\n\nBody\n\n</Card>\n\nIt's after <Badge>B</Badge>.")).toBe("Body\n\nIt's after **B**.");
  });

  it('projects atoms written as an empty pair like self-closing ones', () => {
    expect(portable('<File name="a.ts"></File>')).toBe(portable('<File name="a.ts" />'));
    expect(portable('<File name="a.ts"></File>')).toBe('- `a.ts`');
    expect(portable('A<Icon icon="star"></Icon>B')).toBe('AB');
    expect(portable('<RelatedCard title="R" href="/r"></RelatedCard>')).toBe('- [R](/r)');
  });

  it('names fields by path, query, header or body, with required, default and deprecated', () => {
    expect(portable('<ParamField query="limit" type="number" default="20" required deprecated>\n\nPage size.\n\n</ParamField>')).toBe(
      '#### limit · number · required · default: 20 · deprecated\n\nPage size.',
    );
    expect(portable('<ParamField path="id" type="string" required={false}>\n\nThe id.\n\n</ParamField>')).toBe('#### id · string\n\nThe id.');
    expect(portable('<ResponseField name="ok" type="boolean">\n\nDone.\n\n</ResponseField>')).toBe('#### ok · boolean\n\nDone.');
  });

  it('keeps matched, correctly nested sub, sup and underline pairs', () => {
    expect(md('10<sup>-3</sup>, H<sub>2</sub>O and <u>under</u>')).toBe('10<sup>-3</sup>, H<sub>2</sub>O and <u>under</u>');
    expect(md('Crossed <u>a <sub>b</u> c</sub>, stray </sup>')).toBe('Crossed &lt;u&gt;a <sub>b&lt;/u&gt; c</sub>, stray &lt;/sup&gt;');
    expect(md('`<sub>code</sub>`')).toBe('`<sub>code</sub>`');
  });

  it('projects attribute text as plain text, never as Markdown or HTML', () => {
    expect(md('<Card title="a_b *c* [d] \\ e <i>">\n\nx\n\n</Card>')).toBe('### a\\_b \\*c\\* \\[d\\] \\\\ e &lt;i&gt;\n\nx');
  });

  it('keeps a "}" that closes nothing', () => {
    expect(md('Literal \\{y} and a} b, while {hidden} goes.')).toBe('Literal \\{y} and a} b, while  goes.');
  });

  it('keeps code in projected attribute text instead of leaking a placeholder', () => {
    const output = md('<Card title="Use `x`" href="/a">\n\nBody\n\n</Card> and <Tooltip tip="Run `npm i`">T</Tooltip>.');
    expect(output).toContain('Use `x`');
    expect(output).toContain('T (Run `npm i`)');
    expect(output).not.toMatch(PRIVATE_USE);
  });
});

describe('projected callouts, folders and code', () => {
  const fence = '```js\nconst tag = "<script>kept as code</script>";\n```';

  it('keeps inline code inside projected attribute text', () => {
    expect(md('<Card title="Use `<Note>` here">\n\nBody\n\n</Card>')).toBe('### Use `<Note>` here\n\nBody');
  });

  it('projects a Folder inside a callout, and nested callouts', () => {
    expect(portable('<Note>\n<Folder name="src">\n<File name="a.ts" />\n</Folder>\n</Note>')).toBe('> - **src/**\n>   - `a.ts`');
    expect(portable('<Note>\nouter\n\n<Tip>\ninner\n</Tip>\n</Note>')).toBe('> outer\n>\n> > inner');
  });

  it('keeps a callout around a fenced block one code block in .md, and prose after it prose', () => {
    const output = md('<Note>\nRun:\n\n```sh\nnpm i\n```\n\n</Note>\n\nThen continue.');
    expect(output).toBe('> Run:\n>\n> ```sh\n> npm i\n> ```\n\nThen continue.');
  });

  it('never leaks a private placeholder', () => {
    const source = `<Card title="\`a\`">\n\n\`b\` ${fence}\n\n</Card>\n\n<Tooltip tip="\`c\`">d</Tooltip> \`\`e \` f\`\``;
    for (const output of [md(source), portable(source)]) expect(output).not.toMatch(PRIVATE_USE);
  });

  it('lets an unclosed <style> hide at most its own stretch of prose, never later code', () => {
    const output = md('<style>unclosed\n\n```txt\nkept code\n```\n\nKept prose.');
    expect(output).toContain('kept code');
    expect(output).toContain('Kept prose.');
    expect(output).not.toContain('unclosed');
  });
});

describe('projection robustness (#341)', () => {
  it('reads tags nested deeper than the cap as text instead of running out of stack', () => {
    const output = portable(`${'<Note>'.repeat(5000)}x${'</Note>'.repeat(5000)}`);
    expect(output.startsWith('> '.repeat(32))).toBe(true);
    expect(output).not.toMatch(/^(?:> ){33}/);
  });

  // Their cost is bounded in mdx-projection.growth.test.ts (pnpm test:growth).
  it.each([
    ['unmatched backticks', (n: number) => 'a ` b '.repeat(n), 8000],
    ['unclosed tags', (n: number) => '<Note title="x" '.repeat(n), 400],
    ['unclosed quotes', (n: number) => '<Card title="'.repeat(n), 1200],
    ['unbalanced braces', (n: number) => 'x { y '.repeat(n), 6000],
    ['deep quote markers', (n: number) => `${'> '.repeat(n)}x`, 200_000],
    ['deep nesting', (n: number) => `${'<Note>'.repeat(n)}x${'</Note>'.repeat(n)}`, 1500],
  ] as const)('projects %s', (label, build, n) => {
    const source = build(4 * n);
    for (const output of [md(source), portable(source)]) {
      expect(typeof output).toBe('string');
      if (label === 'deep nesting' || label === 'deep quote markers') expect(output).toContain('x');
    }
  });
});

it.each([md, portable])('projects paragraphs and samples relative to their tab', (project) => {
  const source = '<Tabs>\n  <Tab title="A">\n    First\n\n    Second\n\n    ~~~js\n    if (ok)\n      go()\n    ~~~\n  </Tab>\n</Tabs>';
  const projected = project(source);
  expect(projected).toContain('First\n\nSecond');
  expect(projected).toContain('~~~js\nif (ok)\n  go()\n~~~');
});

const nestedLists = [
  ['one item', '- a\n\n  ~~~\n  x\n  ~~~\n\n  after', 1, 1],
  ['nested item', '- a\n  - b\n\n    ~~~\n    x\n    ~~~\n\n    after', 2, 1],
  ['three steps', ['a', 'b', 'c'].map((label) => `1. ${label}\n\n   ~~~\n   x\n   ~~~\n\n   after`).join('\n\n'), 1, 3],
] as const;
it.each(nestedLists)('keeps fenced examples and following prose inside %s', (_name, body, depth, count) => {
  const source =
    '<Note>\n' +
    body
      .split('\n')
      .map((line) => (line ? `  ${line}` : ''))
      .join('\n') +
    '\n</Note>';
  for (const page of [source, portable(source), md(source)]) {
    const lists = [...readerNodes(readerTree(page))].filter((node) => node.type === 'list');
    expect(lists, page).toHaveLength(depth);
    const list = lists.at(-1);
    expect(list?.children, page).toHaveLength(count);
    if (count === 3) expect(list?.start).toBe(1);
    for (const item of list?.children ?? []) {
      expect(
        item.children.map((n) => n.type),
        page,
      ).toEqual(['paragraph', 'code', 'paragraph']);
      expect(item.children[1]).toMatchObject({ value: 'x' });
      expect(item.children[2]).toMatchObject({ children: [{ value: 'after' }] });
    }
  }
});

it('keeps a fence inside a footnote definition', () => {
  const source = '<Tab>\n  Text[^a]\n\n  [^a]: Note\n\n      ~~~\n      x\n      ~~~\n</Tab>';
  for (const page of [source, portable(source), md(source)]) {
    const def = [...readerNodes(readerTree(page))].find((node) => node.type === 'footnoteDefinition');
    expect(def?.children, page).toMatchObject([{ type: 'paragraph' }, { type: 'code', value: 'x' }]);
  }
});

it.each(['Note', 'Card', 'Step'])('keeps a list inside %s around a nested callout', (tag) => {
  for (const margin of ['', '  ', '    ']) {
    for (const marker of ['- ', '1. ']) {
      const item = margin + ' '.repeat(marker.length);
      const source = [
        `<${tag}>`,
        `${margin + marker}first`,
        '',
        `${item}<Tip>`,
        `${item}  Body`,
        `${item}</Tip>`,
        '',
        `${margin + marker}next`,
        `</${tag}>`,
      ].join('\n');
      for (const page of [source, portable(source), md(source)]) {
        const list = [...readerNodes(readerTree(page))].find((node) => node.type === 'list');
        expect(list?.children, page).toHaveLength(2);
        expect(list?.children[0] && [...readerNodes(list.children[0])].some((node) => node.type === 'text' && node.value === 'Body'), page).toBe(
          true,
        );
      }
    }
  }
});
it('keeps a nested quotation when removing a tab margin', () => {
  const source = '<Tab>\n    > <Card>\n    >   x\n    > </Card>\n\n    y\n</Tab>';
  const nodes = [...readerNodes(readerTree(source))];
  expect(nodes.filter((node) => node.type === 'code')).toEqual([]);
  expect(nodes.some((node) => node.type === 'blockquote')).toBe(true);
});
