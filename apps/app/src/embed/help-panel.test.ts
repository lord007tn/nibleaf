// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type HelpPanelScriptOptions, helpPanelScript } from '@/lib/help-panel-script.server';

interface NibleafHelp {
  open(options?: { path?: string; locale?: string }): void;
  close(): void;
  setContext(context?: { path?: string; locale?: string }): void;
}
const help = () => (window as unknown as { NibleafHelp?: NibleafHelp }).NibleafHelp as NibleafHelp;

/** Runs `embed.js` as the browser would from `<script src attributes>`. */
function load({
  src = 'https://docs.acme.test/embed.js',
  attributes = {},
  ...options
}: HelpPanelScriptOptions & { src?: string; attributes?: Record<string, string> } = {}) {
  const script = document.createElement('script');
  if (src) script.setAttribute('src', src);
  for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
  vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script);
  new Function(helpPanelScript(options))();
}
const shadow = () => document.querySelector('nibleaf-help')?.shadowRoot as ShadowRoot;
const find = <E extends HTMLElement>(selector: string) => shadow().querySelector(selector) as E;
const panel = () => find('[role="dialog"]');
const launcher = () => find<HTMLButtonElement>('.launcher');
const frame = () => find<HTMLIFrameElement>('iframe');
const docsLink = () => find<HTMLAnchorElement>('.docs');
const say = (
  type: unknown,
  {
    origin = 'https://docs.acme.test',
    source = frame().contentWindow as Window | null,
    from = 'nibleaf-help',
    dir = undefined as string | undefined,
  } = {},
) => window.dispatchEvent(new MessageEvent('message', { data: { source: from, type, dir }, origin, source }));

/** Listeners each script run adds to the page, removed so runs don't see each other. */
let added: Array<[EventTarget, string, EventListenerOrEventListenerObject]>;

beforeEach(() => {
  vi.useFakeTimers();
  added = [];
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
      if (listener) added.push([target, type, listener]);
      add(type, listener, options);
    });
  }
  document.documentElement.lang = 'en';
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const [target, type, listener] of added) target.removeEventListener(type, listener);
  delete (window as unknown as { NibleafHelp?: NibleafHelp }).NibleafHelp;
  document.body.replaceChildren();
});

describe('what it adds to the product', () => {
  it('one button, and nothing from the docs until it is used', () => {
    load();
    expect(document.body.children).toHaveLength(1);
    expect(launcher().textContent).toBe('Help');
    expect(panel().hidden).toBe(true);
    expect(frame()).toBeNull();
  });

  it('nothing twice', () => {
    load();
    load();
    expect(document.querySelectorAll('nibleaf-help')).toHaveLength(1);
  });

  it('no button when the product has its own', () => {
    load({ attributes: { 'data-launcher': 'none' } });
    expect(launcher().hidden).toBe(true);
    help().open();
    help().close();
    expect(launcher().hidden).toBe(true);
  });

  it('says how to add it when it can’t tell where it came from', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    load({ src: '' });
    expect(error).toHaveBeenCalledOnce();
    expect(help()).toBeUndefined();
  });

  it('the product’s own words as text, never as markup', () => {
    load({ attributes: { 'data-label': '<img src=x onerror=alert(1)>' } });
    expect(launcher().textContent).toBe('<img src=x onerror=alert(1)>');
    expect(shadow().querySelector('img')).toBeNull();
  });
});

describe('the page it opens', () => {
  it.each([
    [{}, 'https://docs.acme.test/?embed=panel&lang=en'],
    [{ path: '/guides/install' }, 'https://docs.acme.test/guides/install?embed=panel&lang=en'],
    [{ path: 'guides/install#step-2' }, 'https://docs.acme.test/guides/install?embed=panel&lang=en&section=step-2#step-2'],
    [
      { path: '/دليل#خطوة', locale: 'ar-SA' },
      `https://docs.acme.test/${encodeURIComponent('دليل')}?embed=panel&lang=ar-SA&section=${encodeURIComponent('خطوة')}#${encodeURIComponent('خطوة')}`,
    ],
    // Its own parameters can't be replaced or added to.
    [{ path: '/guide?embed=other&lang=fr&token=1' }, 'https://docs.acme.test/guide?embed=panel&lang=en'],
    // Everything that isn't a docs page opens the docs' home.
    [{ path: 'https://evil.test/x' }, 'https://docs.acme.test/https://evil.test/x?embed=panel&lang=en'],
    [{ path: '//evil.test/x' }, 'https://docs.acme.test/evil.test/x?embed=panel&lang=en'],
    [{ path: '\\\\evil.test' }, 'https://docs.acme.test/evil.test?embed=panel&lang=en'],
    [{ path: 'javascript:alert(1)' }, 'https://docs.acme.test/javascript:alert(1)?embed=panel&lang=en'],
  ])('%o', (options, url) => {
    load();
    help().open(options);
    expect(frame().src).toBe(url);
  });

  it('stays inside a site that lives under a path', () => {
    load({ src: 'https://app.nibleaf.test/sites/acme/embed.js' });
    help().open({ path: '/guide' });
    expect(frame().src).toBe('https://app.nibleaf.test/sites/acme/guide?embed=panel&lang=en');
    help().open({ path: '../../dashboard' });
    expect(frame().src).toContain('https://app.nibleaf.test/sites/acme?embed=panel');
    help().open({ path: '../acme-other/guide' });
    expect(frame().src).toContain('https://app.nibleaf.test/sites/acme?embed=panel');
  });

  it('takes the page from the call, then the context, then the script tag', () => {
    load({ attributes: { 'data-path': '/tag', 'data-locale': 'fr' } });
    help().open();
    expect(frame().src).toBe('https://docs.acme.test/tag?embed=panel&lang=fr');
    help().setContext({ path: '/context', locale: 'de' });
    help().open();
    expect(frame().src).toBe('https://docs.acme.test/context?embed=panel&lang=de');
    help().open({ path: '/call' });
    expect(frame().src).toBe('https://docs.acme.test/call?embed=panel&lang=de');
  });

  it('opens from any element with data-nibleaf-help, but not for a new-tab click', () => {
    load();
    document.body.insertAdjacentHTML('beforeend', '<a href="/help" data-nibleaf-help="/billing"><b>?</b></a>');
    const inner = document.querySelector('b') as HTMLElement;
    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    inner.dispatchEvent(modified);
    expect(frame()).toBeNull();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    inner.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(frame().src).toContain('/billing?embed=panel');
  });

  it('keeps the reader’s place when the same page is opened again', () => {
    load();
    help().open({ path: '/guide' });
    const first = frame();
    say('ready');
    help().close();
    help().open({ path: '/guide' });
    expect(frame()).toBe(first);
    help().open({ path: '/other' });
    expect(frame()).not.toBe(first);
    expect(shadow().querySelectorAll('iframe')).toHaveLength(1);
  });

  it('frames the docs with only what the reader needs', () => {
    load();
    help().open();
    const allowed = frame().getAttribute('sandbox')?.split(' ');
    expect(allowed).not.toContain('allow-top-navigation');
    expect(allowed).not.toContain('allow-modals');
    expect(frame().getAttribute('referrerpolicy')).toBe('strict-origin');
    expect(frame().title).toBe('Help');
  });
});

describe('language and direction', () => {
  it.each([
    ['ar-SA', 'ar', 'rtl', 'المساعدة'],
    ['pt', 'pt-BR', 'ltr', undefined],
    ['xx', 'en', 'ltr', 'Help'],
  ])('%s', (language, code, direction, label) => {
    document.documentElement.lang = language;
    load();
    help().open();
    expect(panel().lang).toBe(code);
    expect(panel().dir).toBe(direction);
    if (label) expect(panel().getAttribute('aria-label')).toBe(label);
  });

  it('follows a product that changes language without a reload', async () => {
    load();
    document.documentElement.lang = 'ar';
    await vi.waitFor(() => expect(launcher().dir || find('.root').dir).toBe('rtl'));
    help().open();
    expect(frame().src).toContain('lang=ar');
  });
});

describe('messages', () => {
  it('shows the docs when its own frame says they are ready', () => {
    load();
    help().open();
    expect(panel().dataset.state).toBe('loading');
    say('ready');
    expect(panel().dataset.state).toBe('ready');
    vi.advanceTimersByTime(60_000);
    expect(panel().dataset.state).toBe('ready');
  });

  it.each([
    ['en', 'rtl'],
    ['ar', 'ltr'],
  ])('puts the close button where the docs leave room for it: %s product, %s docs', (locale, dir) => {
    load();
    help().open({ locale });
    // Its own words until the docs show.
    expect(panel().dataset.docs).toBe(locale === 'ar' ? 'rtl' : 'ltr');
    say('ready', { dir });
    expect(panel().dataset.docs).toBe(dir);
    // The panel itself stays on the product's own side.
    expect(panel().dir).toBe(locale === 'ar' ? 'rtl' : 'ltr');
    help().open({ path: '/other', locale });
    expect(panel().dataset.docs).toBe(locale === 'ar' ? 'rtl' : 'ltr');
  });

  it('closes when its own frame asks', () => {
    load();
    help().open();
    say('close');
    expect(panel().hidden).toBe(true);
  });

  it.each([
    ['another origin', { origin: 'https://evil.test' }],
    ['a look-alike origin', { origin: 'https://docs.acme.test.evil.test' }],
    ['a sandboxed page', { origin: 'null' }],
    ['another window on the docs’ origin', { source: window as Window | null }],
    ['no window', { source: null }],
    ['another sender', { from: 'someone-else' }],
  ])('ignores %s', (_name, message) => {
    load();
    help().open();
    say('ready', message);
    expect(panel().dataset.state).toBe('loading');
    say('close', message);
    expect(panel().hidden).toBe(false);
  });

  it('ignores anything that isn’t one of its two messages', () => {
    load();
    help().open();
    for (const data of [null, 'ready', 7, [], { source: 'nibleaf-help' }, { source: 'nibleaf-help', type: 'eval', code: 'window.hacked = 1' }]) {
      window.dispatchEvent(new MessageEvent('message', { data, origin: 'https://docs.acme.test', source: frame().contentWindow }));
    }
    expect(panel().dataset.state).toBe('loading');
    expect(panel().hidden).toBe(false);
    expect('hacked' in window).toBe(false);
  });

  it('before anything is open', () => {
    load();
    expect(() => window.dispatchEvent(new MessageEvent('message', { data: { source: 'nibleaf-help', type: 'close' } }))).not.toThrow();
  });
});

describe('when the docs can’t be shown', () => {
  it('offers a link after a frame that loaded but never reported', () => {
    load();
    help().open({ path: '/guide#step' });
    frame().dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(4900);
    expect(docsLink().hidden).toBe(true);
    vi.advanceTimersByTime(200);
    expect(docsLink().hidden).toBe(false);
    expect(docsLink().href).toBe('https://docs.acme.test/guide?lang=en#step');
    expect(docsLink().target).toBe('_blank');
    expect(find('[role="status"]').textContent).toBe("Help couldn't open here.");
    // Slow rather than blocked: the docs still take over.
    say('ready');
    expect(docsLink().hidden).toBe(true);
  });

  it('offers a link when the frame never loads, and tries again next time', () => {
    load();
    help().open();
    const first = frame();
    vi.advanceTimersByTime(15_100);
    expect(panel().dataset.state).toBe('failed');
    help().close();
    help().open();
    expect(frame()).not.toBe(first);
  });

  const documentLoaded = () => frame().dispatchEvent(new Event('load'));
  /** The docs may report before or after their frame's own `load`. */
  const showsDocs = {
    before: () => {
      say('ready');
      documentLoaded();
    },
    after: () => {
      documentLoaded();
      say('ready');
    },
  };
  it.each(['before', 'after'] as const)('opens afresh once its frame went to a page that is refused (docs reported %s they loaded)', (order) => {
    load();
    help().open({ path: '/guide' });
    showsDocs[order]();
    const refused = frame();
    documentLoaded();
    expect(panel().dataset.state).toBe('loading');
    vi.advanceTimersByTime(5100);
    expect(docsLink().hidden).toBe(false);
    help().close();
    help().open({ path: '/guide' });
    expect(frame()).not.toBe(refused);
    showsDocs[order]();
    expect(panel().dataset.state).toBe('ready');
  });

  it.each(['before', 'after'] as const)('keeps its frame while other pages of the docs load in it (docs reported %s they loaded)', (order) => {
    load();
    help().open({ path: '/guide' });
    const first = frame();
    for (let page = 0; page < 3; page++) showsDocs[order]();
    vi.advanceTimersByTime(60_000);
    expect(panel().dataset.state).toBe('ready');
    help().close();
    help().open({ path: '/guide' });
    expect(frame()).toBe(first);
  });

  it('links to the docs in the reader’s language, without the panel’s own parameters', () => {
    load({ linkOnly: true });
    help().open({ path: '/guide#step', locale: 'ar' });
    expect(docsLink().href).toBe('https://docs.acme.test/guide?lang=ar#step');
    document.documentElement.lang = '';
    help().open({ path: '/guide' });
    expect(docsLink().href).toBe('https://docs.acme.test/guide');
  });

  it('only links to docs no website may frame, without trying', () => {
    load({ linkOnly: true });
    help().open({ path: '/guide' });
    expect(frame()).toBeNull();
    expect(docsLink().hidden).toBe(false);
    expect(docsLink().href).toBe('https://docs.acme.test/guide?lang=en');
    expect(find('[role="status"]').textContent).toBe('');
    vi.advanceTimersByTime(60_000);
    expect(panel().dataset.state).toBe('link');
  });
});

describe('the docs’ main address', () => {
  it('is the one framed and the one trusted', () => {
    load({ src: 'https://acme.nibleaf.test/embed.js', base: 'https://docs.acme.test' });
    help().open({ path: '/guide' });
    expect(frame().src).toBe('https://docs.acme.test/guide?embed=panel&lang=en');
    say('ready', { origin: 'https://acme.nibleaf.test' });
    expect(panel().dataset.state).toBe('loading');
    say('ready');
    expect(panel().dataset.state).toBe('ready');
  });
});

describe('keyboard and events', () => {
  it('moves focus in, closes on Escape and gives focus back', () => {
    load();
    launcher().focus();
    launcher().click();
    expect(shadow().activeElement).toBe(panel());
    panel().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel().hidden).toBe(true);
    expect(shadow().activeElement).toBe(launcher());
  });

  it('has a Tab stop on each side of the panel that sends focus back in', () => {
    load();
    help().open();
    const [before, after] = [panel().previousElementSibling, panel().nextElementSibling] as HTMLElement[];
    // Backwards to its last control, forwards to its beginning. Where they apply is CSS: see the browser test.
    before?.dispatchEvent(new FocusEvent('focus'));
    expect(shadow().activeElement).toBe(find('.close'));
    after?.dispatchEvent(new FocusEvent('focus'));
    expect(shadow().activeElement).toBe(panel());
  });

  it('tells the product when it opens and closes, and nothing more', () => {
    const seen: Array<[string, unknown]> = [];
    for (const name of ['open', 'close'])
      document.addEventListener(`nibleaf-help:${name}`, (event) => seen.push([name, (event as CustomEvent).detail]));
    load();
    help().open({ path: '/guide' });
    help().open({ path: '/guide' });
    find<HTMLButtonElement>('.close').click();
    help().close();
    expect(seen).toEqual([
      ['open', null],
      ['close', null],
    ]);
  });
});
