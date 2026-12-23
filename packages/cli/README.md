# @nibleaf/cli

Official command-line access to Nibleaf's public, agent-readable surface, and a search test for a local docs folder. The CLI does not accept or store credentials.

## Use it when

- an agent needs to discover a Nibleaf site's `llms.txt`, sitemap, or OpenAPI contract;
- a release check needs to prove a real 404 and cache-safe Markdown negotiation;
- a script needs the Markdown representation of a canonical public page;
- you want to see which pages Nibleaf's search finds in your docs before you move them.

## Install from source

The package is not published to npm yet, so `npx @nibleaf/cli` will not work. Build it from a clone of this repository (Node.js 26.13.0 and pnpm 12):

```bash
git clone https://github.com/lord007tn/nibleaf.git
cd nibleaf
pnpm install
pnpm --filter @nibleaf/i18n run setup
pnpm --filter @nibleaf/cli build
node packages/cli/dist/cli.mjs --help
```

## Commands

```bash
node packages/cli/dist/cli.mjs inspect https://nibleaf.com
node packages/cli/dist/cli.mjs inspect https://nibleaf.com --json
node packages/cli/dist/cli.mjs fetch https://nibleaf.com/developers
node packages/cli/dist/cli.mjs test ./docs --question "custom domain => product/custom-domains"
```

`inspect` checks the site root, `llms.txt`, `sitemap.xml`, `openapi.json`, `Accept: text/markdown`, `Vary: Accept`, and a deterministic nonexistent path. It exits non-zero when an essential check fails.

`fetch` requests `text/markdown` from the supplied canonical URL and writes the response body to stdout.

`test` runs the reader's keyword search on a local docs folder and prints the page, section and position each question lands on. It uses no network and saves nothing. Use `--questions <file>` for a file with one question per line. To name the page that should answer a question, add `=>` and its file path without the extension. The command exits with 0 when every named page is in the first three results (`--top` changes this), 1 when one is not, and 2 when the input could not be used. Run `test --help` for every option.

The supported API boundary is documented at [nibleaf.com/developers](https://nibleaf.com/developers). Dashboard browser-session routes are not a supported third-party write API.
