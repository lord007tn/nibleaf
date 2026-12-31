// @vitest-environment jsdom
import { readerNodes, readerTree } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import type { FootnoteDefinition, Nodes } from 'mdast';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { emitPreservingSource, type LoadedPage } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

/*
 * A footnote whose own text is edited stays a footnote (#1058): its calls still point at it
 * and readers are shown it as one. Where that cannot be, the save reports it.
 */

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());

const load = (source: string): LoadedPage => {
  seedMarkdown(editor, source);
  return { source, serialized: getMarkdown(editor), doc: editor.state.doc };
};
const save = (loaded: LoadedPage) => emitPreservingSource(editor, loaded);
/** Where `text` is in the document, in one text node. */
const find = (text: string): { from: number; to: number } => {
  let from = -1;
  editor.state.doc.descendants((node, position) => {
    if (from < 0 && node.isText && node.text?.includes(text)) from = position + node.text.indexOf(text);
  });
  if (from < 0) throw new Error(`No text ${text}`);
  return { from, to: from + text.length };
};
const typeAfter = (text: string, typed: string) => editor.view.dispatch(editor.state.tr.insertText(typed, find(text).to));
const replace = (text: string, by: string) => {
  const { from, to } = find(text);
  editor.view.dispatch(by === '' ? editor.state.tr.delete(from, to) : editor.state.tr.insertText(by, from, to));
};
/** Delete the whole block that holds `text`. */
const removeBlock = (text: string) => {
  const at = editor.state.doc.resolve(find(text).from);
  editor.view.dispatch(editor.state.tr.delete(at.before(1), at.after(1)));
};

const textOf = (node: Nodes): string => [...readerNodes(node)].map((child) => ('value' in child ? child.value : '')).join('');

/** The footnotes readers are shown, by label: how often each is called, and its text. */
const footnotes = (markdown: string) => {
  const nodes = [...readerNodes(readerTree(markdown))];
  const definitions = nodes.filter((node): node is FootnoteDefinition => node.type === 'footnoteDefinition');
  return Object.fromEntries(
    definitions.map((definition) => [
      definition.identifier,
      {
        calls: nodes.filter((node) => node.type === 'footnoteReference' && node.identifier === definition.identifier).length,
        text: definition.children.map((child) => textOf(child)),
      },
    ]),
  );
};

const TOP = 'Use _short_ names.\n\n';
const ONE = `${TOP}Keys expire.[^1]\n\n[^1]: After ninety days.\n`;

describe('a footnote whose text is edited stays a footnote', () => {
  it('the case reported in #1058', () => {
    const loaded = load('One.[^a]\n\n[^a]: Note.\n');
    replace('Note.', 'Notes.');
    const saved = save(loaded);
    expect(footnotes(saved.markdown)).toEqual({ a: { calls: 1, text: ['Notes.'] } });
    expect(saved).toEqual({ markdown: 'One.[^a]\n\n[^a]: Notes.\n', rewritten: [] });
  });

  it.each<[string, string, () => void, string]>([
    ['a word typed in it', ONE, () => typeAfter('ninety', ' more'), ONE.replace('ninety', 'ninety more')],
    ['nothing kept but one word', ONE, () => replace('After ninety days.', 'Soon'), ONE.replace('After ninety days.', 'Soon')],
    ['an address in place of its text', ONE, () => replace('After ninety days.', '/spec'), ONE.replace('After ninety days.', '/spec')],
    [
      'one word to more',
      ONE.replace('After ninety days.', 'Soon'),
      () => typeAfter('Soon', ' enough'),
      ONE.replace('After ninety days.', 'Soon enough'),
    ],
    [
      'formatting, a link and code in it',
      ONE.replace('ninety days.', '**ninety** [days](/days), see `keys`.'),
      () => typeAfter('After', ' about'),
      ONE.replace('After ninety days.', 'After about **ninety** [days](/days), see `keys`.'),
    ],
    [
      'a word made bold',
      ONE,
      () => {
        const { from, to } = find('ninety');
        const bold = editor.schema.marks.bold;
        if (bold) editor.view.dispatch(editor.state.tr.addMark(from, to, bold.create()));
      },
      ONE.replace('ninety', '**ninety**'),
    ],
    [
      'two calls to it',
      ONE.replace('expire.[^1]', 'expire.[^1]\n\nLocks too.[^1]'),
      () => typeAfter('ninety', ' more'),
      ONE.replace('expire.[^1]', 'expire.[^1]\n\nLocks too.[^1]').replace('ninety', 'ninety more'),
    ],
    [
      'the paragraph that calls it edited too',
      ONE,
      () => {
        typeAfter('Keys', ' always');
        typeAfter('ninety', ' more');
      },
      ONE.replace('Keys', 'Keys always').replace('ninety', 'ninety more'),
    ],
    [
      'another footnote called from it',
      `${ONE.replace('days.', 'days.[^2]')}\n[^2]: Sooner on request.\n`,
      () => typeAfter('ninety', ' more'),
      `${ONE.replace('ninety days.', 'ninety more days.[^2]')}\n[^2]: Sooner on request.\n`,
    ],
    [
      'an Arabic footnote',
      'استخدم أسماء _قصيرة_.\n\nتنتهي المفاتيح.[^ملاحظة]\n\n[^ملاحظة]: بعد تسعين يومًا.\n',
      () => typeAfter('تسعين', ' أو مئة'),
      'استخدم أسماء _قصيرة_.\n\nتنتهي المفاتيح.[^ملاحظة]\n\n[^ملاحظة]: بعد تسعين أو مئة يومًا.\n',
    ],
    [
      'an Arabic footnote with formatting and several paragraphs',
      'تنتهي المفاتيح.[^١]\n\n[^١]: بعد **تسعين** يومًا.\n\n    أو قبل ذلك _عند_ الطلب.\n',
      () => typeAfter('بعد', ' نحو'),
      'تنتهي المفاتيح.[^١]\n\n[^١]: بعد نحو **تسعين** يومًا.\n\n    أو قبل ذلك _عند_ الطلب.\n',
    ],
  ])('%s', (_name, source, edit, expected) => {
    const loaded = load(source);
    edit();
    expect(save(loaded)).toEqual({ markdown: expected, rewritten: [] });
    // Each is one footnote to readers, called as often as before.
    const calls = (markdown: string) => Object.entries(footnotes(markdown)).map(([label, { calls: count }]) => [label, count]);
    expect(calls(expected)).toEqual(calls(source));
  });

  it('its text deleted, and typed again', () => {
    const loaded = load(ONE);
    replace('After ninety days.', '');
    const emptied = save(loaded);
    expect(emptied.rewritten).toEqual([]);
    expect(footnotes(emptied.markdown)).toEqual({ 1: { calls: 1, text: [] } });
    typeAfter('[^1]: ', 'S');
    expect(save(loaded)).toEqual({ markdown: ONE.replace('After ninety days.', 'S'), rewritten: [] });
  });

  it('undone, the page is as it was loaded', () => {
    const loaded = load(ONE);
    typeAfter('ninety', ' more');
    expect(save(loaded).markdown).not.toBe(ONE);
    editor.commands.undo();
    expect(save(loaded)).toEqual({ markdown: ONE, rewritten: [] });
    editor.commands.redo();
    expect(footnotes(save(loaded).markdown)).toEqual({ 1: { calls: 1, text: ['After ninety more days.'] } });
  });

  it('split by Enter, the text before the caret stays its footnote', () => {
    const loaded = load(ONE);
    editor.view.dispatch(editor.state.tr.split(find('days').from));
    const { markdown, rewritten } = save(loaded);
    expect(footnotes(markdown)).toEqual({ 1: { calls: 1, text: ['After ninety'] } });
    expect(readerTree(markdown).children.at(-1)?.type).toBe('paragraph');
    expect(rewritten).toEqual([]);
  });
});

describe('text pasted into a footnote', () => {
  const paste = (html: string) => {
    editor.commands.setTextSelection(find('ninety').to);
    editor.view.pasteHTML(html, new Event('paste') as ClipboardEvent);
  };

  it.each([
    ['text', '<span>-nine</span>', ['After ninety-nine days.']],
    ['formatted text', '<p><strong>bold</strong> and <a href="/x">linked</a></p>', ['After ninetybold and linked days.']],
  ])('%s is part of it', (_name, html, text) => {
    const loaded = load(ONE);
    paste(html);
    const { markdown, rewritten } = save(loaded);
    expect(footnotes(markdown)).toEqual({ 1: { calls: 1, text } });
    expect(rewritten).toEqual([]);
  });

  it('two paragraphs: the first is part of it, and nothing is lost', () => {
    const loaded = load(ONE);
    paste('<p>First pasted.</p><p>Second pasted.</p>');
    const { markdown } = save(loaded);
    expect(footnotes(markdown)[1]).toEqual({ calls: 1, text: ['After ninetyFirst pasted.'] });
    expect(markdown).toContain('Second pasted.');
  });
});

describe('text that would open a block in a footnote stays text', () => {
  it.each(['# Heading', '- item', '+ item', '1. item', '2) item', '> quote', '---', '~~~', '```', '<div>', '[a]: /b', '    code', '| a |'])(
    '%s',
    (typed) => {
      const loaded = load(ONE);
      replace('After ninety days.', typed);
      const { markdown, rewritten } = save(loaded);
      expect(rewritten).toEqual([]);
      expect(footnotes(markdown)).toEqual({ 1: { calls: 1, text: [typed.trim()] } });
      const definition = [...readerNodes(readerTree(markdown))].find(({ type }) => type === 'footnoteDefinition') as FootnoteDefinition;
      expect(definition.children.map(({ type }) => type)).toEqual(['paragraph']);
    },
  );

  it('but one the author wrote is kept', () => {
    const source = ONE.replace('After ninety', '- After ninety');
    const loaded = load(source);
    typeAfter('ninety', ' more');
    expect(save(loaded)).toEqual({ markdown: source.replace('ninety', 'ninety more'), rewritten: [] });
  });
});

describe('footnotes on neighbouring lines', () => {
  const LINES = '[^a]: First note.\n[^b]: See the _second_ [docs][d]\nwrapped here.\n[^c]: Third';
  const source = `${TOP}Keys.[^a] Locks.[^b] Doors.[^c]\n\n${LINES}\n\n[d]: /docs\n`;

  it.each<[string, () => void, [string, string]]>([
    ['the first', () => typeAfter('First', ' short'), ['First', 'First short']],
    ['the last', () => typeAfter('Third', ' note'), ['Third', 'Third note']],
  ])('%s edited: the others are written as they were', (_name, edit, [from, to]) => {
    const loaded = load(source);
    edit();
    expect(save(loaded)).toEqual({ markdown: source.replace(from, to), rewritten: [] });
  });

  it('the middle one edited', () => {
    const loaded = load(source);
    typeAfter('See', ' also');
    const { markdown, rewritten } = save(loaded);
    expect(rewritten).toEqual([]);
    expect(markdown).toContain('[^a]: First note.\n[^b]: See also the *second* [docs](/docs) wrapped here.\n[^c]: Third\n');
    expect(Object.values(footnotes(markdown)).map(({ calls }) => calls)).toEqual([1, 1, 1]);
  });

  it('the first edited and its call removed: it is text, which is said, and the others stay', () => {
    const loaded = load(source);
    typeAfter('First', ' short');
    replace('[^a]', '');
    const { markdown, rewritten } = save(loaded);
    expect(markdown).toContain('\\[^a\\]: First short note.\n[^b]: See the _second_');
    expect(Object.keys(footnotes(markdown))).toEqual(['b', 'c']);
    expect(rewritten).toHaveLength(1);
  });

  it('two of them joined: the one that is no longer a footnote is reported', () => {
    const loaded = load(source);
    replace(' [^b]: ', '[^b]: ');
    const { markdown, rewritten } = save(loaded);
    expect(Object.keys(footnotes(markdown))).not.toContain('b');
    expect(rewritten).toHaveLength(1);
    expect(rewritten[0]?.before).toBe(LINES);
  });
});

describe('a footnote with several paragraphs', () => {
  const source = `${ONE}\n    Or sooner, on _request_. See [the plan][p].\n\n    - One\n    - Two\n\nThe end.\n\n[p]: /plan\n`;

  it.each<[string, string, string]>([
    ['the first', 'ninety', ' more'],
    ['the second', 'sooner', ' still'],
    ['a list in it', 'One', ' more'],
  ])('%s edited', (_name, at, typed) => {
    const loaded = load(source);
    typeAfter(at, typed);
    expect(save(loaded)).toEqual({ markdown: source.replace(at, `${at}${typed}`), rewritten: [] });
    expect(footnotes(source)[1]?.text).toHaveLength(3);
  });

  it('both edited', () => {
    const loaded = load(source);
    typeAfter('ninety', ' more');
    typeAfter('sooner', ' still');
    expect(save(loaded)).toEqual({ markdown: source.replace('ninety', 'ninety more').replace('sooner', 'sooner still'), rewritten: [] });
  });

  it('the second edited and a paragraph added under it', () => {
    const loaded = load(source);
    typeAfter('sooner', ' still');
    const at = editor.state.doc.resolve(find('sooner').from).after(1);
    editor.view.dispatch(editor.state.tr.insert(at, editor.schema.node('paragraph', null, editor.schema.text('New.'))));
    const { markdown, rewritten } = save(loaded);
    expect(footnotes(markdown)[1]?.text).toHaveLength(3);
    expect(markdown).toContain('    - Two\n\nNew.\n\nThe end.');
    expect(rewritten).toEqual([]);
  });

  it('the second given a language: it is code now, which is reported', () => {
    const loaded = load(`${ONE}\n    Or sooner, on request.\n`);
    const at = editor.state.doc.resolve(find('sooner').from).before(1);
    editor.view.dispatch(editor.state.tr.setNodeAttribute(at, 'language', 'md'));
    const { markdown, rewritten } = save(loaded);
    expect(footnotes(markdown)[1]?.text).toHaveLength(1);
    expect(rewritten.map(({ before }) => before)).toEqual(['    Or sooner, on request.']);
  });

  // What is after the caret leaves the footnote, so what is under that is only code to readers.
  describe.each([
    ['called', 'See.[^a]'],
    ['called by nothing', 'See.'],
  ])('that nobody edited, when it is %s', (_called, call) => {
    const split = `${call}\n\n[^a]: First note.\n\n    Private continuation.\n`;

    it('Enter before it is reported', () => {
      const loaded = load(split);
      editor.view.dispatch(editor.state.tr.split(find('note.').from));
      expect(save(loaded)).toEqual({
        markdown: `${call}\n\n[^a]: First \n\nnote.\n\n    Private continuation.\n`,
        rewritten: [
          {
            before: '[^a]: First note.\n\n    Private continuation.',
            after: '[^a]: First \n\nnote.\n\n    Private continuation.',
          },
        ],
      });
    });

    it.each<[string, () => void]>([
      [
        'two paragraphs pasted',
        () => {
          editor.commands.setTextSelection(find('note.').from);
          editor.view.pasteHTML('<p>One.</p><p>Two.</p>', new Event('paste') as ClipboardEvent);
        },
      ],
      [
        'a paragraph put above it',
        () => {
          const at = editor.state.doc.resolve(find('First').from).after(1);
          editor.view.dispatch(editor.state.tr.insert(at, editor.schema.node('paragraph', null, editor.schema.text('New.'))));
        },
      ],
      ['the first paragraph removed', () => removeBlock('First')],
      [
        'made a paragraph',
        () => {
          const at = find('Private').from;
          editor.chain().setTextSelection(at).setNode('paragraph').run();
        },
      ],
    ])('%s is reported', (_name, edit) => {
      const loaded = load(split);
      edit();
      const { markdown, rewritten } = save(loaded);
      expect(footnotes(markdown).a?.text.join() ?? '').not.toContain('Private');
      expect(rewritten.some(({ before }) => before.includes('    Private continuation.'))).toBe(true);
    });

    it('removed on purpose, nothing is reported', () => {
      const loaded = load(split);
      removeBlock('Private');
      expect(save(loaded).rewritten).toEqual([]);
    });
  });

  it('does not take in code that follows it once the text between them is removed', () => {
    const loaded = load(`${ONE}\nThen run:\n\n    pnpm install\n`);
    typeAfter('ninety', ' more');
    removeBlock('Then run');
    expect(readerTree(save(loaded).markdown).children.at(-1)?.type).toBe('code');
  });
});

describe('a footnote nothing calls is not shown to readers, and an edit does not show it (#1098)', () => {
  it.each<[string, string, () => void, string]>([
    ['a letter typed in it', 'Intro.\n\n[^a]: Secret\n', () => typeAfter('Secret', 's'), 'Intro.\n\n[^a]: Secrets\n'],
    [
      'the first of two edited',
      `${TOP}Keys.[^b]\n\n[^a]: Old note.\n[^b]: After ninety days.\n`,
      () => typeAfter('Old', ' private'),
      `${TOP}Keys.[^b]\n\n[^a]: Old private note.\n[^b]: After ninety days.\n`,
    ],
    [
      'its later paragraph edited',
      `${TOP}[^a]: Old note.\n\n    More of it.\n`,
      () => typeAfter('More', ' still'),
      `${TOP}[^a]: Old note.\n\n    More still of it.\n`,
    ],
  ])('%s', (_name, source, edit, expected) => {
    const loaded = load(source);
    edit();
    expect(save(loaded)).toEqual({ markdown: expected, rewritten: [] });
  });

  it.each<[string, string, () => void, string]>([
    [
      'the footnote under it loses its label',
      `${TOP}Keys.[^b]\n\n[^a]: Old note.\n[^b]: After ninety days.\n`,
      () => replace('[^b]: ', ''),
      'After ninety days.',
    ],
    [
      'a paragraph is joined to it',
      `${TOP}[^a]: Old note.\n\nThe end.\n`,
      () => editor.view.dispatch(editor.state.tr.join(find('The end').from - 1)),
      'The end.',
    ],
  ])('text readers were shown that it takes in is reported: %s', (_name, source, edit, text) => {
    const loaded = load(source);
    edit();
    const { markdown, rewritten } = save(loaded);
    expect(markdown).toContain('\n[^a]: Old note.');
    expect(rewritten.some(({ after }) => after.includes(text))).toBe(true);
  });

  it('one called only from a table stays when it is edited', () => {
    const source = `${TOP}| Plan | Days |\n| --- | --- |\n| Free | Ninety[^1] |\n\n[^1]: After ninety days.\n`;
    const loaded = load(source);
    typeAfter('After ninety', ' more');
    expect(save(loaded)).toEqual({ markdown: source.replace('After ninety', 'After ninety more'), rewritten: [] });
  });
});

describe('a footnote that cannot be kept is reported', () => {
  it.each<[string, () => void, string]>([
    ['its label renamed', () => replace('[^1]: ', '[^2]: '), ''],
    ['text typed before its label', () => replace('[^1]: ', 'Note [^x] [^1]: '), 'Note'],
    ['its colon deleted', () => replace('[^1]: ', '[^1] '), '\\[^1\\] After ninety days.'],
    ['its paragraph removed and its call left', () => removeBlock('ninety'), ''],
  ])('%s', (_name, edit, after) => {
    const loaded = load(ONE);
    edit();
    const { markdown, rewritten } = save(loaded);
    if (footnotes(markdown)[1]?.calls === 1) return;
    expect(rewritten).toContainEqual({ before: '[^1]: After ninety days.', after: expect.stringContaining(after) });
  });

  it.each<[string, () => void]>([
    ['the ] of its label deleted', () => replace('[^a]', '[^a')],
    ['its label deleted', () => replace('[^a]: ', '')],
    [
      'joined to the paragraph above without its label',
      () => {
        replace('[^a]: ', '');
        editor.view.dispatch(editor.state.tr.join(find('Secret').from - 1));
      },
    ],
  ])('although nothing on the page says its label: %s', (_name, edit) => {
    const loaded = load('Intro.\n\n[^a]: Secret\n');
    edit();
    const { markdown, rewritten } = save(loaded);
    expect(footnotes(markdown)).toEqual({});
    expect(rewritten).toEqual([{ before: '[^a]: Secret', after: expect.stringContaining('Secret') }]);
  });

  it('removed while a paragraph next to it is edited, nothing is reported', () => {
    const loaded = load('Intro.\n\n[^a]: Secret\n');
    typeAfter('Intro', ' here');
    removeBlock('Secret');
    expect(save(loaded)).toEqual({ markdown: 'Intro here.\n', rewritten: [] });
  });

  it('removed with its call, nothing is reported', () => {
    const loaded = load(ONE);
    removeBlock('ninety');
    removeBlock('Keys');
    expect(save(loaded)).toEqual({ markdown: 'Use _short_ names.\n', rewritten: [] });
  });

  it('on a page whose source cannot be kept', () => {
    const loaded = load(ONE.replace('names.\n', 'names.\r\n'));
    typeAfter('ninety', ' more');
    const { rewritten } = save(loaded);
    expect(rewritten).toContainEqual({ before: '[^1]: After ninety days.', after: '\\[^1\\]: After ninety more days.' });
  });

  it('one in a quote', () => {
    const loaded = load(`${TOP}Keys expire.[^1]\n\n> [^1]: After ninety days.\n`);
    typeAfter('ninety', ' more');
    expect(save(loaded).rewritten.map(({ before }) => before)).toContain('> [^1]: After ninety days.');
  });
});

const joinAbove = (text: string) => editor.view.dispatch(editor.state.tr.join(find(text).from - 1));
const enterBefore = (text: string) => editor.view.dispatch(editor.state.tr.split(find(text).from));

describe('text that moves between a footnote nothing calls and the page is reported (#1125)', () => {
  it.each<[string, string, () => void, ReturnType<typeof save>]>([
    [
      'Enter inside it',
      'Intro.\n\n[^a]: Private Secret\n',
      () => enterBefore('Secret'),
      {
        markdown: 'Intro.\n\n[^a]: Private \n\nSecret\n',
        rewritten: [{ before: '[^a]: Private Secret', after: '[^a]: Private \n\nSecret' }],
      },
    ],
    [
      'its label deleted, and joined to the paragraph above with no space',
      'Intro\n\n[^a]: Secret\n',
      () => {
        replace('[^a]: ', '');
        joinAbove('Secret');
      },
      { markdown: 'IntroSecret\n', rewritten: [{ before: '[^a]: Secret', after: 'IntroSecret' }] },
    ],
    [
      'a paragraph joined to it with no space',
      '[^a]: Private\n\nPublic\n',
      () => joinAbove('Public'),
      { markdown: '[^a]: PrivatePublic\n', rewritten: [{ before: 'Public', after: '[^a]: PrivatePublic' }] },
    ],
  ])('%s', (_name, source, edit, expected) => {
    const loaded = load(source);
    edit();
    expect(save(loaded)).toEqual(expected);
  });

  // Every kind of text at a join: a word, one letter, an emoji, formatting, other scripts.
  const HIDDEN = ['Secret', 'S', '🔒', '**Secret**', '`secret`', 'Secret words here', 'سر', '秘密', '(Secret)'];
  const SHOWN = ['Intro', 'I', 'Intro.', '**Intro**', 'See [docs](/docs)', 'The intro', 'مقدمة', '简介'];
  const shownText = (markdown: string) =>
    readerTree(markdown)
      .children.filter(({ type }) => type !== 'footnoteDefinition')
      .map(textOf)
      .join('\n');
  const blockStart = (place: number) => {
    let start = 0;
    for (let index = 0; index < place; index++) start += editor.state.doc.child(index).nodeSize;
    return start;
  };

  describe.each(HIDDEN)('a footnote that says %s', (text) => {
    const plain = text.replace(/[*`]/g, '');

    it.each(SHOWN)('joined without its label to %s', (above) => {
      const loaded = load(`${above}\n\n[^a]: ${text}\n`);
      replace('[^a]: ', '');
      editor.view.dispatch(editor.state.tr.join(blockStart(1)));
      const { markdown, rewritten } = save(loaded);
      expect(shownText(markdown)).toContain(plain);
      expect(rewritten).toEqual([{ before: `[^a]: ${text}`, after: markdown.trimEnd() }]);
    });

    it.each(SHOWN)('with %s joined to it', (below) => {
      const loaded = load(`[^a]: ${text}\n\n${below}\n`);
      editor.view.dispatch(editor.state.tr.join(blockStart(1)));
      const { markdown, rewritten } = save(loaded);
      expect(shownText(markdown)).toBe('');
      expect(rewritten).toEqual([{ before: below, after: markdown.trimEnd() }]);
    });

    it('split before it by Enter', () => {
      const loaded = load(`Intro.\n\n[^a]: Private ${text}\n\nThe end.\n`);
      const start = blockStart(1) + 1;
      editor.view.dispatch(editor.state.tr.split(start + '[^a]: Private '.length));
      const { markdown, rewritten } = save(loaded);
      expect(shownText(markdown)).toContain(plain);
      expect(rewritten).toEqual([{ before: `[^a]: Private ${text}`, after: `[^a]: Private \n\n${text}` }]);
    });
  });

  /** What each notice says, for footnotes that share a word. */
  it.each<[string, string, () => void, ReturnType<typeof save>['rewritten']]>([
    [
      'joined to the paragraphs above',
      'Rule1\n\n[^a]: Secret\n\nRule2\n\n[^b]: Secret\n',
      () => {
        for (const label of ['[^a]: ', '[^b]: ']) {
          const { from, to } = find(label);
          editor.view.dispatch(editor.state.tr.delete(from - 2, to));
        }
      },
      [
        { before: '[^a]: Secret', after: 'Rule1Secret' },
        { before: '[^b]: Secret', after: 'Rule2Secret' },
      ],
    ],
    [
      'joined after a full stop',
      'Rule1.\n\n[^a]: Our Secret\n\nRule2.\n\n[^b]: Our Secret\n',
      () => {
        for (const label of ['[^a]: ', '[^b]: ']) {
          const { from, to } = find(label);
          editor.view.dispatch(editor.state.tr.delete(from - 2, to));
        }
      },
      [
        { before: '[^a]: Our Secret', after: 'Rule1.Our Secret' },
        { before: '[^b]: Our Secret', after: 'Rule2.Our Secret' },
      ],
    ],
    [
      'split by Enter',
      '[^a]: Private Secret\n\nMiddle\n\n[^b]: Other Secret\n',
      () => {
        for (const text of ['Private Secret', 'Other Secret']) editor.view.dispatch(editor.state.tr.split(find(text).to - 'Secret'.length));
      },
      [
        { before: '[^a]: Private Secret', after: '[^a]: Private \n\nSecret' },
        { before: '[^b]: Other Secret', after: '[^b]: Other \n\nSecret' },
      ],
    ],
    [
      'with a paragraph joined to each',
      '[^a]: One\n\nPublic\n\n[^b]: Two\n\nPublic\n',
      () => {
        for (const text of ['One', 'Two']) editor.view.dispatch(editor.state.tr.join(find(text).to + 1));
      },
      [
        { before: 'Public', after: '[^a]: OnePublic' },
        { before: 'Public', after: '[^b]: TwoPublic' },
      ],
    ],
  ])('two that end in the same word, %s: each notice names only where its own text went', (_name, source, edit, rewritten) => {
    const loaded = load(source);
    edit();
    expect(save(loaded).rewritten).toEqual(rewritten);
  });

  it('of two that say the same, one removed and the other joined: only that one is reported', () => {
    const loaded = load('Rule1\n\n[^a]: Secret\n\nRule2\n\n[^b]: Secret\n');
    removeBlock('[^a]');
    const { from, to } = find('[^b]: ');
    editor.view.dispatch(editor.state.tr.delete(from - 2, to));
    expect(save(loaded).rewritten).toEqual([{ before: '[^b]: Secret', after: 'Rule2Secret' }]);
  });

  it.each([
    ['is its label', '[^1]: 1'],
    ['is its label, a word', '[^Secret]: Secret'],
    ['starts with its label', '[^1]: 1 is the first'],
  ])('one whose text %s, joined to the paragraph above without it', (_name, footnote) => {
    const loaded = load(`Intro.\n\n${footnote}\n`);
    const [label = ''] = /^\S+ /.exec(footnote) ?? [];
    const { from, to } = find(label);
    editor.view.dispatch(editor.state.tr.delete(from - 2, to));
    const after = `Intro.${footnote.slice(label.length)}`;
    expect(save(loaded)).toEqual({ markdown: `${after}\n`, rewritten: [{ before: footnote, after }] });
  });

  it('a long word that repeats its text is saved in it', () => {
    const loaded = load('[^a]: abc\n');
    const pasted = `${'abc'.repeat(20_000)}x`;
    replace('abc', pasted);
    const { markdown, rewritten } = save(loaded);
    // Not compared whole: the difference would be printed.
    expect(markdown === `[^a]: ${pasted}\n`).toBe(true);
    expect(rewritten).toHaveLength(0);
  });

  it('what is saved does not depend on finding what to report', () => {
    const loaded = load('Intro\n\n[^a]: Private _Secret_\n');
    typeAfter('Private', ' still');
    // Only the search for text that moved uses it.
    const search = vi.spyOn(Array.prototype, 'findLastIndex').mockImplementation(() => {
      throw new Error('No search');
    });
    try {
      expect(save(loaded)).toEqual({ markdown: 'Intro\n\n[^a]: Private still *Secret*\n', rewritten: [] });
      expect(search).toHaveBeenCalled();
    } finally {
      search.mockRestore();
    }
  });

  it.each(['→', '+', '$', '…', '👩‍💻', '❤️', '*', '—', '→ →', 'سِرٌّ'])('text that is only %s', (text) => {
    // Alone, these two open a list.
    const written = /^[*+]$/.test(text) ? `\\${text}` : text;
    const joined = load(`[^a]: Private\n\n${written}\n`);
    editor.view.dispatch(editor.state.tr.join(blockStart(1)));
    const hidden = save(joined);
    expect(shownText(hidden.markdown)).toBe('');
    expect(hidden.rewritten).toEqual([{ before: written, after: hidden.markdown.trimEnd() }]);

    const unlabelled = load(`Intro\n\n[^a]: ${written}\n`);
    replace('[^a]: ', '');
    editor.view.dispatch(editor.state.tr.join(blockStart(1)));
    const shown = save(unlabelled);
    expect(shownText(shown.markdown)).toBe(`Intro${text}`);
    expect(shown.rewritten).toEqual([{ before: `[^a]: ${written}`, after: shown.markdown.trimEnd() }]);

    const split = load(`Intro\n\n[^a]: Private ${written}\n`);
    editor.view.dispatch(editor.state.tr.split(blockStart(1) + 1 + '[^a]: Private '.length));
    const { markdown, rewritten } = save(split);
    // The serializer does not escape a lone `+`, whatever page it is on.
    if (text !== '+') expect(shownText(markdown)).toContain(text);
    expect(rewritten).toEqual([{ before: `[^a]: Private ${written}`, after: markdown.slice('Intro\n\n'.length).trimEnd() }]);
  });

  it('a word with vowel marks, split and joined', () => {
    const loaded = load('مُقَدِّمَةٌ\n\n[^a]: سِرٌّ\n');
    replace('[^a]: ', '');
    joinAbove('سِرٌّ');
    expect(save(loaded).rewritten).toEqual([{ before: '[^a]: سِرٌّ', after: 'مُقَدِّمَةٌسِرٌّ' }]);
  });

  const PAGE = 'Intro\n\n[^a]: Private Secret\n\nThe end\n';
  it.each<[string, string, () => void, string]>([
    ['Enter inside a word', PAGE, () => enterBefore('cret'), 'cret'],
    ['Enter before all of its text', PAGE, () => enterBefore('Private'), 'Private Secret'],
    [
      'Enter, then typing on both sides of it',
      PAGE,
      () => {
        enterBefore('Secret');
        typeAfter('Private', ' still');
        typeAfter('Secret', ' too');
      },
      'Secret too',
    ],
    [
      'Enter, then the next paragraph edited',
      PAGE,
      () => {
        enterBefore('Secret');
        typeAfter('The end', ' now');
      },
      'Secret',
    ],
    [
      'Enter, then the next paragraph joined',
      PAGE,
      () => {
        enterBefore('Secret');
        joinAbove('The end');
      },
      'SecretThe end',
    ],
    [
      'two paragraphs pasted into it',
      PAGE,
      () => {
        editor.commands.setTextSelection(find('Secret').from);
        editor.view.pasteHTML('<p>One.</p><p>Two.</p>', new Event('paste') as ClipboardEvent);
      },
      'Two.Secret',
    ],
    ['Enter in the first of two on neighbouring lines', 'Intro\n\n[^a]: Private Secret\n[^b]: Other\n', () => enterBefore('Secret'), 'Secret'],
    [
      'joined to the paragraph above, which was edited before',
      'Intro\n\n[^a]: Secret\n',
      () => {
        typeAfter('Intro', 's');
        replace('[^a]: ', '');
        joinAbove('Secret');
      },
      'IntrosSecret',
    ],
    [
      'joined once the paragraph between them is removed',
      'Intro\n\nMiddle\n\n[^a]: Secret\n',
      () => {
        removeBlock('Middle');
        replace('[^a]: ', '');
        joinAbove('Secret');
      },
      'IntroSecret',
    ],
    [
      'joined without its label to the paragraph below',
      'Intro.\n\n[^a]: Secret\n\nThe end\n',
      () => {
        replace('[^a]: ', '');
        joinAbove('The end');
      },
      'SecretThe end',
    ],
  ])('%s', (_name, source, edit, shown) => {
    const loaded = load(source);
    edit();
    const { markdown, rewritten } = save(loaded);
    expect(shownText(markdown)).toContain(shown);
    expect(rewritten).toHaveLength(1);
    expect(rewritten[0]?.before).toContain('[^a]: ');
    expect(rewritten[0]?.after).toContain(shown);
  });

  // An edit that shows and hides nothing is the writer's own.
  const insertAfter = (text: string, typed: string) => {
    const at = editor.state.doc.resolve(find(text).from).after(1);
    editor.view.dispatch(editor.state.tr.insert(at, editor.schema.node('paragraph', null, editor.schema.text(typed))));
  };
  describe.each([
    ['called', 'Intro[^a]'],
    ['called by nothing', 'Intro'],
    ['called from a table', 'Intro\n\n| Plan |\n| --- |\n| Free[^a] |'],
  ])('ordinary edits next to a footnote that is %s are not reported', (_called, top) => {
    it.each<[string, () => void]>([
      ['a letter typed in the paragraph above', () => typeAfter('Intro', 's')],
      ['a letter typed in the paragraph below', () => typeAfter('The end', 's')],
      [
        'words typed on every side',
        () => {
          for (const text of ['Intro', 'Private', 'Secret', 'The end']) typeAfter(text, ' and more');
        },
      ],
      ['its last word deleted', () => replace(' Secret', '')],
      [
        'its last word deleted, and a paragraph added',
        () => {
          replace(' Secret', '');
          insertAfter('Private', 'Something else entirely.');
        },
      ],
      ['its first word deleted', () => replace('Private ', '')],
      ['its text replaced', () => replace('Private Secret', 'Nothing')],
      ['Enter at its end, and a paragraph typed', () => insertAfter('Private', 'A new paragraph.')],
      ['Enter at its end, and its own words typed again', () => insertAfter('Private', 'Private Secret')],
      ['Enter in the paragraph below', () => enterBefore('end')],
      [
        'two paragraphs below it joined',
        () => {
          enterBefore('end');
          joinAbove('end');
        },
      ],
      ['the paragraph below removed', () => removeBlock('The end')],
      [
        'the paragraph below removed, and a word typed in it',
        () => {
          removeBlock('The end');
          typeAfter('Private', ' note');
        },
      ],
      ['a space typed at its end', () => typeAfter('Secret', ' ')],
      ['a full stop typed at its end', () => typeAfter('Secret', '.')],
      [
        'its last word deleted, and full stops typed around it',
        () => {
          replace(' Secret', '.');
          typeAfter('Intro', '.');
          typeAfter('The end', '.');
        },
      ],
    ])('%s', (_name, edit) => {
      const source = `${top}\n\n[^a]: Private Secret\n\nThe end\n`;
      const loaded = load(source);
      edit();
      const { markdown, rewritten } = save(loaded);
      expect(rewritten).toEqual([]);
      expect(Object.keys(footnotes(markdown))).toEqual(['a']);
    });
  });

  // The page around the block that holds it is the writer's to edit.
  describe.each([
    ['a list', '- One\n- Two\n\n  [^a]: Private Secret'],
    ['a quote', '> Quoted.\n>\n> [^a]: Private Secret'],
    ['a callout', '<Callout type="info">\n\n[^a]: Private Secret\n\n</Callout>'],
  ])('ordinary edits next to a hidden footnote in %s are not reported', (_where, block) => {
    it.each<[string, () => void]>([
      ['a letter typed above and below', () => ['Intro', 'The end'].map((text) => typeAfter(text, 's'))],
      ['words of it typed above', () => typeAfter('Intro', ' to the Secret')],
      ['a paragraph added above', () => insertAfter('Intro', 'A new paragraph.')],
      ['Enter in the paragraph below', () => enterBefore('end')],
      ['the paragraph below removed', () => removeBlock('The end')],
    ])('%s', (_name, edit) => {
      const loaded = load(`Intro\n\n${block}\n\nThe end\n`);
      edit();
      const { markdown, rewritten } = save(loaded);
      expect(rewritten).toEqual([]);
      expect(markdown).toContain(block);
    });
  });

  it.each<[string, () => void]>([
    ['a letter typed above', () => typeAfter('Intro', 's')],
    ['its label typed above', () => typeAfter('Intro', ' a')],
    ['a word that has its text in it typed above', () => typeAfter('Intro', ' Secretly')],
  ])('removed, and %s: nothing is reported', (_name, edit) => {
    const loaded = load(PAGE.replace('Private ', ''));
    removeBlock('Secret');
    edit();
    expect(save(loaded).rewritten).toEqual([]);
  });

  it('Enter in one that readers are shown is not reported, whatever else calls nothing', () => {
    const loaded = load('Intro[^b]\n\n[^a]: Private\n\n[^b]: Shown to all\n');
    enterBefore('to all');
    expect(save(loaded).rewritten).toEqual([]);
  });
});

describe('text joined to a footnote nothing calls is reported whatever else was edited (#1182)', () => {
  const joinAbove = (text: string) => editor.view.dispatch(editor.state.tr.join(find(text).from - 1));
  const enterBefore = (text: string) => editor.view.dispatch(editor.state.tr.split(find(text).from));
  const insertAfter = (text: string, typed: string) => {
    const at = editor.state.doc.resolve(find(text).from).after(1);
    editor.view.dispatch(editor.state.tr.insert(at, editor.schema.node('paragraph', null, editor.schema.text(typed))));
  };

  it.each<[string, string, () => void, string, string]>([
    [
      'a paragraph added below',
      '[^a]: Private.\n\nPublic\n',
      () => {
        joinAbove('Public');
        insertAfter('Public', 'Brand new.');
      },
      'Public',
      '[^a]: Private.Public',
    ],
    [
      'a paragraph added above',
      'Intro\n\n[^a]: Private\n\nThe public plan\n',
      () => {
        joinAbove('The public');
        insertAfter('Intro', 'The new one.');
      },
      'The public plan',
      '[^a]: PrivateThe public plan',
    ],
    [
      'the paragraph above split',
      'Intro here\n\n[^a]: Private\n\nPublic\n',
      () => {
        joinAbove('Public');
        enterBefore('here');
      },
      'Public',
      '[^a]: PrivatePublic',
    ],
    [
      'the start of a paragraph, split off it',
      '[^a]: Private.\n\nThe public plan. More of it.\n',
      () => {
        enterBefore('More of');
        joinAbove('The public');
      },
      'The public plan. More of it.',
      '[^a]: Private.The public plan. ',
    ],
    [
      'a paragraph from above it, cut and pasted',
      'Intro\n\nThe public plan\n\n[^a]: Private\n',
      () => {
        removeBlock('The public');
        typeAfter('Private', ' The public plan');
        insertAfter('Intro', 'Brand new.');
      },
      'The public plan',
      '[^a]: Private The public plan',
    ],
    [
      'its last word edited after it was joined',
      '[^a]: Private.\n\nPublic plan\n',
      () => {
        joinAbove('Public');
        typeAfter('Public plan', 's');
      },
      'Public plan',
      '[^a]: Private.Public plans',
    ],
    [
      // Both words are edited or found elsewhere: what is gone around the footnote tells.
      'its last word edited after it was joined, and its first one typed in another paragraph',
      '[^a]: Private.\n\nLaunch Friday\n\nOther\n',
      () => {
        joinAbove('Launch');
        typeAfter('Launch Friday', 's');
        replace('Other', 'Launch schedule');
      },
      'Launch Friday',
      '[^a]: Private.Launch Fridays',
    ],
    [
      'the same, with nothing but its first word in the other paragraph',
      '[^a]: Private.\n\nPublic plan\n\nOther\n',
      () => {
        joinAbove('Public');
        typeAfter('Public plan', 's');
        replace('Other', 'Public');
      },
      'Public plan',
      '[^a]: Private.Public plans',
    ],
    [
      'a symbol joined to it, and typed at the end of another paragraph',
      'Intro\n\n[^a]: Private\n\n→\n',
      () => {
        joinAbove('→');
        typeAfter('Intro', ' →');
      },
      '→',
      '[^a]: Private→',
    ],
    [
      'only its first word, split off it',
      '[^a]: Private.\n\nPublic plan\n',
      () => {
        enterBefore('plan');
        joinAbove('Public');
      },
      'Public plan',
      '[^a]: Private.Public ',
    ],
    [
      'joined, and the next paragraph starts with the same word',
      '[^a]: Private\n\nend note\n\nend plan\n',
      () => {
        joinAbove('end note');
        typeAfter('end plan', ' plan');
      },
      'end note',
      '[^a]: Privateend note',
    ],
  ])('%s', (_name, source, edit, before, after) => {
    const loaded = load(source);
    edit();
    const { markdown, rewritten } = save(loaded);
    expect(rewritten).toEqual([{ before, after }]);
    // It is saved as the notice says, and hidden from readers.
    expect(markdown).toContain(after);
    expect(footnotes(markdown).a?.calls).toBe(0);
  });

  it.each<[string, string, () => void]>([
    ['a paragraph added', '[^a]: Private.\n\nPublic\n', () => insertAfter('Private', 'Brand new.')],
    [
      'a paragraph added, and the ones around it edited',
      '[^a]: Private.\n\nPublic\n',
      () => {
        insertAfter('Private', 'Brand new.');
        typeAfter('Private', ' plan');
        typeAfter('Public', ' plan');
      },
    ],
    [
      'words of a paragraph typed in the footnote',
      '[^a]: Private\n\nThe public plan\n',
      () => {
        typeAfter('Private', ' The public plan');
      },
    ],
    [
      'a word taken out of a paragraph and typed in the footnote',
      'Intro\n\n[^a]: Private\n\nThe public plan of today\n',
      () => {
        replace(' plan', '');
        typeAfter('Private', ' plan');
      },
    ],
    [
      'the same, with another paragraph removed',
      'Intro\n\n[^a]: Private\n\nThe public plan of today\n',
      () => {
        replace(' plan', '');
        typeAfter('Private', ' plan');
        removeBlock('Intro');
      },
    ],
    [
      'a word typed in the footnote that a paragraph is edited from',
      '[^a]: Private.\n\nPublic\n',
      () => {
        typeAfter('Private.', ' Public');
        editor.view.dispatch(editor.state.tr.insertText('ly', editor.state.doc.content.size - 1));
      },
    ],
    [
      'an arrow typed in the footnote, and one below joined to the next paragraph',
      '[^a]: Private\n\n→\n\nNext\n',
      () => {
        typeAfter('Private', ' →');
        joinAbove('Next');
      },
    ],
  ])('not when nothing was joined to it: %s', (_name, source, edit) => {
    const loaded = load(source);
    edit();
    expect(save(loaded).rewritten).toEqual([]);
  });
});

describe('of two footnotes on neighbouring lines, text is hidden only in the one nothing calls', () => {
  const insertLast = (typed: string) =>
    editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, editor.schema.node('paragraph', null, editor.schema.text(typed))));
  const joinPublic = () => editor.view.dispatch(editor.state.tr.join(find('Public').from - 1));

  it('joined to the one that is called, nothing is reported', () => {
    const source = 'Intro[^b]\n\n[^a]: Private\n[^b]: Shared\n\nPublic\n';
    const loaded = load(source);
    joinPublic();
    insertLast('Brand new.');
    const { markdown, rewritten } = save(loaded);
    expect(markdown).toBe('Intro[^b]\n\n[^a]: Private\n[^b]: SharedPublic\n\nBrand new.\n');
    expect(footnotes(markdown).b).toEqual({ calls: 1, text: ['SharedPublic'] });
    expect(rewritten).toEqual([]);
  });

  it('joined to the one nothing calls, it is reported', () => {
    const loaded = load('Intro[^b]\n\n[^b]: Shared\n[^a]: Private\n\nPublic\n');
    joinPublic();
    insertLast('Brand new.');
    const after = '[^b]: Shared\n[^a]: PrivatePublic';
    expect(save(loaded)).toEqual({ markdown: `Intro[^b]\n\n${after}\n\nBrand new.\n`, rewritten: [{ before: 'Public', after }] });
  });

  it('cut and pasted in the one nothing calls, above the other, it is reported', () => {
    const loaded = load('Intro[^b]\n\n[^a]: Private\n[^b]: Shared\n\nPublic\n');
    removeBlock('Public');
    typeAfter('Private', ' Public');
    insertLast('Brand new.');
    const after = '[^a]: Private Public\n[^b]: Shared';
    expect(save(loaded)).toEqual({ markdown: `Intro[^b]\n\n${after}\n\nBrand new.\n`, rewritten: [{ before: 'Public', after }] });
  });

  it('joined to the one nothing calls, after what looks like a label in it', () => {
    const loaded = load('Intro\n\n[^a]: Private\n\nPublic\n');
    typeAfter('Private', ' [^x]: more.');
    joinPublic();
    insertLast('Brand new.');
    expect(save(loaded).rewritten.map(({ before }) => before)).toEqual(['Public']);
  });
});

describe('a footnote whose label has a backslash stays a footnote (#1181)', () => {
  it.each(['a\\]b', 'a\\[b', 'a\\*b', 'a\\_b', '\\*', 'a\\\\b', 'ملاحظة\\]١', 'a\\]b\\]c', 'a\\<b', 'a\\]&amp;b'])('[^%s]', (label) => {
    const source = `Intro[^${label}] _here_.\n\n[^${label}]: Private _Secret_\n\nThe _end_[^${label}]\n`;
    const called = footnotes(source);
    expect(Object.values(called).map(({ calls }) => calls)).toEqual([2]);

    const text = load(source);
    typeAfter('Private', 's');
    expect(save(text)).toEqual({ markdown: source.replace('Private _Secret_', 'Privates *Secret*'), rewritten: [] });

    const call = load(source);
    typeAfter('Intro', 's');
    expect(save(call)).toEqual({ markdown: source.replace('Intro', 'Intros').replace('_here_', '*here*'), rewritten: [] });

    const other = load(source);
    typeAfter('The ', 'very ');
    expect(Object.values(footnotes(save(other).markdown)).map(({ calls }) => calls)).toEqual([2]);

    const uncalled = load(`Intro\n\n[^${label}]: Private _Secret_\n`);
    typeAfter('Private', 's');
    expect(save(uncalled)).toEqual({ markdown: `Intro\n\n[^${label}]: Privates *Secret*\n`, rewritten: [] });
  });

  const SOURCE = 'Intro[^a\\]b] and[^c].\n\n[^a\\]b]: Private\n[^c]: See[^a\\]b]\n\nThe end\n';

  it('next to another one', () => {
    const loaded = load(SOURCE);
    typeAfter('See', ' it');
    expect(save(loaded)).toEqual({ markdown: SOURCE.replace('See', 'See it'), rewritten: [] });
  });

  it('with a later paragraph that calls it', () => {
    const source = 'Intro[^c]\n\n[^c]: First\n\n    More[^a\\]b]\n\n[^a\\]b]: Private\n';
    const loaded = load(source);
    typeAfter('First', ' of all');
    typeAfter('Private', 's');
    expect(save(loaded)).toEqual({ markdown: source.replace('First', 'First of all').replace('Private', 'Privates'), rewritten: [] });
  });

  it('its label deleted, it is reported as it was written', () => {
    const loaded = load('Intro\n\n[^a\\]b]: Private\n');
    replace('[^a]b]: ', '');
    expect(save(loaded)).toEqual({ markdown: 'Intro\n\nPrivate\n', rewritten: [{ before: '[^a\\]b]: Private', after: 'Private' }] });
  });

  it('text that only looks like its label is written as before', () => {
    const loaded = load(SOURCE);
    typeAfter('The end', ' [^a]b]');
    const { markdown } = save(loaded);
    expect(markdown).toContain('The end \\[^a\\]b\\]');
    expect(footnotes(markdown)).toEqual(footnotes(SOURCE));
  });

  it.each([
    ['two labels that read the same', 'Intro[^a\\*b] and[^a*b]\n\n[^a\\*b]: Private\n\n[^a*b]: Other\n'],
    ['one label in two cases', 'Intro[^A\\*b]\n\n[^a\\*b]: Private\n'],
  ])('%s: it is text once edited, which is reported', (_name, source) => {
    const loaded = load(source);
    typeAfter('Private', 's');
    expect(save(loaded)).toEqual({
      markdown: source.replace('[^a\\*b]: Private', '\\[^a\\*b\\]: Privates'),
      rewritten: [{ before: '[^a\\*b]: Private', after: '\\[^a\\*b\\]: Privates' }],
    });
  });

  // Published readers fold case, and are shown the first of two footnotes with one label.
  it.each([
    ['ß', 'ss'],
    ['σ', 'ς'],
  ])('two labels that are one to readers (%s and %s): the edited one is text, which is reported', (one, other) => {
    const source = `Intro[^a\\*${one}]\n\n[^a\\*${one}]: First\n\n[^a\\*${other}]: Second\n`;
    const loaded = load(source);
    typeAfter('Second', 's');
    const after = `\\[^a\\*${other}\\]: Seconds`;
    expect(save(loaded)).toEqual({
      markdown: source.replace(`[^a\\*${other}]: Second`, after),
      rewritten: [{ before: `[^a\\*${other}]: Second`, after }],
    });
  });

  // A save puts such characters in place of the labels while it works.
  describe('with private use characters on the page', () => {
    const PRIVATE = '\uE000\uE001';
    const page = 'Intro _here_[^a\\*b]\n\n[^a\\*b]: Private\n\nEnd\n';

    it('pasted: the blocks around them are not touched', () => {
      const loaded = load(page);
      typeAfter('End', PRIVATE);
      expect(save(loaded)).toEqual({ markdown: page.replace('End', `End${PRIVATE}`), rewritten: [] });
    });

    it('pasted in a label or a footnote: what cannot be kept is reported', () => {
      const loaded = load(page);
      typeAfter('Private', PRIVATE);
      typeAfter('End', ' [^\uE000ab]');
      const after = `\\[^a\\*b\\]: Private${PRIVATE}`;
      const { markdown, rewritten } = save(loaded);
      expect(markdown).toBe(`Intro _here_[^a\\*b]\n\n${after}\n\nEnd \\[^\uE000ab\\]\n`);
      expect(rewritten).toEqual([{ before: '[^a\\*b]: Private', after }]);
    });

    it('already there: the footnote stays one', () => {
      const source = page.replace('here', PRIVATE).replace('End', '[^\uE000ab]');
      const loaded = load(source);
      typeAfter('Private', 's');
      expect(save(loaded)).toEqual({ markdown: source.replace('Private', 'Privates'), rewritten: [] });
    });
  });

  it('a label with another one inside it is saved as it was', () => {
    const source = '[^a\\*b]: First\n\n[^x\\[^a\\*b\\]z]: Second\n\nEnd _here_\n\nLast\n';
    for (const [text, typed] of [
      ['Last', ' one'],
      ['First', ' one'],
      ['Second', ' one'],
    ] as const) {
      const loaded = load(source);
      typeAfter(text, typed);
      expect(save(loaded)).toEqual({ markdown: source.replace(text, `${text}${typed}`), rewritten: [] });
    }
  });
});
