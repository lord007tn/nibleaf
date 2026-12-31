import { posix } from 'node:path';
import { markdownLineKinds } from '@nibleaf/shared/markdown-code';
import { scanAuthoredEmbeds } from '@nibleaf/shared/reader-embeds';
import MarkdownIt from 'markdown-it';
import { describe, expect, it, vi } from 'vitest';
import {
  convertGitBookMarkdown,
  expandGitBookIncludes,
  extractGitBookTitle,
  findGitBookSpaceLinks,
  hasUnreadableConditions,
  parseGitBookFrontmatter,
  plainGitBookText,
} from './gitbook-markdown';

const convert = (source: string, resolveFile: (reference: string) => string | undefined = () => undefined) =>
  convertGitBookMarkdown(source, { resolveFile });

describe('neighbouring untitled GitBook embeds (#599)', () => {
  const first = '{% embed url="https://youtu.be/abcdefghijk" %}';
  const second = '{% embed url="https://youtu.be/lmnopqrstuv" %}';
  const third = '{% embed url="https://youtu.be/zyxwvutsrqp" %}';
  const markdown = new MarkdownIt({ html: true });

  it.each([
    ['two adjacent embeds', `${first}${second}`, 2],
    ['three adjacent embeds', `${first}${second}${third}`, 3],
    ['prose between embeds', `${first} Between [guide](https://example.test/guide). ${second}`, 2],
  ] as const)('keeps %s stable across three conversions in prose, quotes and lists', (_name, body, count) => {
    for (const [opening, prefix] of [
      ['', ''],
      ['', '> '],
      ['- Item\n\n', '  '],
      ['> - Item\n>\n', '>   '],
    ] as const) {
      const source = `${opening}${prefix}${body}`;
      const once = convert(source);
      const twice = convert(once.content);
      const thrice = convert(twice.content);
      expect(twice).toEqual(once);
      expect(thrice).toEqual(once);
      expect(once.warnings).toEqual([]);
      expect(once.issues).toEqual([]);
      const embeds = scanAuthoredEmbeds(once.content);
      expect(embeds).toHaveLength(count);
      expect(embeds.map((embed) => embed.attributes.get('src'))).toEqual(
        ['abcdefghijk', 'lmnopqrstuv', 'zyxwvutsrqp'].slice(0, count).map((id) => `https://www.youtube-nocookie.com/embed/${id}`),
      );
      for (const embed of embeds) {
        expect(embed.attributes.get('title')).toBeTruthy();
        expect(embed.attributes.get('title')).not.toContain('{%');
        expect(embed.attributes.get('title')).not.toContain('<');
      }
      const tokens = markdown.parse(once.content, {});
      expect(tokens.filter((token) => token.type === 'html_block')).toHaveLength(count);
      if (prefix.includes('>')) expect(tokens.some((token) => token.type === 'blockquote_open')).toBe(true);
      if (opening) expect(tokens.some((token) => token.type === 'list_item_open')).toBe(true);
      if (body.includes('Between')) {
        expect(once.content).toContain('Between [guide](https://example.test/guide).');
        expect(tokens.flatMap((token) => token.children ?? []).filter((token) => token.type === 'link_open')).toHaveLength(1);
      }
    }
  });

  it('uses the default title without copying neighbouring Liquid or HTML into attributes', () => {
    expect(convert(`> ${first}${second}`).content).toBe(
      '> <iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk" title=">"></iframe>\n>\n> <iframe src="https://www.youtube-nocookie.com/embed/lmnopqrstuv" title="Video"></iframe>',
    );
    const content = convert(`Before <span>label</span> ${first}`).content;
    expect(content).toContain('Before <span>label</span>');
    expect(scanAuthoredEmbeds(content)[0]?.attributes.get('title')).toBe('Video');
  });

  it('retains explicit titles, captions, ordinary context and attribute escaping', () => {
    const source = `${first}{% embed url="https://youtu.be/lmnopqrstuv" title='Authored "tour" &amp; more' %}`;
    const once = convert(source);
    expect(scanAuthoredEmbeds(once.content).map((embed) => embed.attributes.get('title'))).toEqual(['Video', 'Authored "tour" & more']);
    expect(once.content).toContain('title="Authored &quot;tour&quot; &amp; more"');
    expect(convert(once.content)).toEqual(once);
    expect(convert(convert(once.content).content)).toEqual(once);
    expect(scanAuthoredEmbeds(convert(`Release "tour" &amp; more\n\n${first}`).content)[0]?.attributes.get('title')).toBe('Release "tour" & more');
    expect(scanAuthoredEmbeds(convert(`${first}\nA caption\n{% endembed %}`).content)[0]?.attributes.get('title')).toBe('A caption');
  });

  it.each([
    ['inline code', `\`${first}${second}\``],
    ['fenced code', `\`\`\`md\n${first}${second}\n\`\`\``],
    ['quoted fence', `> \`\`\`md\n> ${first}${second}\n> \`\`\``],
    ['list fence', `- Item\n\n  \`\`\`md\n  ${first}${second}\n  \`\`\``],
    ['indented code', `Example:\n\n    ${first}${second}`],
  ])('preserves %s bytes and does not report literal embeds', (_name, source) => {
    expect(convert(source)).toEqual({ content: source, warnings: [], changes: [], issues: [] });
  });
});

describe('containers around GitBook embeds (#597)', () => {
  const embed = '{% embed url="https://youtu.be/abcdefghijk" %}';
  const following = 'Then continue with [Guide](/guide) and ![Diagram](/diagram.png).';
  const markdown = new MarkdownIt({ html: true });
  const outline = (source: string) => {
    const tokens = markdown.parse(source, {});
    const stack: string[] = [];
    const media: string[][] = [];
    const next: string[][] = [];
    for (const token of tokens) {
      if (['list_item_open', 'blockquote_open'].includes(token.type)) stack.push(token.type);
      if (['list_item_close', 'blockquote_close'].includes(token.type)) stack.pop();
      if (token.content.includes('{% embed') || token.content.includes('<iframe')) media.push([...stack]);
      if (token.content.includes('Then continue')) next.push([...stack]);
    }
    const inline = tokens.flatMap((token) => token.children ?? []);
    return {
      media,
      next,
      links: inline.filter((token) => token.type === 'link_open').length,
      images: inline.filter((token) => token.type === 'image').length,
    };
  };

  it.each([
    ['bullet marker', `- ${embed}\n\n  ${following}`],
    ['ordered marker', `12. ${embed}\n\n    ${following}`],
    ['list in quote', `> - ${embed}\n>\n>   ${following}`],
    ['quote in list', `- > ${embed}\n  >\n  > ${following}`],
    ['lazy quote', `> Step\n> ${embed}\n${following}`],
    ['lazy nested quote', `> > Step\n> > ${embed}\n> ${following}`],
    ['heading outside quote', `> Step\n> ${embed}\n# ${following}`],
  ])('keeps media and following text in their source container after %s', (_shape, source) => {
    const before = outline(source);
    const content = convert(source).content;
    const after = outline(content);
    expect(before.media).toHaveLength(1);
    expect(before.next).toHaveLength(1);
    expect(after.media).toEqual(before.media);
    expect(after.next).toEqual(before.next);
    expect(after.links).toBeGreaterThanOrEqual(before.links);
    expect(after.images).toBeGreaterThanOrEqual(before.images);
    const lines = content.split('\n');
    expect(markdownLineKinds(lines)[lines.findIndex((line) => line.includes('Then continue'))]).toBe('prose');
  });

  it.each([
    ['quote marker with link', '', '> ', '', '[After](https://example.test/after)', 1, 1, 0],
    ['quote marker with leading plain prose', '', '> ', 'Before', '', 1, 0, 0],
    ['nested quote with image', '> > Step\n', '> > ', '', '![x](y)', 2, 0, 1],
    ['list marker with prose on both sides', '', '- ', 'Step', '[After](https://example.test/after) ![x](y)', 2, 1, 1],
    ['ordered continuation with link and image', '1. Step\n', '   ', '', '[After](/after) ![x](y)', 2, 1, 1],
    ['nested list with prose on both sides', '- Outer\n\n  - Step\n', '    ', '[Before](/before) ![b](b)', '[After](/after) ![a](a)', 4, 2, 2],
    ['quote in a list with leading links', '1. Outer\n\n   > Step\n', '   > ', '[Before](/before) ![b](b)', '', 3, 1, 1],
  ] as const)('separates same-line prose and embed in a %s', (_shape, opening, prefix, before, after, depth, links, images) => {
    const source = `${opening}${prefix}${before ? `${before} ` : ''}${embed}${after ? ` ${after}` : ''}`;
    const content = convert(source).content;
    const tokens = markdown.parse(content, {});
    const iframe = tokens.find((token) => token.type === 'html_block' && token.content.includes('<iframe'));
    expect(iframe?.level).toBe(depth);
    expect(iframe?.content.trim()).toMatch(/^<iframe [^\n]+<\/iframe>$/);
    for (const prose of [before, after].filter(Boolean)) {
      expect(tokens.find((token) => token.type === 'inline' && token.content.trimEnd().endsWith(prose))?.level).toBe(depth + 1);
    }
    const inline = tokens.flatMap((token) => token.children ?? []);
    expect(inline.filter((token) => token.type === 'link_open')).toHaveLength(links);
    expect(inline.filter((token) => token.type === 'image')).toHaveLength(images);
    expect(convert(content).content).toBe(content);
    if (!after) expect(convert(`${source}   \t`).content).toBe(content);
  });

  it.each([
    ['a link in a bare quote', '', '> ', '[After](/next)', 'inline', 1, 'link_open'],
    ['an image in a list', '- Step\n', '  ', '![x](y)', 'inline', 2, 'image'],
    ['a heading in a nested list', '- Outer\n\n  - Step\n', '    ', '## After', 'heading_open', 4, ''],
    ['a component in a quote in a list', '1. Outer\n\n   > Step\n', '   > ', '<Note>\nAfter\n</Note>', 'html_block', 3, ''],
    ['a link in a numbered list', '1. Step\n', '   ', '[After](/next)', 'inline', 2, 'link_open'],
    ['an image in a nested quote', '> > Step\n', '> > ', '![x](y)', 'inline', 2, 'image'],
  ] as const)('separates %s immediately after an embed', (_shape, opening, prefix, after, type, depth, inlineType) => {
    const following = after.replaceAll('\n', `\n${prefix}`);
    const source = `${opening}${prefix}${embed}\n${prefix}${following}`;
    const content = convert(source).content;
    const tokens = markdown.parse(content, {});
    const frame = tokens.find((token) => token.type === 'html_block' && token.content.includes('<iframe'));
    expect(frame?.level).toBe(depth);
    expect(frame?.content).not.toContain(after);
    const next = tokens.find((token) => token.type === type && (type === 'heading_open' || token.content.trim() === after));
    expect(next?.level).toBe(depth + (type === 'inline' ? 1 : 0));
    if (inlineType) expect(next?.children?.some((token) => token.type === inlineType)).toBe(true);
    if (opening) {
      const separated = `${opening}${prefix.trimEnd()}\n${prefix}${embed}\n${prefix.trimEnd()}\n${prefix}${following}`;
      const blankCount = (value: string) => value.split('\n').filter((line) => !line.trim() || line.trim() === prefix.trim()).length;
      expect(blankCount(convert(separated).content)).toBe(blankCount(content));
    }
    expect(convert(content).content).toBe(content);
  });

  it('leaves a following fence outside the quote with its exact text', () => {
    const code = '~~~md\n[Literal](/untouched)\n~~~';
    const content = convert(`> Step\n> ${embed}\n${code}`).content;
    expect(content.endsWith(code)).toBe(true);
    const fence = markdown.parse(content, {}).find((token) => token.type === 'fence');
    expect(fence?.level).toBe(0);
    expect(fence?.content).toBe('[Literal](/untouched)\n');
  });
});

describe('parseGitBookFrontmatter', () => {
  it.each([
    ['a condition', 'if: visitor.claims.beta == true'],
    ['a negated condition, which YAML reads as a tag', 'if: !visitor.claims.beta'],
    ['an empty condition', 'if:'],
    ['If', 'If: visitor.claims.beta'],
    ['IF in quotes', '"IF": visitor.claims.beta'],
    ['an explicit key', '? if\n: visitor.claims.beta'],
    ['a condition over several lines', 'if: >-\n  visitor.claims.beta\n  == true'],
    ['a condition after an empty line', '\nif: visitor.claims.beta'],
    ['a merged condition', 'base: &base\n  if: visitor.claims.beta\n<<: *base'],
  ])('reads %s as limited to some visitors', (_name, lines) => {
    expect(parseGitBookFrontmatter(`---\n${lines}\n---\nBody`)).toEqual({ meta: { limited: true }, body: 'Body' });
  });

  it('does not read the word "if" in a value as a condition', () => {
    const { meta } = parseGitBookFrontmatter('---\ndescription: "What to do if: a page is missing"\nnotes:\n  if: nested\n---\nBody');
    expect(meta).toEqual({ description: 'What to do if: a page is missing' });
  });

  it.each([
    ['never closed', 'title: Private\n\nif: visitor.claims.staff\nSECRET'],
    ['an explicit key beside an error', '? if\n: visitor.claims.staff\nbroken: [\n---\nSECRET'],
    ['never closed, with an image in the condition', "if: '![x](private-condition.png)'\n\nBody"],
    ['a syntax error without a condition', 'title: a: b: c\n---\nBody'],
    ['a key written twice', 'title: a\ntitle: b\n---\nBody'],
    ['a list', '- if: visitor.claims.beta\n---\nBody'],
    ['a list of pairs', '!!omap\n- if: visitor.claims.beta\n---\nBody'],
    ['only text', 'Just text\n---\nBody'],
    ['a syntax error after an empty line', '\n# Settings\nif: visitor.claims.beta\nbroken: [\n---\nBody'],
    ['old Mac line ends', 'title: a: b: c\rif: visitor.claims.beta\r---\rBody'],
  ])('limits a file whose front matter cannot be read, and leaves its text as it is: %s', (_name, text) => {
    expect(parseGitBookFrontmatter(`---\n${text}`)).toEqual({ meta: { limited: true, unreadable: true }, body: text });
  });

  it.each([
    '---\n\nText after a line.\n',
    '---\n\n# Title\n\nNote: this page is new.\n',
    '---\r\n\r\nText.\r\n\r\n---\r\n\r\nMore.\r\n',
    '---\n\n{% hint style="info" %}\nText\n{% endhint %}\n',
    '---\n',
    '----\n\nText\n',
    '***\n\nText\n',
  ])('reads a line across the page at the top as text: %j', (raw) => {
    expect(parseGitBookFrontmatter(raw)).toEqual({ meta: {}, body: raw });
  });

  it('reads empty front matter as no settings', () => {
    expect(parseGitBookFrontmatter('---\n---\nBody')).toEqual({ meta: {}, body: 'Body' });
    expect(parseGitBookFrontmatter('---\n# if: visitor.claims.beta\n---\nBody')).toEqual({ meta: {}, body: 'Body' });
  });

  it('reads front matter after a byte order mark and with spaces after the dashes', () => {
    expect(parseGitBookFrontmatter('\uFEFF---  \r\nif: visitor.claims.beta\r\n---\r\nBody')).toEqual({ meta: { limited: true }, body: 'Body' });
  });

  it('reads the settings that keep a page out of search, and does not repeat front matter in a warning', () => {
    const emitted = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    for (const key of ['noIndex', 'noRobotsIndex']) {
      expect(parseGitBookFrontmatter(`---\n${key}: true\n---\n`).meta).toEqual({ noindex: true });
      expect(parseGitBookFrontmatter(`---\n${key}: false\n---\n`).meta).toEqual({});
    }
    parseGitBookFrontmatter('---\nif: !visitor.claims.secret\n---\n');
    expect(emitted).not.toHaveBeenCalled();
    emitted.mockRestore();
  });

  it('reads folded descriptions, icons, visibility, and layout', () => {
    const { meta, body } = parseGitBookFrontmatter(
      [
        '---',
        'description: >-',
        '  A long description',
        '  over two lines.',
        'icon: rocket',
        'hidden: true',
        'layout:',
        '  width: wide',
        '  tableOfContents:',
        '    visible: false',
        '---',
        '',
        '# Title',
      ].join('\n'),
    );
    expect(meta).toEqual({ description: 'A long description over two lines.', icon: 'rocket', hidden: true, mode: 'wide', hideToc: true });
    expect(body).toBe('\n# Title');
  });
});

describe('extractGitBookTitle', () => {
  it('lifts the leading H1 and strips its anchor', () => {
    expect(extractGitBookTitle('\n# Quick start <a href="#q" id="q"></a>\n\nBody')).toEqual({ title: 'Quick start', body: 'Body' });
  });

  it('leaves bodies without a leading H1 alone', () => {
    expect(extractGitBookTitle('Intro\n\n# Later')).toEqual({ body: 'Intro\n\n# Later' });
  });
});

describe('convertGitBookMarkdown', () => {
  it('maps hint styles onto callouts, including nested hints', () => {
    const { content } = convert(
      [
        '{% hint style="success" %}',
        'Done.',
        '{% hint style="danger" %}',
        'Careful.',
        '{% endhint %}',
        '{% endhint %}',
        '{% hint style="info" %}',
        'FYI',
        '{% endhint %}',
      ].join('\n'),
    );
    expect(content).toBe(['<Check>', 'Done.', '<Danger>', 'Careful.', '</Danger>', '</Check>', '<Info>', 'FYI', '</Info>'].join('\n\n'));
  });

  it('converts tabs and moves code titles onto the fence', () => {
    const { content } = convert(
      [
        '{% tabs %}',
        '{% tab title="Node" %}',
        '{% code title="index.js" lineNumbers="true" %}',
        '```javascript',
        'run();',
        '```',
        '{% endcode %}',
        '{% endtab %}',
        '{% endtabs %}',
      ].join('\n'),
    );
    expect(content).toBe('<Tabs>\n\n<Tab title="Node">\n\n```javascript title="index.js"\nrun();\n```\n\n</Tab>\n\n</Tabs>');
  });

  it('lifts step headings into Step titles', () => {
    const { content } = convert(['{% stepper %}', '{% step %}', '### Install', 'Run it.', '{% endstep %}', '{% endstepper %}'].join('\n'));
    expect(content).toBe(['<Steps>', '<Step title="Install">', 'Run it.', '</Step>', '</Steps>'].join('\n\n'));
  });

  it('keeps percentage attributes on columns intact', () => {
    const { content, warnings } = convert('{% columns %}\n{% column width="50%" %}\nLeft\n{% endcolumn %}\n{% endcolumns %}');
    expect(content).toBe(['<Columns>', '<Column>', 'Left', '</Column>', '</Columns>'].join('\n\n'));
    expect(warnings).toEqual([]);
  });

  it('keeps page and file cards and maps other HTTPS embeds to frame link cards', () => {
    const { content, warnings } = convert(
      [
        '{% content-ref url="guides/setup.md" %}',
        '[setup.md](guides/setup.md)',
        '{% endcontent-ref %}',
        '{% embed url="https://www.youtube.com/watch?v=abc" %}',
        '{% embed url="https://codepen.io/x" %}',
        'Pen caption',
        '{% endembed %}',
        '{% file src=".gitbook/assets/guide (1).pdf" %}',
        'The PDF',
        '{% endfile %}',
      ].join('\n'),
      (reference) => (reference.includes('guide') ? 'https://raw.example/guide%20%281%29.pdf' : undefined),
    );
    expect(content).toContain('<Card title="setup.md" href="guides/setup.md"></Card>');
    expect(content).toContain('<iframe src="https://www.youtube.com/watch?v=abc" title=');
    expect(content).toContain('<iframe src="https://codepen.io/x" title="Pen caption"');
    expect(content).toContain('<Card title="guide (1).pdf" href="https://raw.example/guide%20%281%29.pdf" icon="file">\n\nThe PDF\n\n</Card>');
    expect(warnings).toEqual([]);
  });

  it('turns embeds of allowlisted video providers into their canonical player frame', () => {
    const { content, warnings } = convert(
      [
        '{% embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s&list=PL1" %}',
        '{% embed url="https://vimeo.com/76979871" %}',
        'Release walkthrough',
        '{% endembed %}',
        '{% embed url="https://www.loom.com/share/0123456789abcdef0123456789abcdef?sid=x" %}',
        '{% embed url="https://acme.wistia.com/medias/abc123def4" %}',
        '{% embed url="https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ" %}',
      ].join('\n'),
    );
    expect(content).toContain('<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=65" title="Video"></iframe>');
    expect(content).toContain(
      '<Frame caption="Release walkthrough">\n\n<iframe src="https://player.vimeo.com/video/76979871" title="Release walkthrough"></iframe>\n\n</Frame>',
    );
    expect(content).toContain('<iframe src="https://www.loom.com/embed/0123456789abcdef0123456789abcdef" title="Video"></iframe>');
    expect(content).toContain('<iframe src="https://fast.wistia.net/embed/iframe/abc123def4" title="Video"></iframe>');
    expect(content).toContain('<iframe src="https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ" title="Video"></iframe>');
    expect(content).not.toContain('endembed');
    expect(warnings).toEqual([]);
  });

  it('converts figures, pictures, frames, and inline images to Markdown images', () => {
    const { content } = convert(
      [
        '<div data-with-frame="true"><figure><img src="../.gitbook/assets/image (1).png" alt="Shot"><figcaption><p>Caption &amp; more</p></figcaption></figure></div>',
        '',
        '<figure><picture><source srcset="dark.png" media="(prefers-color-scheme: dark)"><img src="light.png" alt="Logo"></picture></figure>',
        '',
        'Inline <img src="icon.svg" alt="" width="20"> icon.',
      ].join('\n'),
    );
    expect(content).toContain('<Frame caption="Caption &amp; more">\n\n![Shot](<../.gitbook/assets/image (1).png>)\n\n</Frame>');
    expect(content).toContain('![Logo](light.png)');
    expect(content).not.toContain('dark.png');
    expect(content).toContain('Inline ![](icon.svg) icon.');
  });

  it('turns expandable details into accordions and strips heading anchors', () => {
    const { content } = convert(
      '## Setup <a href="#setup" id="setup"></a>\n\n<details>\n<summary>More <strong>info</strong></summary>\n\nHidden **text**\n\n</details>',
    );
    expect(content).toBe('## Setup\n\n<Accordion title="More info">\n\nHidden **text**\n\n</Accordion>');
  });

  it('converts card tables using their hidden target and cover columns', () => {
    const table = [
      '<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th><th data-hidden data-card-cover data-type="files"></th></tr></thead>',
      '<tbody><tr><td><strong>Quickstart</strong></td><td>Get going fast</td><td><a href="quickstart.md">quickstart.md</a></td><td><a href=".gitbook/assets/cover.png">cover.png</a></td></tr></tbody></table>',
    ].join('');
    const { content } = convert(table, () => 'https://raw.example/cover.png');
    expect(content).toBe(
      '<CardGroup cols="1">\n\n<Card title="Quickstart" href="quickstart.md">\n\n![Quickstart](https://raw.example/cover.png)\n\nGet going fast\n\n</Card>\n\n</CardGroup>',
    );
  });

  it('converts buttons and icons', () => {
    const { content } = convert('<a href="https://x.dev" class="button secondary" data-icon="rocket">Go</a> <i class="fa-rocket">:rocket:</i>');
    expect(content).toBe('<Button href="https://x.dev" variant="secondary">Go</Button> <Icon icon="rocket" />');
  });

  it('reads the icon from the class attribute alone', () => {
    const { content } = convert('<i class="fas fa-bolt fa-lg">x</i> <i class="note">y</i> <i data-class="fa-x">z</i>');
    expect(content).toBe('<Icon icon="bolt" /> <i class="note">y</i> <i data-class="fa-x">z</i>');
  });

  it('keeps later offsets after letters that grow when lowercased', () => {
    const { content } = convert('İİİİ <details><summary>Sum</summary>Body</details> after <a href="https://x.dev" class="button">Go</a>');
    expect(content).toContain('after <Button href="https://x.dev" variant="primary">Go</Button>');
    expect(content).toContain('Body');
    expect(content).not.toContain('</de');
  });

  it('labels updates by date', () => {
    const { content } = convert(
      '{% updates format="full" %}\n{% update date="2025-01-02" %}\n## New editor\nShipped.\n{% endupdate %}\n{% endupdates %}',
    );
    expect(content).toBe('<Update label="2025-01-02" description="New editor">\n\nShipped.\n\n</Update>');
  });

  it('never rewrites GitBook syntax inside code', () => {
    const source = '```markdown\n{% hint style="info" %}\n<figure><img src="x.png"></figure>\n{% endhint %}\n```\n\nUse `{% tabs %}` inline.';
    expect(convert(source).content).toBe(source);
  });

  it.each([
    'one{% elif b %}two{% elsif c %}three{% else %}four',
    'one{% if b %}two{% endif %}three',
    '\n- one\n- two\n\n| a |\n|---|\n| secret |\n',
    '\n~~~md\n{% endif %}\n~~~\nsecret',
  ])('leaves out the entire conditional block around %s', (body) => {
    expect(convert(`Before{% if visitor.claims.plan %}${body}{% endif %}After`).content).toBe('BeforeAfter');
  });

  it('leaves out everything after an unclosed condition', () => {
    expect(convert('Before{% if a %}one{% if b %}two{% endif %}three').content).toBe('Before');
  });

  it('keeps code spans to their paragraph', () => {
    expect(convert('Press the ` key.\n\n{% if a %}\nSECRET\n{% endif %}\n\nRun `npm i`.').content).toBe('Press the ` key.\n\nRun `npm i`.');
  });
  it.each(['{% if a }SECRET{% endif %}', '{% if a == "{%" %}SECRET{% endif %}', '{% if a SECRET'])(
    'omits an unreadable condition through the end of the file: %s',
    (input) => {
      expect(convert(`Public\n${input}`).content).toBe('Public');
    },
  );
  it.each(['- item\n  - nested\n\n', '- item\n\n', '{% hint %}\n\n', '{% tabs %}\n{% tab title="x" %}\n\n'])(
    'omits indented conditions in a container: %s',
    (before) => {
      expect(convert(`${before}    {% if a %}\n    SECRET\n    {% endif %}`).content).not.toContain('SECRET');
    },
  );
  it.each([
    '<pre><code>{% if a %}</code></pre>',
    '\\{% if a %}',
    'Example\n\n    {% if a %}\n    literal\n    {% endif %}',
    '- item\n\nAfter\n\n    {% if a %}',
  ])('preserves literal examples: %s', (source) => {
    const text = `${source}\n\nPublic`;
    expect(convert(text).content).toBe(text);
  });
  it('ignores empty page settings', () => {
    expect(parseGitBookFrontmatter("---\ntags: []\ncover: ''\nkeywords: []\n---\nBody").meta).toEqual({});
  });

  it('keeps fenced examples in a hint and leaves out surrounding conditional prose', () => {
    const source = '{% hint %}\n\n~~~md\n{% if x %}example{% endif %}\n~~~\n\n    {% if x %}SECRET{% endif %}\n{% endhint %}';
    const { content } = convert(source);
    expect(content).toContain('{% if x %}example{% endif %}');
    expect(content).not.toContain('SECRET');
  });

  it('keeps conditions in code examples as written', () => {
    const source = '~~~md\n{% if a %}one{% else %}two{% endif %}\n~~~';
    expect(convert(source).content).toBe(source);
  });

  it('still unwraps unknown blocks and reports them', () => {
    const { content, warnings } = convert('{% mystery a="b" %}\nKept\n{% endmystery %}');
    expect(content).toBe('Kept');
    expect(warnings).toEqual(['Unsupported GitBook block "{% mystery %}" was removed; its content was kept.']);
  });

  it('reports missing files and OpenAPI blocks', () => {
    const { content, warnings } = convert(
      '{% file src="/files/abc" %}\n\n{% openapi src="https://x.dev/spec.yaml" path="/pets" method="get" %}\n[spec](https://x.dev/spec.yaml)\n{% endopenapi %}',
    );
    expect(content).toContain('<Card title="abc" href="/files/abc" icon="file">');
    expect(content).toContain('<Card title="GET /pets" href="https://x.dev/spec.yaml" icon="code">');
    expect(warnings).toHaveLength(2);
  });
});

describe('findGitBookSpaceLinks', () => {
  it('lists distinct links into GitBook spaces outside code', () => {
    const content = [
      '<Card title="Guides" href="https://app.gitbook.com/s/4gzcGtLrr90pVjAWVdTc/modding-guides"></Card>',
      'See [this](https://app.gitbook.com/o/org1/s/fwsaoju1TBAUvMpI6NIw/) and [again](https://app.gitbook.com/s/4gzcGtLrr90pVjAWVdTc/modding-guides).',
      '`https://app.gitbook.com/s/inCode/x`',
      '[site](https://docs.gitbook.com/s/not-a-space)',
    ].join('\n\n');
    expect(findGitBookSpaceLinks(content)).toEqual([
      'https://app.gitbook.com/s/4gzcGtLrr90pVjAWVdTc/modding-guides',
      'https://app.gitbook.com/o/org1/s/fwsaoju1TBAUvMpI6NIw/',
    ]);
  });
});

describe('expandGitBookIncludes', () => {
  const files = new Map([
    ['.gitbook/includes/note.md', '---\ntitle: Note\n---\n\nShared {% include "deeper.md" %}'],
    ['.gitbook/includes/deeper.md', 'deep text'],
    ['.gitbook/includes/loop.md', '{% include "loop.md" %}'],
  ]);
  const resolve = (reference: string, sourceFile: string) => {
    const base = sourceFile.includes('/') ? sourceFile.slice(0, sourceFile.lastIndexOf('/') + 1) : '';
    const path = reference.startsWith('.gitbook/') ? reference : `${base}${reference}`;
    return files.has(path) ? path : undefined;
  };
  const load = async (path: string) => files.get(path) ?? null;

  it('inlines nested reusable content without its frontmatter', async () => {
    const warnings: string[] = [];
    expect(await expandGitBookIncludes('A\n\n{% include ".gitbook/includes/note.md" %}', 'page.md', resolve, load, warnings)).toBe(
      'A\n\nShared deep text',
    );
    expect(warnings).toEqual([]);
  });

  it('cuts include cycles and reports missing includes', async () => {
    const warnings: string[] = [];
    await expect(
      expandGitBookIncludes('{% include ".gitbook/includes/loop.md" %}{% include "missing.md" %}', 'page.md', resolve, load, warnings),
    ).rejects.toThrow(/source content is missing/);
    expect(warnings).toHaveLength(1);
  });

  it('rebases relative links and images in included content onto the including page', async () => {
    const media = new Map([
      [
        '.gitbook/includes/media.md',
        '![a](../assets/a.png "t") [s](<../../guides/setup page.md#x>) <img src="../assets/b.png"> [ext](https://x.dev) [top](#a)\n\n```\n![c](../keep.png)\n```',
      ],
    ]);
    const resolveRelative = (reference: string, sourceFile: string) => {
      const path = posix.normalize(posix.join(posix.dirname(sourceFile), reference));
      return media.has(path) ? path : undefined;
    };
    const warnings: string[] = [];
    expect(
      await expandGitBookIncludes(
        '{% include "../.gitbook/includes/media.md" %}',
        'guides/p.md',
        resolveRelative,
        async (path) => media.get(path) ?? null,
        warnings,
      ),
    ).toBe(
      '![a](../.gitbook/assets/a.png "t") [s](<setup page.md#x>) <img src="../.gitbook/assets/b.png"> [ext](https://x.dev) [top](#a)\n\n```\n![c](../keep.png)\n```',
    );
    expect(warnings).toEqual([]);
  });
});

it.each(['details', 'figure', 'picture', 'table data-view="cards"', 'div', 'a class="button"'])(
  'converts a MiB of unclosed %s openings (its cost: gitbook-markdown.growth.test.ts)',
  (tag) => {
    const unit = `<${tag}>`;
    const input = (bytes: number) => unit.repeat(Math.ceil(bytes / unit.length));
    const convert = (markdown: string) => convertGitBookMarkdown(markdown, { resolveFile: () => undefined });
    convert(input(1024 * 1024));
  },
);
it.each(['a < b and c', 'x <= y', 'List<T> API'])('preserves literal title text %s', (label) => {
  expect(plainGitBookText(label)).toBe(label);
});
it('handles out-of-range entity values', () => {
  expect(() => plainGitBookText('&#x110000; &#999999999999999999999999;')).not.toThrow();
});

it('continues converting buttons after an unmatched anchor opener', () => {
  const content = convert('<a href="/stray">Unclosed\n<a href="/valid" class="button">Valid</a>').content;
  expect(content).toContain('<Button href="/valid" variant="primary">Valid</Button>');
  expect(content).toContain('<a href="/stray">Unclosed');
});
it.each(['Map<K, V>', 'a<b and c>d'])('preserves ambiguous prose %s', (title) => {
  expect(plainGitBookText(title)).toBe(title);
});
it('bounds the echoed include reference', async () => {
  await expect(
    expandGitBookIncludes(
      `{% include "${'x'.repeat(1000)}" %}`,
      'page.md',
      () => undefined,
      async () => null,
      [],
    ),
  ).rejects.toMatchObject({ details: { path: 'x'.repeat(200) } });
});
it('keeps indentation after extracting the page heading', () => {
  expect(extractGitBookTitle('# Title\n\n    literal')).toEqual({ title: 'Title', body: '    literal' });
});

it('keeps HTML attribute lookup case insensitive', () => {
  expect(convert('<IMG SRC="image.png" ALT="Shot">').content).toBe('![Shot](image.png)');
  expect(convert('<A HREF="/safe" CLASS="button">Go</A>').content).toBe('<Button href="/safe" variant="primary">Go</Button>');
});

describe('GitBook video URLs', () => {
  it('imports an HTTPS video without a file extension', () => {
    const converted = convertGitBookMarkdown('{% video src="https://media.example.test/recordings/123" title="Training" %}', {
      resolveFile: () => undefined,
    });
    expect(converted.content).toBe('<video controls src="https://media.example.test/recordings/123" title="Training"></video>');
    expect(converted.issues).toEqual([]);
  });

  it.each(['http://media.example.test/recordings/123', '//media.example.test/recordings/123', 'https://youtu.be\\abcdefghijk'])(
    'rejects unsafe extensionless video: %s',
    (src) => {
      const converted = convertGitBookMarkdown(`{% video src="${src}" %}`, { resolveFile: () => undefined });
      expect(converted.content).not.toMatch(/<(?:video|iframe)\b/);
      expect(converted.issues).toHaveLength(1);
    },
  );
});

describe('GitBook source boundaries', () => {
  it.each([
    '- Press the ` key\n- BODY\n- Run `npm i`',
    '| A |\n| --- |\n| ` |\n| BODY |\n| `npm i` |',
    '> `\n>\n> BODY\n>\n> `npm i`',
    '# Press `\nBODY\nRun `npm i`',
    '<a title="`">one</a>\nBODY\n<a title="`">two</a>',
    '{% hint %}\nPress `\n{% endhint %}\nBODY\nRun `npm i`',
    '{% tabs %}\n{% tab title="one" %}\nPress `\n{% endtab %}\n{% tab title="two" %}\nBODY\nRun `npm i`\n{% endtab %}\n{% endtabs %}',
    '<div>\nPress `\nBODY\nRun `npm i`\n</div>',
    '[one](a "`")\nBODY\n[two](b "`")',
    'Press `\r\rBODY\r\rRun `npm i`',
  ])('keeps code spans within Markdown blocks: %s', (source) => {
    for (const body of ['{% if visitor.claims.pro %}SECRET{% endif %}', '<code class="expression">visitor.pro ? "SECRET" : ""</code>']) {
      const conditions = vi.fn();
      expect(convertGitBookMarkdown(source.replace('BODY', body), { conditions, resolveFile: () => undefined }).content).not.toContain('SECRET');
      expect(conditions).toHaveBeenCalledWith(1, undefined);
    }
  });
  it.each(['{% step %}', '{% column %}', '{% update %}', '<details>', '{% tabs %}\n\n    {% tab title="a" %}', '{% hint\n style="info" %}'])(
    'omits indented conditions inside %s',
    (start) => {
      expect(convert(`${start}\n\n    {% if a %}SECRET{% endif %}\n\n`).content).not.toContain('SECRET');
    },
  );
  it.each([
    ['<pre><code>', '</code></pre>'],
    ['{% raw %}', '{% endraw %}'],
  ])('limits literal examples to matching %s pairs', (open, close) => {
    const result = convert(`${open}x\n{% if a %}SECRET{% endif %}\n${open}y${close}`);
    expect(result.content).not.toContain('SECRET');
    expect(result.content).toContain('y');
  });
  it.each(['<code class=expression>', '<code title="a>b" class="expression">', '<code class="expression">'])('reads visitor data in %s', (open) => {
    for (const ref of [
      'visitor["claims"]',
      'visitor?.claims',
      'visitor .claims',
      'visitor&#46;claims',
      '<code>visitor</code>.claims',
      '<code>x</code> + visitor.claims',
    ]) {
      expect(convert(`${open + ref} ? "SECRET" : ""</code>`).content).toBe('');
    }
  });
  it.each(['hint', 'tab'])('preserves indented code samples in %s', (kind) => {
    expect(convert(`{% ${kind} %}\n\n    <img src="q.png">\n\n{% end${kind} %}`).content).toContain('<img src="q.png">');
  });
  it('keeps ambiguous conditions hidden when a page exceeds the reader parse budget', () => {
    const long = 'x'.repeat(400_001);
    expect(hasUnreadableConditions(long)).toBe(false);
    expect(hasUnreadableConditions(`${long}\n\n\`{% if x %}\``)).toBe(true);
  });
  it('keeps the literal content of whitespace-controlled raw blocks', () => {
    const result = convert('{%- raw -%}{% if x %}literal{% endif %}{%- endraw -%}');
    expect(result.content).toBe('{% if x %}literal{% endif %}');
    expect(result.changes).toContainEqual({ kind: 'unsupported', name: 'raw' });
  });
  it('keeps ordinary variables when the opening tag mentions visitors', () => {
    const result = convert('<code class="expression" title="Visitor count">space.vars.total</code>');
    expect(result.content).toContain('space.vars.total');
    expect(result.changes).toContainEqual({ kind: 'variables' });
  });
  it('removes visitor expressions written with character references', () => {
    expect(convert('<code class="expression">vis&#105;tor.claims ? "text" : ""</code>').content).toBe('');
  });
  it('removes raw wrappers and reports unsupported formatting', () => {
    const result = convert('{% raw %}{% if a %}example{% endraw %}');
    expect(result.content).toBe('{% if a %}example');
    expect(result.changes).toContainEqual({ kind: 'unsupported', name: 'raw' });
  });
});
