# Help panel (real browser)

Checks in Chromium what unit tests can't: that the browser itself lets an
allowed website frame the panel and refuses every other one, that the script
works under the Content Security Policy our docs tell a product to use, and that
the panel opens in Arabic on the correct side.

It also checks the guard that keeps a panel to its own site when the router
changes pages (history entries, Back, a preloaded page). Each way runs twice on
the same build: as built, where the browser must refuse the page, and with the
guard switched off in the frame, where the page must appear.

The script serves two small product pages: `localhost:4320`, which the mock site
`preview-help` allows, and `localhost:4321`, which it doesn't.

It needs a production build of the app and the dependency-free public site mock.
No database or real API is involved.

```sh
pnpm turbo run build --filter=@nibleaf/app
node scripts/site-preview-mock.mjs --port 4311 &
(cd apps/app && PORT=4310 node .output/server/index.mjs) &
pnpm test:help-panel:browser [screenshotDir]
# stop both servers afterwards
```
