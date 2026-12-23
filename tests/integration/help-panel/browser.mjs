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

    await scenario('a redirect rule can’t bring sign-in, the dashboard or another site into the panel', async () => {
      for (const rule of ['to-sign-in', 'to-app', 'to-other-site']) {
        const { context, page } = await open(ALLOWED);
        await page.locator('nibleaf-help .launcher').click();
        await ready(page);
        await docs(page)
          .locator('article')
          .evaluate((article, href) => {
            const link = document.createElement('a');
            link.href = href;
            article.append(link);
            link.click();
          }, `/sites/preview-help/${rule}`);
        // The browser asks for the page, and refuses to show it: an error page takes the frame.
        const deadline = Date.now() + 20_000;
        const refusedFrame = () => page.frames().some((frame) => frame.url().startsWith('chrome-error:'));
        while (!refusedFrame() && Date.now() < deadline) await page.waitForTimeout(100);
        assert.ok(refusedFrame(), `${rule} left the frame at ${page.frames().map((frame) => frame.url())}`);
        await context.close();
      }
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
