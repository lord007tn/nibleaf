// Real-browser check of the help panel: who may frame the docs, what the panel
// shows, and that a strict Content Security Policy in the product still works.
//
// Runs against a production build of the app (:4310) with the dependency-free
// public site mock standing in for the API (:4311). See README.md here.
//   node tests/integration/help-panel/browser.mjs [screenshotDir]
//
// It serves two small "products" itself: :4320 is an allowed website of the
// mock site `preview-help`, :4321 isn't.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { hostKey, withLocalOnlyBrowser } from '../lib/capture-env.mjs';

const APP = process.env.APP_URL ?? 'http://localhost:4310';
const screenshotDir = process.argv[2];
const ALLOWED = 'http://localhost:4320';
const REFUSED = 'http://localhost:4321';

const SITES = ['preview-help', 'preview-help-en', 'preview-help-ar', 'preview-harbor', 'preview-private'];
/** `/?lang=ar&site=preview-help-en`: a product page with the script tag from the settings page. */
const product = createServer((req, res) => {
  const { searchParams } = new URL(req.url ?? '/', ALLOWED);
  // Known values only: nothing from the address is written into the page.
  const lang = searchParams.get('lang') === 'ar' ? 'ar' : 'en';
  const script = `${APP}/sites/${SITES.find((site) => site === searchParams.get('site')) ?? SITES[0]}/embed.js`;
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    // The two directives the docs tell a product to add, and nothing inline.
    'content-security-policy': `default-src 'none'; script-src ${APP}; frame-src ${APP}`,
  });
  res.end(`<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><title>Product</title>
<h1>Product</h1><a href="/help" data-nibleaf-help="">Learn more</a>
<script src="${script}" defer></script></html>`);
});
const refused = createServer((req, res) => product.emit('request', req, res));
await Promise.all([new Promise((resolve) => product.listen(4320, resolve)), new Promise((resolve) => refused.listen(4321, resolve))]);

const failures = [];
try {
  await withLocalOnlyBrowser({ allowedHosts: [hostKey(APP), hostKey(ALLOWED), hostKey(REFUSED)] }, async ({ browser }) => {
    const open = async (url, options) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
      const page = await context.newPage();
      const violations = [];
      page.on('console', (message) => {
        if (message.type() === 'error') violations.push(message.text());
      });
      await page.goto(url);
      await page.locator('nibleaf-help .launcher').waitFor();
      return { context, page, violations };
    };
    const panel = (page) => page.locator('nibleaf-help [role="dialog"]');
    const docs = (page) => page.frameLocator('nibleaf-help iframe');
    const ready = (page) => page.locator('nibleaf-help [role="dialog"][data-state="ready"]').waitFor({ timeout: 30_000 });

    const scenario = async (name, run) => {
      try {
        await run();
        console.log(`ok   ${name}`);
      } catch (error) {
        failures.push(name);
        console.log(`FAIL ${name}: ${error.message}`);
      }
    };

    await scenario('an allowed website shows the docs, under a strict policy, and closes on Escape', async () => {
      const { context, page, violations } = await open(ALLOWED);
      await page.locator('nibleaf-help .launcher').click();
      await ready(page);
      await docs(page).locator('article h1').waitFor();
      assert.equal(await docs(page).locator('footer, [data-theme-region="sidebar"]').count(), 0);
      assert.deepEqual(violations, []);
      if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'help-panel-en.png') });
      await docs(page).locator('article h1').click();
      await page.keyboard.press('Escape');
      await panel(page).waitFor({ state: 'hidden' });
      await context.close();
    });

    await scenario('search opens a page inside the panel', async () => {
      const { context, page } = await open(ALLOWED);
      await page.locator('nibleaf-help .launcher').click();
      await ready(page);
      await docs(page).locator('header button').click();
      await docs(page).locator('[role="dialog"] input').waitFor();
      // Escape closes search first, not the panel around it.
      await page.keyboard.press('Escape');
      await docs(page).locator('[role="dialog"]').waitFor({ state: 'hidden' });
      assert.equal(await panel(page).isVisible(), true);
      await context.close();
    });

    await scenario('an Arabic product opens Arabic docs on the left, at a phone’s full width too', async () => {
      const { context, page } = await open(`${ALLOWED}/?lang=ar`);
      await page.locator('nibleaf-help .launcher').click();
      await ready(page);
      await docs(page).locator('html[dir="rtl"] article h1').waitFor();
      assert.equal((await panel(page).boundingBox())?.x, 0);
      if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'help-panel-ar.png') });
      await page.setViewportSize({ width: 390, height: 800 });
      assert.equal((await panel(page).boundingBox())?.width, 390);
      assert.equal(
        await docs(page)
          .locator('html')
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
        true,
        'scrolls sideways',
      );
      if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'help-panel-ar-phone.png') });
      await context.close();
    });

    await scenario('the close button never covers the docs’ name, whichever way each of them reads', async () => {
      for (const [lang, site, dir] of [
        ['ar', 'preview-help-en', 'ltr'],
        ['en', 'preview-help-ar', 'rtl'],
        ['en', 'preview-help-en', 'ltr'],
        ['ar', 'preview-help-ar', 'rtl'],
      ]) {
        const { context, page } = await open(`${ALLOWED}/?lang=${lang}&site=${site}`);
        await page.locator('nibleaf-help .launcher').click();
        await ready(page);
        await docs(page).locator(`header [dir="${dir}"], [dir="${dir}"] header`).first().waitFor();
        const close = await page.locator('nibleaf-help .close').boundingBox();
        assert.ok(close, 'no close button');
        for (const control of await docs(page).locator('header a, header button').all()) {
          const box = await control.boundingBox();
          assert.ok(
            box && (box.x + box.width <= close.x || close.x + close.width <= box.x),
            `${lang} product, ${site}: ${JSON.stringify(close)} covers ${JSON.stringify(box)}`,
          );
        }
        await context.close();
      }
    });

    await scenario('a product link to a section opens the docs at that section, in the reader’s language', async () => {
      for (const [lang, width] of [
        ['en', 1280],
        ['ar', 1280],
        ['en', 375],
        ['ar', 375],
      ]) {
        const { context, page } = await open(`${ALLOWED}/?lang=${lang}`, { viewport: { width, height: 800 } });
        await page.locator('[data-nibleaf-help]').evaluate((link) => {
          link.dataset.nibleafHelp = '/guides/authentication#common-questions';
        });
        await page.locator('[data-nibleaf-help]').click();
        await ready(page);
        await docs(page).locator('article h1').waitFor();
        // Long enough for the page to be drawn again from the top, which is how the section was lost.
        await page.waitForTimeout(1500);
        const { top, limit } = await docs(page)
          .locator('html')
          .evaluate(() => ({
            top: document.getElementById(decodeURIComponent(location.hash.slice(1)))?.getBoundingClientRect().top ?? null,
            limit: window.innerHeight / 2,
          }));
        assert.ok(top !== null && top >= 0 && top < limit, `${lang} at ${width}: the section is ${top} px down`);
        await context.close();
      }
    });

    await scenario('the close button never covers the search’s Cancel, which closes only the search', async () => {
      for (const [lang, width] of [
        ['en', 1280],
        ['ar', 1280],
        ['en', 375],
        ['ar', 375],
      ]) {
        const { context, page } = await open(`${ALLOWED}/?lang=${lang}`, { viewport: { width, height: 800 } });
        await page.locator('nibleaf-help .launcher').click();
        await ready(page);
        await docs(page).locator('header button').click();
        const cancel = docs(page).locator('[data-theme-surface="search"] button.sm\\:hidden');
        await cancel.waitFor();
        const [close, box] = [await page.locator('nibleaf-help .close').boundingBox(), await cancel.boundingBox()];
        assert.ok(
          close && box && (box.x + box.width <= close.x || close.x + close.width <= box.x),
          `${lang} at ${width}: ${JSON.stringify(close)} covers ${JSON.stringify(box)}`,
        );
        await cancel.click();
        await docs(page).locator('[role="dialog"]').waitFor({ state: 'hidden' });
        assert.equal(await panel(page).isVisible(), true);
        await context.close();
      }
    });

    await scenario('Tab stays in the panel while it covers a phone’s screen, and only then', async () => {
      const focused = (page) =>
        page.evaluate(() => {
          const inner = document.querySelector('nibleaf-help')?.shadowRoot?.activeElement;
          return inner ? inner.localName + (inner.className ? `.${inner.className}` : '') : (document.activeElement?.localName ?? null);
        });
      const { context, page } = await open(ALLOWED, { viewport: { width: 375, height: 800 } });
      await page.locator('nibleaf-help .launcher').click();
      await ready(page);
      await page.locator('nibleaf-help .close').focus();
      await page.keyboard.press('Tab');
      assert.equal(await focused(page), 'div.panel');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await focused(page), 'button.close');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(await focused(page), 'iframe');
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.locator('nibleaf-help .close').focus();
      await page.keyboard.press('Tab');
      assert.notEqual(await focused(page), 'div.panel');
      await page.setViewportSize({ width: 375, height: 800 });
      assert.equal(
        await page
          .locator('nibleaf-help .edge')
          .first()
          .evaluate((stop) => getComputedStyle(stop).display),
        'block',
      );
      await page.locator('nibleaf-help .close').click();
      assert.equal(
        await page
          .locator('nibleaf-help .edge')
          .first()
          .evaluate((stop) => getComputedStyle(stop).display),
        'none',
      );
      await context.close();
    });

    /** Follows a link in the open panel to an address the site redirects. */
    const followRule = (page, rule) =>
      docs(page)
        .locator('article')
        .evaluate((article, href) => {
          const link = document.createElement('a');
          link.href = href;
          article.append(link);
          link.click();
        }, `/sites/preview-help/${rule}`);

    await scenario('a redirect rule can’t bring sign-in, the dashboard or another site into the panel', async () => {
      for (const rule of ['to-sign-in', 'to-app', 'to-other-site']) {
        const { context, page } = await open(ALLOWED);
        await page.locator('nibleaf-help .launcher').click();
        await ready(page);
        await followRule(page, rule);
        // The browser asks for the page, and refuses to show it: an error page takes the frame.
        const deadline = Date.now() + 20_000;
        const refusedFrame = () => page.frames().some((frame) => frame.url().startsWith('chrome-error:'));
        while (!refusedFrame() && Date.now() < deadline) await page.waitForTimeout(100);
        assert.ok(refusedFrame(), `${rule} left the frame at ${page.frames().map((frame) => frame.url())}`);
        // The panel gives up on that page, offers a link, and opens the docs afresh the next time.
        await page.locator('nibleaf-help [role="dialog"][data-state="failed"]').waitFor({ timeout: 10_000 });
        await page.locator('nibleaf-help .close').click();
        await page.locator('nibleaf-help .launcher').click();
        await ready(page);
        await docs(page).locator('article h1').waitFor();
        await context.close();
      }
    });

    await scenario('a redirect rule to the docs’ own full address stays in the panel', async () => {
      const { context, page } = await open(ALLOWED);
      await page.locator('nibleaf-help .launcher').click();
      await ready(page);
      await followRule(page, 'to-own-site');
      const frame = page.frames().find((candidate) => candidate.parentFrame());
      await frame.waitForURL(`${APP}/sites/preview-help/getting-started/quickstart?embed=panel`, { timeout: 20_000 });
      await ready(page);
      await docs(page).locator('article h1').waitFor();
      // Longer than a page that never reports is given.
      await page.waitForTimeout(6000);
      assert.equal(await panel(page).getAttribute('data-state'), 'ready');
      await context.close();
    });

    // The root route's guard (lib/help-panel-guard.ts), without a redirect rule's
    // own document load to help it. Each way runs twice on the same build: as
    // built, and with the guard switched off in the frame, where the other page
    // must appear. So a pass can't come from steps that never reach that page.
    const SIGN_IN = { href: '/sign-in', shows: 'input[type="email"]' };
    const DASHBOARD = { href: '/app', shows: SIGN_IN.shows }; // Signed out, the dashboard itself leads to sign-in.
    const OTHER_SITE = { href: '/sites/preview-harbor', shows: '[data-theme-region="sidebar"]' }; // The panel has none.

    /** A product page with its panel open, the panel's frame, and what that frame asks the server for from now on. */
    const openPanel = async () => {
      const { context, page } = await open(ALLOWED);
      await page.locator('nibleaf-help .launcher').click();
      await ready(page);
      await docs(page).locator('article h1').waitFor();
      const frame = page.frames().find((candidate) => candidate.parentFrame());
      assert.ok(frame, 'no frame');
      const documents = [];
      const failed = [];
      const isFrameDocument = (request) => request.isNavigationRequest() && request.frame() === frame;
      page.on('request', (request) => isFrameDocument(request) && documents.push(new URL(request.url()).pathname));
      page.on('requestfailed', (request) => isFrameDocument(request) && failed.push(request.failure()?.errorText));
      // Lost as soon as the frame loads another document.
      const site = await frame.evaluate(() => {
        window.panelDocument = true;
        return window.__TSR_ROUTER__.options.context.panelSite;
      });
      assert.equal(site, 'preview-help', 'the document doesn’t know whose panel it is');
      return { context, page, frame, documents, failed };
    };
    const settled = (frame) => frame.waitForFunction(() => window.__TSR_ROUTER__.state.status === 'idle');

    const staysOut = async (way, { href, shows }, go) => {
      const guarded = await openPanel();
      await go(guarded.frame, href);
      const deadline = Date.now() + 20_000;
      const refusedFrame = () => guarded.frame.url().startsWith('chrome-error:') && guarded.failed.length > 0;
      while (!refusedFrame() && Date.now() < deadline) await guarded.page.waitForTimeout(100);
      const outcome = `${way} ${href}: frame at ${guarded.frame.url()}, asked for ${guarded.documents}, failed with ${guarded.failed}`;
      assert.ok(refusedFrame(), outcome);
      assert.equal(guarded.documents[0], href, outcome);
      // Refused by the page's own headers, not by a server that is down.
      assert.deepEqual(guarded.failed, ['net::ERR_BLOCKED_BY_RESPONSE'], outcome);
      await guarded.context.close();

      const unguarded = await openPanel();
      await unguarded.frame.evaluate(() => {
        window.__TSR_ROUTER__.options.context.panelSite = undefined;
      });
      await go(unguarded.frame, href);
      await unguarded.frame
        .locator(shows)
        .first()
        .waitFor({ state: 'attached', timeout: 20_000 })
        .catch(() => assert.fail(`${way} ${href}, guard off: never appeared, frame at ${unguarded.frame.url()}`));
      assert.equal(await unguarded.frame.evaluate(() => window.panelDocument), true, `${way} ${href}, guard off: loaded a document`);
      assert.deepEqual(unguarded.documents, [], `${way} ${href}, guard off`);
      await unguarded.context.close();
    };

    await scenario('a history entry written for sign-in loads as a document, and is refused', async () => {
      await staysOut('pushState', SIGN_IN, (frame, href) => frame.evaluate((to) => history.pushState({}, '', to), href));
      // The browser's own pushState, which the router doesn't hear, then popstate.
      await staysOut('pushState and popstate', SIGN_IN, (frame, href) =>
        frame.evaluate((to) => {
          History.prototype.pushState.call(history, {}, '', to);
          window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        }, href),
      );
    });

    await scenario('Back to the dashboard or another site loads as a document, and is refused', async () => {
      for (const target of [DASHBOARD, OTHER_SITE]) {
        await staysOut('Back to', target, async (frame, href) => {
          // The other page's entry, unheard by the router, then the panel's page again on top of it.
          await frame.evaluate((to) => {
            const own = location.href;
            const index = history.state?.__TSR_index ?? 0;
            History.prototype.pushState.call(history, { __TSR_index: index + 1, __TSR_key: 'other', key: 'other' }, '', to);
            history.pushState({ __TSR_index: index + 2, __TSR_key: 'own', key: 'own' }, '', own);
          }, href);
          await settled(frame);
          await frame.locator('article h1').waitFor();
          await frame.evaluate(() => history.back());
        });
      }
    });

    await scenario('sign-in or another site, preloaded and then opened, loads as a document, and is refused', async () => {
      for (const target of [SIGN_IN, OTHER_SITE]) {
        await staysOut('preload, then open', target, async (frame, href) => {
          // No `embed`: the router would otherwise carry the panel's own over.
          const preloaded = await frame.evaluate(async (to) => {
            const matches = await window.__TSR_ROUTER__.preloadRoute({ to, search: { embed: undefined } });
            return matches?.at(-1)?.pathname ?? null;
          }, href);
          assert.ok(preloaded?.startsWith(href), `preloaded ${preloaded}, not ${href}`);
          // Preloading alone changes nothing in the panel.
          assert.equal(await frame.evaluate(() => window.panelDocument), true);
          assert.equal(await frame.locator('article h1').isVisible(), true);
          await frame.evaluate((to) => {
            void window.__TSR_ROUTER__.navigate({ to, search: { embed: undefined } });
          }, href);
        });
      }
    });

    await scenario('the panel’s own pages still open inside it, by link, Back and history entry', async () => {
      const { context, page, frame, documents } = await openPanel();
      const heading = frame.locator('article h1');
      const first = await heading.innerText();
      const shows = async (expected) => {
        const deadline = Date.now() + 20_000;
        const matches = async () => (await heading.count()) === 1 && ((await heading.innerText()) === first) === (expected === 'first');
        while (!(await matches()) && Date.now() < deadline) await page.waitForTimeout(100);
        assert.ok(await matches(), `not the ${expected} page: ${frame.url()}`);
        const { pathname, searchParams } = new URL(frame.url());
        assert.match(pathname, /^\/sites\/preview-help(\/|$)/);
        assert.equal(searchParams.get('embed'), 'panel');
      };
      await frame.locator('a[rel="next"]').click();
      await shows('next');
      const next = frame.url();
      await frame.evaluate(() => history.back());
      await shows('first');
      await frame.evaluate((to) => history.pushState({}, '', to), next);
      await shows('next');
      assert.equal(await frame.evaluate(() => window.panelDocument), true, 'loaded another document');
      assert.deepEqual(documents, []);
      assert.equal(await panel(page).getAttribute('data-state'), 'ready');
      await context.close();
    });

    await scenario('a website nobody listed gets a link, never the docs', async () => {
      const { context, page } = await open(REFUSED);
      await page.locator('nibleaf-help .launcher').click();
      await page.locator('nibleaf-help .docs').waitFor({ timeout: 20_000 });
      assert.equal(await panel(page).getAttribute('data-state'), 'failed');
      assert.equal(await docs(page).locator('article').count(), 0);
      if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'help-panel-blocked.png') });
      await context.close();
    });

    await scenario('a site without the add-on, and a private one, offer the link at once and load no frame', async () => {
      for (const site of ['preview-harbor', 'preview-private']) {
        const { context, page } = await open(`${ALLOWED}/?site=${site}`);
        await page.locator('nibleaf-help .launcher').click();
        await page.locator('nibleaf-help .docs').waitFor({ timeout: 1000 });
        assert.equal(await page.locator('nibleaf-help iframe').count(), 0);
        await context.close();
      }
    });
  });
} finally {
  product.close();
  refused.close();
}
if (failures.length > 0) process.exitCode = 1;
