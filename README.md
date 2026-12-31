<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/app/public/brand/nibleaf-logo-horizontal-ltr-reverse.svg" />
  <img src="apps/app/public/brand/nibleaf-logo-horizontal-ltr.svg" alt="Nibleaf" height="56" />
</picture>

### The open-source Mintlify alternative

Nibleaf is an open-source, self-hostable documentation platform — an alternative
to Mintlify and GitBook — with a rich-text editor over Markdown/MDX,
first-class Arabic/RTL support, custom domains, and a free cloud beta at
[nibleaf.com](https://nibleaf.com).

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/lord007tn/nibleaf?sort=semver&color=B96A3D)](https://github.com/lord007tn/nibleaf/releases)
[![CI](https://github.com/lord007tn/nibleaf/actions/workflows/ci.yml/badge.svg)](https://github.com/lord007tn/nibleaf/actions/workflows/ci.yml)
[![Docker image](https://github.com/lord007tn/nibleaf/actions/workflows/docker.yml/badge.svg)](https://github.com/lord007tn/nibleaf/pkgs/container/nibleaf)

[Homepage](https://nibleaf.com) · [Documentation](https://docs.nibleaf.com) · [Docs source](docs/README.md) · [Quick start](#-quick-start) · [Features](#-features) · [Self-host](https://docs.nibleaf.com/getting-started/self-hosted) · [Architecture](#️-architecture) · [Contributing](CONTRIBUTING.md)

<br />

<img src=".github/assets/landing.png" alt="The Nibleaf home page, with the headline “Docs that answer your customers” beside a docs site and an AI answer that lists its sources." width="840" />

</div>

---

## What is Nibleaf?

Nibleaf lets you write documentation in Markdown/MDX, organize it into a navigable tree,
and publish a fast, searchable, multilingual site — with versioned deploys, custom
domains, team roles per website, and analytics. Run it with the guided installer or Docker
Compose, or use the hosted beta. It's the docs platform you can operate end to end:
no per-seat pricing for the self-hosted edition, no proprietary content format, and
your content stays in your database.

- 🖋️ **Rich text _and_ Markdown, round-tripped** — write visually or in raw MDX; content is
  Markdown end-to-end, so you're never locked into a proprietary format.
- 🌍 **Multilingual & RTL-first** — 12 interface locale options (some strings still in English), arbitrary BCP-47 content
  languages, per-language page trees, and right-to-left layout.
- 📦 **Versioned publishing** — every publish is an immutable snapshot; the live site is
  always served from a READY deployment, so readers never see a half-written page.
- 🏠 **Self-hosted** — Docker Compose or Coolify, bring-your-own Postgres + S3-compatible
  storage. You control where data is stored; configured AI providers
  (OpenRouter/OpenAI) and external storage or email providers receive the data
  needed for those features.

## 📸 Screenshots

**The published docs site** — three-column layout, instant `⌘K` search, and a scroll-spy
table of contents:

<img src=".github/assets/docs-en.png" alt="A published docs site with the page list on the left, a guide with a code block and a tip in the middle, and the page outline on the right." width="840" />

**The editor** — one visual editor, with **Show formatting toolbar** and
**Edit as Markdown (advanced)** in the page's ⋯ menu, plus a preview action
that opens the saved draft in a separate tab, a drag-and-drop page tree, versions,
anchored comments, and a review of your changes before you publish:

<img src=".github/assets/editor.png" alt="The Nibleaf editor with the page tree on the left and an open page showing a code block, a tip with a commented sentence, and a table." width="840" />

## ✨ Features

Private customer documentation supports dedicated reader accounts, audience/page rules, and signed JWT/JWKS portal handoff. See [Private reader access](docs/private-reader-access.md) for integration, key rotation, caching, and recovery guidance.

- **Rich editor** — one visual editor, with **Show formatting toolbar** and **Edit as Markdown (advanced)**
  in the page's ⋯ menu, draft preview in a separate tab, a Notion-style
  block handle + slash menu, and a drag-and-drop, nestable page tree.
- **MDX components** — callouts, cards, steps, tabs, code groups, accordions,
  param/response fields, frames, tooltips, inline icons, KaTeX math, and Mermaid.
  Markdown ZIP export retains authored Markdown/MDX bodies, and Git sync preserves
  component source while serializing supported page metadata and normalizing leading
  blank lines. Visual editing supports the components in the
  [Markdown and MDX component reference](https://docs.nibleaf.com/use-nibleaf/markdown-mdx); custom components
  and expressions are retained as read-only source, with surrounding content editable.
  Static HTML and PDF use portable rendering with different component limits.
- **Versioned publishing** — immutable snapshots; atomic roll-forward; readers never see a
  half-written page.
- **Validated redirects** — [route-aware redirect graphs](docs/redirects.md) are flattened to
  canonical one-hop destinations and published atomically with the site snapshot.
- **OpenAPI + Scalar** — upload an OpenAPI 3.x JSON/YAML document, pull it from a public URL,
  or read it from the connected public GitHub/GitLab repository; published snapshots get an
  API Reference navigation section with schemas, generated code samples, and browser try-it.
- **Versions** — docs for different releases of your product: a new version starts as a copy,
  readers can switch between versions, and you can promote one into `main`.
- **Anchored comments** — Figma-style review comments pinned to the exact block.
- **Tenant-safe search** — built-in Orama full-text/fuzzy search remains the default and
  immediate rollback; source builds also support an optional Qdrant BM25+dense hybrid path, privacy-safe
  diagnostics, and opt-in grounded answers for English, Arabic, and mixed content. The hybrid
  path needs a Qdrant service, and embeddings and answers need an AI provider key.
- **Usage and entitlements** — provider-neutral usage events, ClickHouse rollups, explicit
  unknown states, and advisory limits without a payment or billing claim.
- **Project add-ons and integrations** — audited optional capabilities, consent controls,
  encrypted write-only project credentials, and clear project-versus-instance ownership.
- **Portable themes** — Harbor, Manuscript, and Signal can be exchanged as validated theme data
  or runnable Git repositories.
- **AI assistants over MCP** — ChatGPT, Claude, Claude Code, Cursor, and VS Code connect to one
  website by signing in or with an expiring personal key, read its docs and analytics, draft and
  translate pages, and publish only after a confirmed preview. Results link back to the dashboard
  for review. MCP is off by default (`MCP_ENABLED=false`) until an operator enables it; see the
  [AI assistant guide](https://docs.nibleaf.com/use-nibleaf/ai-assistants).
- **Multilingual & RTL** — 12 interface locale options (some strings still in English), arbitrary BCP-47 content languages,
  per-language page trees, RTL layout, `hreflang`, and localized dashboard / editor / site chrome.
- **Custom domains & subdomains** — guided DNS + verification, wildcard project subdomains,
  and host-based published-site routing.
- **SEO built in** — SSR, per-page canonical / Open Graph / Twitter / JSON-LD, sitemap,
  robots, `hreflang`, and `noindex` controls.
- **Teams** — an organization owns your websites. Its Owner and Admins can open every website;
  each Member gets the websites you choose, with a role on each (Admin / Editor / Viewer).
- **Analytics** — page views, unique visitors, top pages, top searches, plus device and
  language breakdowns.
- **Platform admin** — an internal operator panel for customers, sites, deployments, and roles.
- **Bring-your-own storage** — any S3-compatible store (maxio, Cloudflare R2, AWS S3,
  Backblaze B2).
- **Portable exports** — snapshot-consistent Markdown ZIP, print-ready PDF, and
  fully static HTML, plus timezone-aware archival schedules with retention and run history.

## 🚧 Not built yet

Honesty over marketing — if you need these today, Nibleaf isn't there yet:

- **SSO / SAML** — passwordless email OTP + Google OAuth only; no enterprise SSO.

Want one of these sooner? Open or upvote an issue —
[github.com/lord007tn/nibleaf/issues](https://github.com/lord007tn/nibleaf/issues).

## OpenAPI reference setup

Open a site's **Settings → API Reference**, choose a navigation label and path, then provide
one of these sources:

- upload or paste one JSON/YAML document (maximum 5 MB);
- a public HTTP(S) URL without embedded credentials; or
- a repository-relative file in the site's connected public GitHub/GitLab repository.

Nibleaf parses and validates OpenAPI 3.x before saving it. Validation errors identify the
first failing path in the settings toast. Public external `$ref` files are resolved and bundled
into the stored document: relative references work for URL and repository sources, while an
upload can use absolute public HTTP(S) references. The combined document is limited to 5 MB
and 20 external files; every fetch rejects credentials, private-network targets, unsafe
redirects, and DNS rebinding.

Publish the site after saving or refreshing a spec. The validated, self-contained document is
frozen into that immutable deployment, while the editable source configuration remains
available for later refreshes. Older deployments and rollbacks keep their own spec revision.
Repository-backed specs currently support the public GitHub and GitLab providers; generic
clone URLs can use the URL or upload option.

Scalar sends try-it requests directly from the reader's browser. Nibleaf does not provide a
request proxy, prefill credentials, persist authentication, or log request secrets. Your API
must allow the published documentation origin in its CORS policy. Never place live credentials
or private examples in a document you intend to publish.

## 🚀 Quick start

On a Linux `amd64` server with Docker Compose v2, run this in an SSH terminal. It
downloads the v0.2.1 installer, checks its SHA-256 hash and starts it:

```bash
( set -eu; d=$(mktemp -d); trap 'rm -rf "$d"' EXIT; curl -fsSLo "$d/nibleaf-install.sh" https://github.com/lord007tn/nibleaf/releases/download/v0.2.1/nibleaf-install.sh; actual=$(openssl dgst -sha256 "$d/nibleaf-install.sh"); actual=${actual##* }; [ "$actual" = "b653c9e51106ff0d6778ad65163ebbed08c57c5dbc7c2ac869a31e9c32778032" ] || { echo "Nibleaf installer checksum mismatch" >&2; exit 1; }; sh "$d/nibleaf-install.sh" )
```

The **[install page](https://docs.nibleaf.com/getting-started/self-hosted)** lists what to
prepare, the manual installation and how to check the result. Then follow the
**[production guide](https://docs.nibleaf.com/self-hosting/production)**, which has a
reverse proxy example.

Before you start:

- You need two public hostnames with HTTPS: one for the dashboard and one for storage.
- Configure Postmark or SMTP for email-code sign-in, or configure Google sign-in.
- On v0.2.1, image uploads fail with the bundled storage. See
  [troubleshooting](https://docs.nibleaf.com/self-hosting/troubleshooting#uploads-fail-in-the-browser).
- Use the Compose file and image from the same
  [release](https://github.com/lord007tn/nibleaf/releases/latest). Source `main` can
  contain release pins that are not yet published.

Database migrations run through the one-shot `migrate` service. Follow the
**[backup and upgrade guide](https://docs.nibleaf.com/self-hosting/backups-upgrades)**
and the target release's migration instructions before changing image versions;
do not re-run the installer to upgrade. The v0.1.2 to v0.2.1 transition requires
the [staged upgrade guide](https://docs.nibleaf.com/self-hosting/upgrade-v0-2).
Open **`$APP_URL/sign-up`** to create the
first account and starter workspace; production does not seed demo credentials.

For the repository backup script on Coolify, run from
`/data/coolify/services/<uuid>/`, set `COMPOSE_FILE` to the generated Compose
filename, and set `PGUSER` to the deployed `SERVICE_USER_POSTGRES` (also set
`PGDATABASE` if `POSTGRES_DB` is customized). Run `bash /path/to/nibleaf/scripts/backup.sh`
from that directory. The script checks the running server's storage endpoint;
external storage requires `BACKUP_STORAGE=external`, which creates a database-only
backup and leaves bucket backup to your provider tooling.

<details>
<summary><b>Build from source instead</b> (needs ~5–6 GB free RAM)</summary>

`docker-compose.yml` builds the whole monorepo in-container — the build needs
roughly **5–6 GB of free RAM** and will OOM small servers. Prefer the pull-based
quick start above unless you're modifying the code.

```bash
cp .env.example .env
sed -i "s/^BETTER_AUTH_SECRET=.*/BETTER_AUTH_SECRET=$(openssl rand -hex 32)/" .env
docker compose up -d --build
# → dashboard  http://localhost:4310   (open /sign-up to create your account)
# → API        http://localhost:4311/docs
# → sign-in codes http://localhost:8025 (bundled Mailpit)
```

The source stack uses `smtp://mailpit:1025` inside containers, independently of
the host-development `SMTP_URL` in `.env`. Set `SOURCE_SMTP_URL` to use an external
SMTP provider reachable from the containers. Configure a real email provider for
production; Mailpit captures messages locally and does not deliver them externally.

</details>

### Container operator commands after v0.2.1

Later images omit pnpm. Invoke the installed operator entrypoints directly:

```bash
docker compose exec -T server /app/docker-entrypoint.sh search-reindex-all
docker compose exec -T \
  -e QDRANT_PREVIOUS_COLLECTION=nibleaf_search_active_v1_1536 \
  -e QDRANT_SWITCH_TO=nibleaf_search_active_v2_3072 \
  server /app/docker-entrypoint.sh search-alias-switch
```

Reindexing queues each published site; wait for READY before switching a search
alias. Keep the previous collection for rollback. The published v0.2.1 image
still uses [its original pnpm commands](https://docs.nibleaf.com/releases/v0-2-1).

## 🐳 Deploy to production

- **Docker Compose (recommended)** — the quick start above *is* the production
  path; harden it with the **[production checklist](https://docs.nibleaf.com/self-hosting/production)**
  (secrets, reverse proxy + TLS, wildcard docs subdomains, backups, security checklist).
- **[Coolify](https://coolify.io)** — add a **Docker Compose** resource pointing
  at [`docker-compose.coolify.yml`](docker-compose.coolify.yml), assign domains
  to the `app` / `admin` / `maxio` services (Coolify auto-generates the
  `SERVICE_*` secrets), set `SITE_BASE_DOMAIN` + `CUSTOM_DOMAIN_CNAME_TARGET`,
  and deploy. Set `NIBLEAF_IMAGE_TAG` to an image tag published for the configuration
  you are deploying; check [the latest release](https://github.com/lord007tn/nibleaf/releases/latest)
  for released installation assets.
- **Nibleaf Cloud** — don't want to run servers? The hosted beta at
  [nibleaf.com](https://nibleaf.com) is free while in beta.

## 🏗️ Architecture

A [Turborepo](https://turbo.build) + [pnpm](https://pnpm.io) monorepo:

```
apps/
  app      Marketing + dashboard + docs TanStack Start + Query/Form   :4310
  server   API                          Hono + better-auth            :4311
  worker   Background jobs              BullMQ                         :4312
  admin    Platform admin panel        TanStack Start                 :4315
  email    Preview of the email templates  React Email                :4316
  custom-domain-edge  Cloudflare Worker that proxies customers' domains to the app
packages/
  database    Prisma schema + client (PostgreSQL)
  auth        better-auth (email OTP + Google OAuth + organizations)
  storage     S3-compatible object storage
  bullmq      Typed queues/workers (publish, search, email, analytics, export)
  search      Language-aware legacy + Qdrant hybrid retrieval contracts
  qdrant      Versioned collection, alias, and tenant-filtered SDK operations
  clickhouse  Optional analytics and usage facts/rollups
  usage       Provider-neutral events, periods, limits, and entitlement contracts
  validators  Shared Zod schemas — the server↔app contract
  shared      Constants, RBAC, ids, snapshot/site helpers
  design-system  Brand + shadcn/Base UI components
  logger      Pino
  cli         Command line: inspect and fetch a public site, test search on a docs folder
  email       Transactional email templates and rendering
  i18n        Interface message catalogs (12 locales) and translation helpers
  tsconfig    Shared TypeScript settings
```

**How publishing works** — the dashboard edits `Page` rows (the draft). Hitting **Publish**
creates a `Deployment` and enqueues a BullMQ job; the worker builds an immutable snapshot of
the doc tree and marks the deployment `READY`. The public site and its search index are
served from that snapshot — so readers never see a half-written page, and rolling forward is
atomic.

**How exports work** — the dashboard copies the latest `READY` deployment into an
immutable `ExportSnapshot`, then queues one background `ExportJob` for every selected
format. Artifacts are written under the project's prefix in the configured S3-compatible
bucket; the API returns five-minute presigned download URLs only after rechecking project
membership. Static archives contain their own CSS, navigation, search index, rewritten
links, and referenced published assets. Scheduled archives use IANA timezones and a
database-backed minute dispatcher, so retries are idempotent and daylight-saving changes
keep the requested wall-clock time.

PDF rendering requires Chromium. The project Docker image installs it automatically.
Source/non-Docker workers must install a Chromium-compatible browser and set
`EXPORT_CHROMIUM_PATH`. Export workers also need storage credentials and the `export`
queue in `WORKER_QUEUES` when an allowlist is used. Operators can tune
`EXPORT_CONCURRENCY`, `EXPORT_MAX_ACTIVE_PER_PROJECT`, `EXPORT_MAX_DAILY_PER_PROJECT`,
`EXPORT_MAX_PAGES`, `EXPORT_MAX_SNAPSHOT_BYTES`, `EXPORT_MAX_ASSET_BYTES`,
`EXPORT_MANUAL_RETENTION_DAYS`, and `EXPORT_DOWNLOAD_TTL_SECONDS`. The nightly cleanup
job deletes expired objects and database rows; storage lifecycle rules may be added as a
defense in depth, but must not delete objects earlier than Nibleaf retention.

**Same-origin auth** — the dashboard proxies `/api/**` to the server (via Nitro), so
better-auth session cookies stay first-party with no CORS dance.

## 🧰 Tech stack

TanStack Start · React 19 · Hono · better-auth · Prisma · PostgreSQL · BullMQ · Dragonfly ·
Orama · optional Qdrant and ClickHouse · shadcn/ui (Base UI) · Tailwind CSS v4 · Zod · Pino · tsdown · Vite · Biome.

> **Release boundary:** this README describes the source checkout; it does not establish
> which capabilities are available in a published image. Check [the latest release](https://github.com/lord007tn/nibleaf/releases/latest)
> for shipped features, installation assets, and supported architectures. Source `main`
> can move ahead of a release, so a source merge is not an image or deployment receipt.

## 💻 Local development

Prerequisites: **Node ≥ 26.13.0**, **pnpm 12.26.0**, **Docker**.

```bash
pnpm install
cp .env.example .env

# start development datastores and Mailpit (local email capture)
docker compose -f docker-compose.dev.yml up -d

# generate the client, create the schema, and seed a demo workspace
pnpm db:generate
pnpm db:deploy      # or: pnpm db:migrate  (creates a new migration)
pnpm db:seed

# load the root .env and run server + worker + app (include admin: append full)
node scripts/dev.mjs
```

| App        | URL                          |
| ---------- | ---------------------------- |
| Dashboard  | http://localhost:4310        |
| API + docs | http://localhost:4311/docs   |
| Worker ops | http://localhost:4312/jobs   |

Demo login (after `pnpm db:seed`): `demo@nibleaf.test`, using an email verification
code. The development stack includes Mailpit, a local SMTP capture service: keep
`SMTP_URL=smtp://127.0.0.1:1025` in the root `.env` and read the code at
http://localhost:8025. No external email provider is needed. The worker must be
running so sign-in can acknowledge successful delivery to Mailpit.

## 📜 Scripts

| Command           | Description                               |
| ----------------- | ----------------------------------------- |
| `node scripts/dev.mjs` | load root .env; server + worker + dashboard (watch mode) |
| `pnpm build`      | build every app and package               |
| `pnpm typecheck`  | type-check the whole workspace            |
| `pnpm test`       | run the unit test suites (Vitest)         |
| `pnpm lint`       | lint + format check (Biome)               |
| `pnpm db:migrate` | create + apply a Prisma migration (dev)   |
| `pnpm db:deploy`  | apply migrations (production)             |
| `pnpm db:seed`    | seed the demo workspace + published site  |
| `pnpm db:studio`  | open Prisma Studio                        |

## ⚙️ Configuration

All configuration is via environment variables — see
[`.env.production.example`](.env.production.example) (production, pull-based stack)
and [`.env.example`](.env.example) (local dev / source build). Storage is
S3-compatible, so swap **maxio** for Cloudflare R2, AWS S3, or Backblaze B2 by
changing the `STORAGE_*` variables. For production, set strong values for
`BETTER_AUTH_SECRET`, `POSTGRES_PASSWORD`, and `STORAGE_SECRET_ACCESS_KEY`, and
serve the apps behind a TLS-terminating reverse proxy. The
[configuration reference](https://docs.nibleaf.com/self-hosting/configuration)
documents every production setting.

When `NODE_ENV=production`, the container entrypoint refuses to start (`exit 1`) if
`BETTER_AUTH_SECRET` is empty or left at a known demo default — generate one with
`openssl rand -hex 32`. Current product boundaries are documented in
**[Known limitations](https://docs.nibleaf.com/reference/known-limitations)**.

## 💬 Support & community

- **Support guide** — [SUPPORT.md](SUPPORT.md)
- **Questions & ideas** — [GitHub Discussions](https://github.com/lord007tn/nibleaf/discussions)
- **Bugs** — [GitHub Issues](https://github.com/lord007tn/nibleaf/issues)
- **Email** — [support@nibleaf.com](mailto:support@nibleaf.com)
- **Security vulnerabilities** — privately, please: see [SECURITY.md](SECURITY.md)

## 🤝 Contributing

Contributions are welcome! See **[CONTRIBUTING.md](CONTRIBUTING.md)** to get set up,
**[GOVERNANCE.md](GOVERNANCE.md)** for how decisions are made, and open an issue to
discuss substantial changes first. Found a vulnerability? See **[SECURITY.md](SECURITY.md)**.

## 📄 License

Nibleaf is free software, licensed under the **GNU Affero General Public License v3.0 only**
(`AGPL-3.0-only`) — see [LICENSE](LICENSE) for the full text. Because the AGPL includes the
“network use” clause, if you run a modified version of Nibleaf as a network service you must
make your modified source available to its users. Contributions are accepted under the same
license. The “Nibleaf” name and logo are **not** covered by the AGPL — see
**[TRADEMARK.md](TRADEMARK.md)**.

<div align="center"><sub>Built with 🖋️ — <a href="https://nibleaf.com">nibleaf.com</a></sub></div>
