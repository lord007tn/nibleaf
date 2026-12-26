// Nibleaf's help panel, in a customer's own product (src/lib/help-panel-script.server.ts).
(() => {
  /** `text`: what the panel says, by language. `base`: the docs' main address,
   *  when it isn't this script's. `linkOnly`: the docs can't be framed at all. */
  const CONFIG = '__HELP_PANEL_CONFIG__';
  const script = document.currentScript;
  if (window.NibleafHelp) return;
  if (!script?.src) {
    console.error('Nibleaf Help: add embed.js with a plain <script src> tag.');
    return;
  }

  const MESSAGE_SOURCE = 'nibleaf-help';
  /** A browser doesn't say that it blocked a frame, so silence is the only sign. */
  const AFTER_LOAD_MS = 5000;
  const AFTER_OPEN_MS = 15_000;

  const docs = new URL(CONFIG.base ?? '.', script.src);
  const base = docs.href.replace(/[?#].*$/, '').replace(/\/+$/, '');
  let context = {};

  const localeOf = (options) => options.locale ?? context.locale ?? script.dataset.locale ?? document.documentElement.lang;
  const textFor = (locale) => {
    const wanted = String(locale ?? '')
      .replaceAll('_', '-')
      .toLowerCase();
    const codes = Object.keys(CONFIG.text);
    const code = codes.find((item) => item.toLowerCase() === wanted) ?? codes.find((item) => item.split('-')[0] === wanted.split('-')[0]) ?? 'en';
    return { code, ...CONFIG.text[code] };
  };

  /** The docs page to open. Anything that would leave the docs opens their home. */
  const pageUrl = (path) => {
    let url;
    try {
      url = new URL(`${base}/${String(path ?? '').replace(/^[\\/]+/, '')}`);
    } catch {
      return new URL(base);
    }
    if (url.origin !== docs.origin || !`${url.pathname}/`.startsWith(`${new URL(`${base}/`).pathname}`)) return new URL(base);
    url.search = '';
    return url;
  };
  const frameUrl = (path, locale) => {
    const url = pageUrl(path);
    url.searchParams.set('embed', 'panel');
    if (locale) url.searchParams.set('lang', locale);
    // The server can't see a fragment, and picks the same section in another language.
    if (url.hash.length > 1) {
      try {
        url.searchParams.set('section', decodeURIComponent(url.hash.slice(1)));
      } catch {
        url.hash = '';
      }
    }
    return url.href;
  };

  const element = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };

  const host = element('nibleaf-help');
  const shadow = host.attachShadow({ mode: 'open' });
  const styles = new CSSStyleSheet();
  styles.replaceSync(`
:host{all:initial}
*{box-sizing:border-box}
[hidden]{display:none!important}
.root{--surface:#fff;--text:#18181b;--muted:#52525b;--line:#d4d4d8;color-scheme:light dark;color:var(--text);font:500 14px/1.4 system-ui,sans-serif}
button,a{align-items:center;border:0;color:inherit;cursor:pointer;display:inline-flex;font:inherit;justify-content:center;min-height:44px;text-decoration:none}
:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
.launcher{background:var(--text);border-radius:22px;color:var(--surface);inset-block-end:20px;inset-inline-end:20px;padding:0 20px;position:fixed;z-index:2147483647}
.panel{background:var(--surface);border-inline-start:1px solid var(--line);inset-block:0;inset-inline-end:0;inline-size:420px;outline:0;position:fixed;z-index:2147483647;animation:open .16s ease-out}
.close{background:var(--surface);border-radius:22px;inline-size:44px;inset-block-start:6px;position:absolute;right:6px}
.panel[data-docs=rtl] .close{left:6px;right:auto}
.close::before{content:"";background:currentColor;block-size:18px;inline-size:18px;clip-path:polygon(0 8%,8% 0,50% 42%,92% 0,100% 8%,58% 50%,100% 92%,92% 100%,50% 58%,8% 100%,0 92%,42% 50%)}
.status{align-items:center;color:var(--muted);display:flex;flex-direction:column;gap:12px;inset:0;justify-content:center;padding:56px 24px;position:absolute;text-align:center}
.docs{background:var(--text);border-radius:8px;color:var(--surface);padding:0 16px}
iframe{block-size:100%;border:0;display:block;inline-size:100%;visibility:hidden}
.panel[data-state=ready] iframe{visibility:visible}
@keyframes open{from{opacity:0}}
.edge{display:none;position:fixed}
@media (max-width:640px){.panel{border:0;inline-size:100%}.root:has(.panel:not([hidden])) .edge{display:block}}
@media (prefers-color-scheme:dark){.root{--surface:#18181b;--text:#fafafa;--muted:#a1a1aa;--line:#3f3f46}}
@media (prefers-reduced-motion:reduce){.panel{animation:none}}
@media print{.root{display:none}}`);
  shadow.adoptedStyleSheets = [styles];

  const launcher = element('button', { class: 'launcher', type: 'button', 'aria-haspopup': 'dialog' });
  const closeButton = element('button', { class: 'close', type: 'button' });
  const message = element('span', { role: 'status' });
  const docsLink = element('a', { class: 'docs', target: '_blank', rel: 'noopener' });
  const status = element('div', { class: 'status' }, message, docsLink);
  const panel = element('div', { class: 'panel', role: 'dialog', tabindex: '-1', hidden: '' }, status, closeButton);
  /** A Tab stop beside a panel that covers the screen: it sends focus back in, not to the product behind. */
  const edge = (to) => {
    const stop = element('div', { class: 'edge', tabindex: '0' });
    stop.addEventListener('focus', () => to.focus());
    return stop;
  };
  const root = element('div', { class: 'root' }, launcher, edge(closeButton), panel, edge(panel));
  shadow.append(root);

  const hasLauncher = script.dataset.launcher !== 'none';
  let text;
  let frame;
  let frameSrc;
  let opener;
  let timer;
  /** The frame's `ready` messages less its `load`s: below 0, the page now in it is silent. */
  let reported;

  const localize = (options = {}) => {
    text = textFor(localeOf(options));
    const label = script.dataset.label || text.help;
    for (const node of [root, panel]) {
      node.lang = text.code;
      node.dir = text.rtl ? 'rtl' : 'ltr';
    }
    launcher.textContent = label;
    panel.setAttribute('aria-label', label);
    frame?.setAttribute('title', label);
    closeButton.setAttribute('aria-label', text.close);
    docsLink.textContent = text.docs;
  };
  /** `dir`: which way the docs read. Their header keeps its end free for the close button. */
  const show = (state, dir = text.rtl ? 'rtl' : 'ltr') => {
    clearTimeout(timer);
    panel.dataset.state = state;
    panel.dataset.docs = dir;
    status.hidden = state === 'ready';
    docsLink.hidden = state !== 'failed' && state !== 'link';
    message.textContent = text[state] ?? '';
  };
  const failAfter = (delay) => {
    clearTimeout(timer);
    timer = setTimeout(() => show('failed'), delay);
  };

  const load = (src) => {
    show('loading');
    frameSrc = src;
    reported = 0;
    // A new frame each time, so opening another page adds nothing to the product's history.
    frame?.remove();
    frame = element('iframe', {
      title: panel.getAttribute('aria-label'),
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox',
      referrerpolicy: 'strict-origin',
      allow: 'clipboard-write; fullscreen',
      src,
    });
    frame.addEventListener('load', () => {
      reported = Math.max(reported, 0) - 1;
      // A page the browser refused never reports.
      if (reported < 0 && panel.dataset.state === 'ready') show('loading');
      if (panel.dataset.state === 'loading') failAfter(AFTER_LOAD_MS);
    });
    panel.prepend(frame);
    failAfter(AFTER_OPEN_MS);
  };

  const emit = (type) => document.dispatchEvent(new CustomEvent(`nibleaf-help:${type}`));
  const open = (options = {}) => {
    const path = options.path ?? context.path ?? script.dataset.path;
    localize(options);
    const locale = localeOf(options);
    const src = frameUrl(path, locale);
    const link = pageUrl(path);
    if (locale) link.searchParams.set('lang', locale);
    docsLink.href = link.href;
    if (CONFIG.linkOnly) show('link');
    // The same page again keeps the reader's place, unless it never opened.
    else if (frameSrc !== src || panel.dataset.state === 'failed') load(src);
    if (!panel.hidden) return;
    opener = shadow.activeElement ?? document.activeElement;
    panel.hidden = false;
    launcher.hidden = true;
    panel.focus();
    emit('open');
  };
  const close = () => {
    if (panel.hidden) return;
    panel.hidden = true;
    launcher.hidden = !hasLauncher;
    if (opener?.isConnected) opener.focus();
    emit('close');
  };

  launcher.addEventListener('click', () => open());
  closeButton.addEventListener('click', close);
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const trigger = event.target instanceof Element ? event.target.closest('[data-nibleaf-help]') : null;
    if (!trigger) return;
    event.preventDefault();
    open({ path: trigger.dataset.nibleafHelp || undefined });
  });
  // Only this panel's own frame, still on the docs' origin, may show or hide it.
  window.addEventListener('message', (event) => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== docs.origin) return;
    if (event.data?.source !== MESSAGE_SOURCE) return;
    if (event.data.type === 'ready') {
      reported = Math.min(reported + 1, 1);
      show('ready', event.data.dir);
    } else if (event.data.type === 'close') close();
  });

  localize();
  launcher.hidden = !hasLauncher;
  // A single-page product can switch language without loading this script again.
  new MutationObserver(() => {
    if (panel.hidden) localize();
  }).observe(document.documentElement, { attributeFilter: ['lang'] });
  const mount = () => document.body.append(host);
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);

  window.NibleafHelp = {
    open,
    close,
    setContext: (next) => {
      context = { ...next };
    },
  };
})();
