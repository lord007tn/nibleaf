# Changelog

A source change can precede publication. Check the [latest release](https://github.com/lord007tn/nibleaf/releases/latest)
for downloadable self-host assets.

## Unreleased

- Links in HTML and PDF exports now open the included page, even when written with a file name. Other site links open the public address when available or appear as plain text.

- Relative links to `.md`, `.mdx` and `.html` files now open the page and jump to any linked heading, while an address that starts with `/` and ends in `.md` still opens the Markdown copy.

- After you publish, links written with a file name such as `./errors.md` on a Git folder’s landing page now open pages in that folder. Links back to `./index.md` or `./index.mdx` open the landing page.
- When a one-way Git import replaces a page, History now keeps the previous text and settings within the usual size limit.
- Git sync now puts a folder's pages under its `index.md` or `index.mdx` landing page. On the first pull, an imported folder can take the address of an untouched starter introduction. Existing page addresses stay the same.
- Git sync saves History and file records in batches to reduce timeouts when many files change together.
- When the search or embedding provider cannot be reached for a few minutes after you publish, indexing now keeps trying for about eight minutes, so search and Ask AI catch up without another publish.
- When you change the repository, branches or content folder during a Git sync, the earlier sync can no longer overwrite the new connection's commits or status.
- In Git settings, you can select up to 200 conflicting files in one sync, review each change, and keep the Git or Nibleaf version for all selected files. Review deletions and custom edits separately. If the sync fails to start after you save, choose Retry sync.
- After Shift+Enter, the editor keeps literal text inside inline components, lists and quotes, and avoids turning escaped pipes or callout markers into blocks.
- After you reconnect a repository with an open pull request, Git sync asks which version to keep when your draft and the base branch differ.
- After you reconnect a repository with an open pull request, Git sync keeps pages you deleted or renamed out of the old location when the base file is unchanged. If the deletion is uncertain or your draft differs from the base file, you can choose which version to keep.
- When Git sync skips an oversized file after a page rename, it now removes the temporary folder if it has no children left.
- When a pull request changes during a Git sync, the next sync now picks up the later edit and refreshes the preview.
- When a GitBook or Mintlify import replaces your draft, you can now restore a group's previous title and settings from History if the new group has the same address and language.
- History now shows a loading indicator as soon as it opens. Group revisions no longer say “Autosave”. Restore messages in French, Spanish and Brazilian Portuguese now work for both pages and groups.
- Git sync now saves page settings in History when a page becomes a folder and lists deletions received during a push.
- Fixed a Git sync failure when reconnecting or disconnecting a repository during a sync. A new pull request on the same branch remembers unchanged files even if the previous pull request closes during the push.
- Git sync now saves branch changes in batches of up to 500 files.
- To keep large pastes responsive, the editor detects the language automatically only in code blocks up to about 1,000 characters. Choose a language to highlight a longer block.
- When you promote a version, its Trash entries keep their original expiry dates on main. The newest revisions that fit move into each main page’s History. The promotion result tells you how many pages had revisions left behind.
- To keep large pastes responsive, the editor detects the language automatically only in code blocks up to about 1,000 characters. For longer blocks, choose the language yourself.
- The editor pauses syntax highlighting in C, C++, C# and Arduino blocks longer than about 4,000 characters to keep typing responsive. Colors return when you shorten the block.
- Promoting a version now saves the text it replaces on main in each page’s History. The promotion result lists any pages whose earlier text was too large to save. Pages removed from main during promotion go to Trash, where you can restore them for 30 days.
- The banner settings now explain that a closed banner stays hidden in the reader’s browser until its message changes.
- You can now open a new Git pull request on a branch you used before. Pull requests from forks and other base branches keep their own preview links.
- Git sync now distinguishes GitHub rate limits from permission errors and gives steps for fixing file and repository problems.
- The first edit after you promote a version now saves the promoted text in History even if you edited the same page on main moments earlier.
- Git sync now keeps a page's comments, History and reader access when you rename its file without changing its contents. The page's text and address must be unchanged in Nibleaf, and the file must be nonempty and unique in the repository's content folder.
- Git sync now recognizes a renamed file inside a section that was imported from Git and reuses an address freed in the same sync.
- Restoring a version during a Git push import now skips automatic publishing for that push. The imported changes stay in drafts.
- Git sync now asks you to resolve a conflict when a page awaiting review in a pull request is changed or deleted on the base branch. A page deleted on the base branch stays in Trash when you push to a pull request branch that did not change it.
- The admin panel now offers Reload after an update or a failed page load, so an open form stays in place until you choose to reload.
- You can now compare and restore group titles, descriptions and settings in History without moving the pages inside the group.
- If a draft changes while you restore a page or group, History now tells you nothing was restored and shows the latest changes for review.
- History now lines up the − and + signs on the right in Arabic and Urdu and on the left in English, even when the text uses another language.
- Reopening History right after a save or restore now shows the latest saved revision.
- Replacing a draft from GitBook or Mintlify now moves removed pages and groups to Trash, where you can restore them for 30 days.
- Making a site private now requires sign-in immediately on every Nibleaf server. The confirmation explains how long browsers and CDNs may still show previously cached pages and files.
- The site banner settings now use the word for closing in Bengali, Chinese, French, German, Hindi, Portuguese, Russian, Spanish and Urdu. So does the banner's close button in French, Hindi, Portuguese, Spanish and Urdu.
- Import warnings, GitBook previews and one-way Git errors now hide credentials and query strings from source links.
- One-way Git imports prioritize files linked to existing pages. Git settings show how many listed Markdown files exceeded the 500-file limit and warn when the repository file list is incomplete.
- The button to hide suggestions on Overview and Start here now uses clearer wording in Bengali, French, German, Russian and Urdu. Editor hints now match the translated menu labels for Appearance and Search.
- When Nibleaf updates, open dashboard tabs now offer to reload so you can save your work first.
- Ask AI no longer refuses longer answers just because of their size. If an answer gets cut off, you can still read the complete parts that pass the source checks.
- Ask AI now uses the current article as soon as the dialog opens, including when a translation is missing. When search finds only one or two sections of another page, Ask AI can read more of that page for context.
- Compare five Wiki.js alternatives in English and Arabic and learn how to move Markdown pages to Nibleaf.
- Ghost imports now report cards hidden by unrecognized web audience settings and keep them out of plain-text fallback. In Lexical posts, bold formatting no longer spreads to the next italic word.
- Typing in large code blocks with many highlighted words is faster. Syntax highlighting is unchanged.
- Existing pages now show text indented inside tabs, cards and other Markdown components as text in the reader, editor and exports. To keep code as code after upgrading, put it in a fenced code block.
- The GitBook, Mintlify and ReadMe alternatives pages now compare five tools side by side in English and Arabic. Each page explains how to move your documentation to Nibleaf.
- On pages over 64 KiB without link definitions, editing words in one standalone component up to 1 KiB can now preserve the Markdown around it.
- Mintlify imports now save languages and versions together with pages, respect `.mintignore`, and report navigation replacement only when it happened.
- Verifying an email address a second time now takes you to log in. Your invitation or original destination is preserved.
- On pages up to 64 KiB, editing a heading, quote, table cell or fenced code block in a tab can now leave samples in other tabs intact.
- An unclosed standalone `File` row no longer hides the next file in a file tree or the content after an isolated row.
- Pages with inputs, sources or tracks inside SVG or MathML now render and keep the text that follows those elements.
- The blog now covers self-hosted v0.3.0 and the upgrade from v0.2.1 in English and Arabic.
- On pages up to 64 KiB, formatting text or splitting and joining paragraphs and list items in notes, steps or tabs can now leave nearby samples intact.
- On pages up to 64 KiB, typing in a formatted paragraph separated from a note or tab by a blank line can now leave the component intact. Pages with front matter, definitions, footnotes or adjacent blocks still use the usual save process for these separate edits.
- Names such as AT&T and R&D now keep their final letters at the end of raw HTML blocks.
- The Markdown copy of a page (`/guide.md`, or the page requested as Markdown) now names the page as its canonical address in the `Link` header, so search engines file the copy under the page instead of treating it as a second page.
- **Self-hosting:** links and redirects take only `http` or `https` from the proxy's `X-Forwarded-Proto` header, and use the first entry when a chain of proxies sends a list such as `https, http`.
- Messages about redirect problems, and the redirects guide, now name the page where it is: **Settings → Redirects**, in every dashboard language. The Mintlify import warning about skipped logos and favicons now names **Settings → Appearance → Branding**.
- **Self-hosting:** the backup commands in the guide no longer leave your terminal set to close on the next error. They end with `Backup complete. STAMP=…`, and the backup is complete only when this line appears (#1093). The guide also says how to start the admin panel again after a backup (#1306).
- **Self-hosting:** the backup guide now has a check for Coolify backups. It restores the database into a temporary container, but does not start the application (#1094).

## v0.3.0

### Highlights

One organization can now manage several documentation sites, each with its own team.
Writers can restore earlier drafts, review translations and publish a proposed change to a single page.
If you run v0.2.1, follow the [upgrade guide](https://docs.nibleaf.com/self-hosting/upgrade-v0-3) before starting v0.3.0.

### Upgrade actions

- **Upgrade from v0.2.1 in one step.** Follow the [backup and upgrade guide](https://docs.nibleaf.com/self-hosting/backups-upgrades).
  If you build from source, run `export COMPOSE_FILE=docker-compose.yml`
  in the deployment shell and stop writers with `docker compose stop app server worker`.
  Back up Postgres, object storage, configuration and keys together, plus
  ClickHouse if enabled. Test the restore in isolation and verify the records.
  To capture writes made during the test, pause all writes and take a final
  backup immediately before upgrading. For this final backup, skip
  `docker compose up -d` at the end of the backup instructions. Keep
  writers stopped until you start the new version.
- **Stop the old application before starting v0.3.0.** With the
  production Compose file, run `docker compose pull`, then
  `docker compose --profile admin stop app admin server worker`. Confirm the
  services processing publish jobs (workers) have stopped before running
  `docker compose up -d` or `docker compose --profile admin up -d` with the admin panel.
  For source builds, use the v0.3.0 source tree and skip the guide’s production
  file download. Run `docker compose build`,
  `docker compose stop app server worker`, then `docker compose up -d`.
  An old worker can publish later edits instead
  of the reviewed pages. The new worker refuses manual publishes queued on
  v0.2.1. Review and submit those again. Verify live pages before resuming
  writes (#1084).
- **Returning to v0.2.1 requires a restore.** This upgrade runs 30 database
  migrations. Stop all writes and restore the final pre-upgrade backup before
  starting v0.2.1. Never run it against the migrated database. Restoring the
  backup loses all changes made after it was taken.
- **Reload open Add-ons and Publish tabs.** Enable the help panel only once
  you are sure you will stay on v0.3.0 (#1065).
- **Changing the AI search embedding model?** Set a new
  `QDRANT_COLLECTION_VERSION` even if the dimensions stay the same. Sites
  using their own AI key must save their connection again. Rebuild and verify
  the new index before switching traffic. Otherwise unchanged pages can keep
  embeddings from the old model (#1100).
- **After upgrading, also check these changes.** Run search commands through
  `/app/docker-entrypoint.sh`. If a site shares an organization with other sites
  and reads its API reference from a repository, refresh the source, check it
  and publish again. Do not merge an open Nibleaf pull request that deletes
  docs you never imported. Select **Sync latest changes** and commit again.
  On sites with groups, check the sidebar order, home page and previous and
  next links. They can change without a new publish.
- **Check `TRUSTED_PROXY_HOPS` if requests pass through multiple proxies.**
  Count every address after the visitor in `X-Forwarded-For`, including private
  addresses. v0.2.1 skipped trailing private addresses. Set the same value
  on the app and API. See [how to count them](https://docs.nibleaf.com/self-hosting/troubleshooting#readers-see-too-many-requests).
- **Check existing sample sites.** The search exclusion below also applies to
  untouched samples with a recorded automatic first publish and no verified
  domain. Older sites without that record can still appear in search.
- **Check [unfinished imports](https://docs.nibleaf.com/self-hosting/troubleshooting)**
  left by v0.2.1 before publishing. These versions can still go live.
- **Check pending exports.** HTML and PDF use the reader settings in effect
  when you request the export. Jobs queued before upgrading use the settings
  saved with the published version.
- **Review access.** Check organization owners, site roles, pending invitations
  and join links. The migration flags organizations without an owner for repair
  and can cancel invitations or revoke links that cannot be assigned to a site.
- **Set your contact details.**
  Until you set `SUPPORT_EMAIL`,
  suspended accounts, new sign-in emails and publishing errors for sites taken
  down by moderators no longer name an address. If neither `ABUSE_EMAIL` nor
  `SUPPORT_EMAIL` is set, the published footer no longer shows **Report abuse**. Set `TERMS_URL` and `PRIVACY_URL` to link
  to your own HTTPS pages at sign-in and sign-up.
- **Check analytics and uploads.** Keep your private `ANALYTICS_HASH_SALT`.
  Check existing and newly uploaded files after publishing. Follow the file checks in the upgrade guide.
- **Check your proxy.** The app, admin and API now read forwarding headers only from trusted proxies. By default they trust loopback, private, link-local, unique-local and carrier-grade NAT addresses. An invalid entry in `TRUSTED_PROXY_ADDRESSES` stops startup. If your proxy or CDN connects to Nibleaf from a public address, set `TRUSTED_PROXY_ADDRESSES` to its addresses or CIDR ranges on each receiving service. Until you list the proxy in `TRUSTED_PROXY_ADDRESSES`, the service ignores the forwarded client address, host and scheme. Visitors then share one rate limit, and redirects and links may use `http://`. If the app or admin connects to the API from a public address, add its outgoing address to `TRUSTED_PROXY_ADDRESSES` on the API. Look for a one-time warning naming this setting or readers seeing “Too many requests”.

- **Source Compose upgrade.** The source `docker-compose.yml` publishes the app and API ports only on `127.0.0.1`. If you access either port from another machine or your proxy runs on another host or a separate container network, change that port’s binding in `docker-compose.yml` to a reachable address. Adding a different host IP under `ports` in a standard override file adds a second binding and keeps the original. Port bindings for production, installer and Coolify deployments are unchanged.
- From v0.1.2, [reach v0.2.1 in stages](https://docs.nibleaf.com/self-hosting/upgrade-v0-2) first.

See [known limitations](https://docs.nibleaf.com/reference/known-limitations) and [how new sample sites appear in search](https://github.com/lord007tn/nibleaf/blob/v0.3.0/CHANGELOG.md#getting-started).

### Organizations and reader access

- Switch between organizations and manage members, site permissions, invitations
  and join links from People. Give a colleague Viewer access to read a site without
  editing its drafts.
- Readers and team members can sign in to a private site by email code. You can
  allow email domains or accept requests for access. Signed-in readers can get
  Markdown and `llms.txt` for the pages they can read.
- Colleagues sharing an office connection can sign up together. Sign-in codes have separate limits per email address and per network.
- Admins can choose audiences by name, unlink a conflicting portal ID in **Test JWT**, and see which invitations were not delivered.
- Concurrent first portal sign-ins for the same reader now share one reader record.
- A portal sign-in that changes a reader's subject or email now ends that reader's earlier invitation links and sessions.

### Getting started

New accounts get sample pages in their signup language. The sample site stays
public but asks search engines to skip it until you change the pages, verify
a custom domain or publish a new version. Imports now recognize the untouched
first sample page in every signup language.

The dashboard adds Bengali, Brazilian Portuguese, French, German, Hindi,
Indonesian, Russian, Simplified Chinese, Spanish and Urdu. Appearance previews
unsaved changes. Settings warn about changes in another tab and keep unsaved edits.

### Editor

- Search the page tree, move pages between languages and use the page menu to
  duplicate, hide or move a page. Check incoming links before deleting it.
  Undo a deletion or restore the page and its history from Trash within 30 days.
- Compare and restore revisions in History. Use Ctrl/⌘+S to save, Ctrl/⌘+K to
  add a link and the shortcuts list to move blocks from the keyboard.
- Insert videos from YouTube, Vimeo, Loom and Wistia. Pasting from Google Docs
  and Notion keeps less stray formatting.
- Editing a note or tab can preserve nearby samples and formatting on pages up
  to 64 KiB. The editor also preserves more lists, quotes, fenced code and line
  endings. It no longer saves a page just because you opened it.

Editing the text of a footnote in the visual editor keeps it a footnote.
It used to become plain text on the published page, along with the footnotes
on the lines next to it and every reference to them. A footnote that nothing on
the page refers to stays hidden from readers when its text is edited. When a
footnote cannot be kept, for example because its label was changed, the editor
now says so and shows the original.

The form for suggesting a change to a page now shows this message too, and asks
before it sends a suggestion the author has not been told about.

The editor now also says so when Enter or a joined paragraph shows readers the text
of a footnote that nothing on the page refers to, or hides other text in it.
It does so whatever else was edited on the page.

A footnote whose label has a backslash, such as `[^a\]b]`, stays a footnote when it is edited.
A paragraph that says only `+`, `1.` or `1)`, or starts with `1)` and a space, is no longer saved as a list.

### Publishing

See unpublished changes outside the editor. Check links, image descriptions and
untitled pages before publishing. **Fix** opens the problem in the editor.
Publish history shows changes by version and lets you restore a previous one.

Restoring an earlier version now stops unfinished publishes for that site.
The dashboard explains why they stopped. Review the drafts before publishing again.

An approved proposal now shows as published when a later publish includes
its change, even during an automatic retry or after the page grows too large
to compare. The original attempt stays in the publish history.

### Reading and search

- Copy a page as Markdown, open its source or send it to ChatGPT or Claude.
  Readers can disable the `/` search shortcut. Search tolerates single-letter typos.
- Ask AI can open beside an article and cite specific sections. Copy answers with
  numbered sources or turn a content gap into a draft in the reader’s language.
- Images reserve space as pages load. Tables scroll on smaller screens, and
  language switching keeps readers at the matching heading.
- Links to uploaded files work under site, language and version prefixes.
- The public changelog and its API no longer show a page count (`pages`).
  HTML and PDF exports omit files of hidden pages and disabled languages.
  Markdown exports still include everything.

### Published documentation language URLs

Non-default languages now use a path prefix: `/ar/guides/start` (or
`/sites/<project>/ar/guides/start` on the platform). The default language stays
unprefixed. For versioned docs, the order is language, non-default version, page:
`/ar/v2/guides/start`. Readers can share these URLs directly; navigation, search,
canonical/hreflang tags, sitemaps and Markdown discovery use the same paths.
Site owners do not need to republish or update old links: existing `?lang=ar`
URLs permanently redirect (308), retaining other query parameters and fragments.
Explicit default-language queries redirect to the unprefixed URL. Existing
page paths and version slugs win when they collide with a language code. Only
that language uses an escaped prefix, for example `/~lang/ar/guides/start`;
if `~lang` is already used, append `~` until the marker is unused. The old
query selects the entire original content/version path, so no segment is lost.
Owner-side Copy link and saved-conversation links keep the compatibility query
form when published path metadata is unavailable; the reader redirects them to
the canonical path without guessing from draft content.

### Imports and Git

- The import screen shows public repository and page limits before you start.
  Git sync respects hidden pages and search exclusions, reports affected files
  and writes visibility settings back. Restore visibility from the dashboard.
- GitBook imports omit conditional text and report missing covers, tags, keywords,
  variables and image settings. Mintlify imports hide restricted pages and report
  skipped redirects and search exclusions. Check existing imports before publishing.
- Ghost imports omit member-only cards and list skipped posts. Docusaurus notes,
  labelled tabs and heading links display without conversion. A heading ending in
  `{#word}` now links to `word`. Update links to its previous generated ID.

### Self-hosting and tools

- Browser uploads to bundled maxio now go through the API (#377, #378).
  The installer also accepts a private answers file via `NIBLEAF_ANSWERS_FILE`.
- Production Compose adds optional ClickHouse, disabled by default, and forwards
  analytics, export and MCP write and publish limits. New installs generate
  analytics secrets. Keep Qdrant in the optional search overlay.
- Containers use Node 26. From v0.3.0 they omit pnpm and other package managers.
  Use `/app/docker-entrypoint.sh search-reindex-all` and
  `/app/docker-entrypoint.sh search-alias-switch`.
- Search question checks time out. Server status reports missing indexes, model
  mismatches and incorrect collections.
- Manual release acceptance exercises the installer, direct upgrade, backup
  and restore. Weekly and pull request checks test the scripts.

### Guides and examples

English and Arabic guides cover migration from GitBook, ReadMe and Docusaurus.
The comparison pages explain import coverage, team fees and AI connections.
Arabic pages now include the blog index, comparisons, pricing, self-hosting,
About, Contact, Cloud and all 27 checks of the RTL grader. The support and API
guides include examples and the developer page links to MCP setup.

### Added

- **Help panel.** A new add-on puts a Help button in your own product that opens
  your published docs beside it, at the page and section you choose, in the
  person's language, with search. An Admin lists the websites that may show it
  under Settings → Add-ons; every other page and website still refuses framing.
  Private docs show only a link. `X-Frame-Options` is now set by the app server
  for pages and by the route rules for files and the API proxy: if a proxy of
  yours adds that header itself, the panel stays blocked.
- **A redirect rule to a full address opens it as a new page.** A rule whose
  target is a complete `https://` address, even on the same website, now always
  loads that page from the server instead of switching to it inside the open one.
- **See which translations are behind their source page.** Nibleaf keeps the
  source text each translation was last reviewed against and marks the
  translation out of date when that text changes. The editor shows what changed
  and lets an Editor mark the page as reviewed or as different on purpose;
  Settings → Languages lists the translations to review. Existing translations
  start as not reviewed, and **Start tracking from today** sets a starting point
  for them without marking them reviewed.
- **Propose a change to one published page.** Anyone on a site can now propose a
  correction to a published page and name an Editor to approve it. This is the
  first thing Viewers can write: proposals, and comments on them. **Approve and
  publish** publishes that page only and leaves everyone's unpublished changes as
  drafts. Nobody can approve their own proposal, Owners included. "Publish
  anyway" on a failed publish is now refused once a newer publish is live or
  running, because it would put the older version back.
- **Check search questions before publishing.** Editors can save up to 50 questions
  readers ask, each with the page or section that answers it. The Publish panel shows
  where each one lands in keyword search, on the live site and in the draft, and what
  improved or slipped. The results never block publishing.
- **Find pages that mention removed API names.** After an OpenAPI document is saved or
  refreshed, the Publish panel lists the draft pages that still mention an endpoint,
  parameter or field the new version removed or whose type changed. Fix opens the page at
  the name; Mark as intentional hides it for the site, and the panel lists marked mentions
  so an Editor can remove a mark. The first list comes from the first document change
  after the upgrade. It never blocks publishing.

### Changed

- **The visual editor keeps the Markdown of blocks you don't edit.** One edit used
  to rewrite `_italic_`, `*` lists, padded tables, setext headings and reference
  links across the whole page. Now only the edited blocks change, and a link
  definition goes with the last text that used it. When the original can't be
  kept (a page over 64 KB, mixed line endings), the page is saved as before and
  a notice shows what else changed.
- **Live sites list navigation in the author's order.** The reader used to put
  every group ahead of the pages beside it, so a site's sidebar and its home
  page could differ from the editor's page tree. Groups and pages now keep the
  order set in the editor at every level, and a site without a page at the
  empty address opens on the first page in that order (a translated site root
  still opens on the translation of the default language's home page). Virtual categories from
  imports, which the editor tree does not show, still sit together, ordered by
  their category order. This changes the sidebar order, the home page and prev/next
  links of existing live sites whose groups were not already first, as soon as
  this is deployed (no republish needed). The Git export's `docs.json`
  navigation follows the same order. A page after a group starts its own
  block, so it no longer reads as part of that group. The draft preview now
  builds its sidebar from the same tree, so the editor, the preview and the
  live site agree.
- **A live site's overview lists what readers ran into.** **Needs attention** shows
  up to 10 failed searches, questions Ask AI couldn't answer well, and pages with
  fewer than 60% helpful votes. Each row opens its next step, and dismissing one hides
  it for the whole team for 30 days. Admins also see a custom domain that isn't connected
  yet. With nothing to fix, the overview shows page views. The figure tiles, recent
  pages and quick links are gone from every site's overview; publish activity is
  gone once a site is live. Adds a table for dismissals, which stores hashes and
  dates only (#1010).
- A GitBook import is previewed before it changes the draft. **Settings →
  Import** shows the pages it would add, change and remove, the edits it would
  overwrite, and the redirects, images, links and content to check, and saves
  the preview as Markdown or JSON. The import then uses the previewed commit,
  and imports nothing if the draft changed since.
- Add **Server status** to account settings for server admins: the running
  version, waiting migrations, which services work, and whether a newer release
  exists (`RELEASE_CHECK_ENABLED=false` turns that check off). Grant the role with
  `docker compose exec -T server /app/docker-entrypoint.sh grant-admin you@example.com`
  (#959).
- Share the reader search steps (searchable pages, language merge, matched section)
  from `@nibleaf/search`. Public search results do not change.
- Add `nibleaf test <docs-folder>` to the source CLI: see which page and section reader search finds for each question, and fix the CLI doing nothing when started through a link.

- **The Publish sheet fits on one screen.** The changed pages come first. Each check,
  the search questions included, is one row with its result, and opens in place, one
  at a time. Long lists show five more at a time, "Mark all as intentional" asks in the
  row instead of in a second dialog, and search questions keep their place when their
  results arrive.

### Fixed

- Patched the raw HTML parser for GHSA-wp8c-jm64-5g84 by moving `parse5` 7.3.0 to 8.1.1.
- **Self-hosting:** a new optional setting, `SUPPORT_EMAIL`, tells people where to
  write for help. It adds **Email support** to the account menu and a line on the
  sign-in code screens. When upgrading, replace the Compose file so the setting
  reaches the app, then set it in `.env`. Without it, these places show no address.
- A pull request preview link now ends after 30 days, when the preview of a newer commit is
  ready, or when the pull request closes. Reopening makes a new link at the next sync.
  **Settings → Git** shows an ended preview as expired.
- **Readers can't open files that only hidden or deleted pages use.** Anyone with the
  address of such an image or file could still open it. Now it gets a "not found"
  response, while your team can still open every file. This starts for each site at its
  next publish, and copies in browsers and caches can last up to a day. Links from outside
  your docs, such as in a README or an email, stop working when no visible page uses the
  file. The API defaults to `PUBLISHED_FILES_CHECK=enforce`. If images go missing after a publish, set
  `PUBLISHED_FILES_CHECK=report` on the API service to serve every file again and log what
  the check would refuse (#1172).
- **New browser ids no longer make a search or question look repeated.** Nibleaf counted
  ids that the visitor's browser sends. From this version on, a search term or question
  counts once per visitor network and day, using a daily hash of the network address; the
  address is never stored. Searches and questions recorded earlier count as before, so
  nothing disappears from your lists. If you self-host, make sure your proxy forwards
  visitor addresses and `ANALYTICS_HASH_SALT` is your own secret, not the sample value,
  or new terms stay hidden and new questions aren't listed as repeated (#1026). Keep your existing private salt.
  If the salt is blank, ClickHouse analytics drops events.
- A page problem you dismissed no longer comes back because of a vote with a date in the
  future. An event dated more than five minutes ahead now gets the server's time (#1028).
- A site's **Overview** reads the questions readers asked at most once every 30 seconds,
  so opening it often puts less load on ClickHouse. Dismissed problems and deleted
  conversations still disappear at once (#1027).
- Pull request previews no longer include hidden pages or languages that are turned off, or pages
  deleted after the preview was made. They stop when a site is taken down, and their links are
  no longer written to the request log.
- **Other pages no longer name a hidden page.** The breadcrumbs of a page could show
  the title and address of a hidden page above it, and a category could carry the
  address of a hidden page in it. Both now skip hidden pages. If a hidden page and a
  visible one had the same address, the site's home or a section address could open
  the hidden one; it now opens the visible one. Live sites need no new publish (#1167).
- **The page about private docs matches the dashboard.** "Make your docs private", in
  English and Arabic, now uses **Settings → Visibility & access** and its three
  choices. It also says what stays reachable after a public site is made private, who can
  open unpublished previews and uploaded files, and how to block a reader or a team
  member for good.
- **Emergency revoke all access** now keeps readers out. It used to sign readers out
  and turn off JWT handoff, but they could sign in again with an email code. It now
  revokes every reader, removes the allowed email domains, and turns off access
  requests too. Your team keeps access. The log entry lists what was turned off, and
  you can restore readers one at a time, or together all those one emergency revoked.
  If you used the old action during an incident, check **People with access**: readers it
  signed out were never revoked (#1152).
- Inviting a reader again now ends their earlier sessions, so an old device no longer
  works again once they accept (#1155).
- **Test JWT** now shows success only for a token that would be accepted, and names
  its audiences. A token whose groups match no audience is refused, as it is when a
  reader signs in (#1157).
- **The new-site dialog no longer invents an address.** On a server with no
  `SITE_BASE_DOMAIN` it showed an address under `nibleaf.com` that the site would
  never have. It now shows only the site's own part of the address.
- A portal token whose subject belongs to one reader and whose email belongs to another
  is now refused before any reader or session is changed. It used to fail with a server
  error, while **Test JWT** called it accepted. **Test JWT** now gives the reason, and
  the log records the refusal (#1162).
- A portal group named like a built-in JavaScript property, such as `constructor`, is
  now ignored unless your claim mapping lists it. It used to cause a server error (#1160).
- Invitation links now hold up when several things happen at once. Two invitations sent
  together leave one working link. Revoking a reader while their invitation is being sent
  leaves none. If a new link can't be created, the reader keeps the access they had, and
  an access request stays open to approve again. **Restore readers** also ends unused
  links and old sessions. If the invitation email can't be queued, the dashboard now says
  so instead of reporting it as sent. If inviting several people stops part way, it says
  who was not invited (#1163).
- **Self-hosting:** the install command no longer changes the shell you paste it into.
  A failed check used to close the SSH session, and strict error handling stayed on
  afterwards (#1070).
- **Self-hosting:** the Compose files report Postgres as healthy only after its
  first-time setup has finished. Replace your Compose file to get this (#1040).
- **Self-hosting:** the documented restore test refuses every volume that already
  exists, works in a shell used before, and covers sites that keep files in R2 or S3
  (#1035, #1036, #1037). The restored site starts only after a finished restore, and not
  with the live bucket. The upgrade steps now stop the old worker before the new version
  starts, and stop at the first command that fails (#1084).
- **An import's temporary versions are never published.** While a GitBook, Mintlify
  or Ghost import runs, the versions it adds are left out of every publish, export
  and version list, and nobody can edit, comment on or give access to them. If the
  server stops during an import, Nibleaf removes them after about a day. Mintlify
  still writes directly to a version the site already has, including a source
  version named `main`: those pages can be published during the import, and stay
  changed if it fails (#1081, #1130). A version left by an import that stopped before
  this release stays: the self-hosting troubleshooting guide says how to find and
  remove it.
- Comparison pages separate feature answers from notes in Markdown and wrap
  long prices so the last column stays visible. Arabic pricing now asks readers
  to check component and file compatibility at the export destination.

- **Organization → Usage & billing** no longer says a self-hosted organization is on
  Nibleaf Cloud's free beta. The plan reads "Free plan" on every server, and usage
  that isn't counted says "Not counted" on its own meter instead of in a notice. The
  admin panel no longer names Nibleaf Cloud either (#956).
- Deleting a website no longer lets its repository, branch, integrations or Git
  webhook secret replace those of the one website left in the organization. This
  happened at the next change to an organization setting. A website already changed
  this way is not repaired: check its Git settings and integrations (#1022).
- Lines of Arabic text on published sites no longer move on Windows when Noto Sans Arabic replaces Segoe UI (#967).
- Switching language on a published page now opens the translation at the section the reader was in, when both pages have the same headings in the same order (#966).
- A long sidebar on a published page now shows the current page from the first paint, instead of jumping to it once JavaScript loads (#965).
- Importing a GitBook repository again keeps your existing pages, with their
  comments, page history and page access, unless **Replace the current draft
  with this repository** is on. An ordinary re-import used to delete and
  recreate every page.
- **Imports no longer delete comments and page access on your draft without asking.** The untouched
  starter page of a new site stays when it has comments, page access, a translation
  review or page history. A GitBook or Mintlify import that replaces the draft now
  stops when one of these was added to a page after the preview, or while the import
  was running; preview or import again (#1015, #1030).
- **Importing again no longer shows pages you hid.** A page or group hidden in
  Nibleaf stays hidden when the source still has it at its address, also with
  **Replace the current draft with this repository** on. A page imported to another
  address is new and visible. A GitBook file with `hidden: true` still hides its page;
  removing that line no longer shows it, so show the page in its settings (#1018).
  Pages that an earlier import already showed are not hidden again: check them before
  you publish.
- **A GitBook import no longer shows everyone a page that only some visitors could see.**
  A page with an `if` condition at the top of its file, and every page listed under it,
  is now imported as hidden, so readers can't open it. Where another page includes such
  a file, its text is left out. A file whose settings at the top can't be read is treated
  the same way, because they may hold a condition. A page with `noIndex` or
  `noRobotsIndex` gets **Hide from search engines**. The preview and the import summary
  name these files, and the links and redirects that lead to a page they hide. Pages that an earlier import already showed stay visible until you
  import again: check them now (#1140).
- **Text an import replaces is in the page's History.** This covers GitBook, Mintlify
  and Ghost, and pages in other versions that a Mintlify import updates. Pages larger
  than 512 KB don't fit in History; the import's warnings name them. Import entries
  count towards History's limits, so its oldest entries can be removed sooner, and an
  import that replaces the draft still deletes the earlier history of its pages (#1016).
- A Mintlify import stops when someone edits a page of another version while it runs.
  The edit stays on the page. Pages of that version imported before the stop keep their
  new text, with the earlier text in History (#1016, #1081).
- A GitBook import is refused when its settings are not the ones that were previewed.
  A preview made before this upgrade has to be made again. API callers send back the
  whole `guard`, which has a new `options` field (#1031).
- **A failed import says what happened.** A GitBook, Mintlify or Ghost import that
  runs out of time, also while it creates pages, now says that it timed out, whether
  pages may have changed, and what to do. A problem on the server is no longer
  answered as "busy, try again". The server log has a line for each of these with
  the site, the importer, the step and the cause: error classes, codes and places in
  Nibleaf's own source, never an error's message or a value from the source. The API
  answers with the new codes `import:timed_out` (503) and `import:failed` (500);
  a timeout used to be `import:busy` (#1091, #1092).
- A GitBook preview no longer fails on a page with character references such as
  `&#xDC00;`. Half a character on its own becomes the replacement character, as in a
  browser; two halves that write one character, such as an emoji, still give it (#1119).
- **A refused import no longer repeats an address or a file name that can carry a
  token.** The API's answer names a file of the source only when its whole path is a
  plain one, without a query, an address or a backslash.
- **API reference:** Saving or refreshing an OpenAPI document from a repository file
  reads the repository connected to that site, also when its organization has other
  sites with their own repositories. This includes repositories connected on the
  current Git page; a disconnected repository is no longer read. If a site shares its
  organization with others and its API reference comes from a repository, refresh it
  after upgrading, check it, and publish again: readers keep seeing the earlier
  document until you publish. Restoring an earlier version also restores its document.
- Site settings → Add-ons stays usable in a tab opened before a deploy that adds
  an add-on: the page leaves out an add-on it doesn't know until it is reloaded.
- Search on a published site finds the right page when an Arabic question names an English product term, such as `كيف اضبط webhook`.
- The first account's starter site gets the address `documentation` instead of
  the reserved `docs`, so its General settings save on a fresh install. Sites
  that already have a reserved address keep it: the API judges reservation only
  when the address changes. The General form now sends only the fields that
  changed and shows a taken, reserved or invalid address on the field.

- Let app SSR processes exit after HTTP shutdown by avoiding request-local
  query cache timers. Bound default web shutdown to nine seconds and preserve
  failed or forced child exit status (#391).
- Reject unusable CLI agent resources, point backup recovery at an empty target,
  and require exact-source CI before manual image publication/deployment (#312).
- Serve anonymous marketing HTML with deterministic completed rendering and a
  hash-based script CSP, with credential/query bypass and an EN/AR framework
  upgrade guard. Dashboard and reader routes retain nonce CSP (#329).
- **Connecting a repository that already has docs imports them.** **Import existing
  docs** used to report success and create no page, and the first pull request then
  proposed deleting every one of those files. Now each Markdown file becomes a
  draft page, and a file that was never imported is never proposed for deletion.
  The Git settings say how many pages were imported and how many files were skipped
  and why. A page that already has a file's address is reported as a conflict, and a
  page that Git overwrites keeps its earlier text in History. Syncing before the
  pull request is merged no longer conflicts on generated files or undoes pages
  that wait in it. **Upgrade action:** existing connections repair themselves on
  their next sync. If an open Nibleaf pull request deletes docs that were never
  imported, do not merge it: select **Sync latest changes**, then commit again.
  An older connection that linked a page to a file with different text now asks
  which to keep. A page whose file was deleted in Git goes to Trash instead of being
  removed for good, and replacing the draft with another import no longer proposes
  deleting the repository's files. Check the first pull request before merging it:
  Nibleaf still keeps only the title, description and icon at the top of each file
  (#1105, #1121).

## v0.2.1

For later images without pnpm, use [the current operator commands](https://docs.nibleaf.com/self-hosting/search-ai); the commands in this section remain specific to v0.2.1.

### Highlights

v0.2.1 is the first published release since v0.1.2 and includes everything listed under v0.2.0, which was built as an image but never published as a release: optional hybrid search with grounded AI answers, a GitBook importer, project add-ons, portable documentation themes, usage metering, project integrations, an MCP endpoint, and published sites that move between pages without a full reload. Since then, AI answers and drafts default to GPT-6 Luna, search embeddings move to `openai/text-embedding-3-large` at 3072 dimensions, which needs a one-time search reindex where hybrid search already runs, accepting an invitation always ends in the invited site, and Promote shows a review dialog first. v0.2.1 also includes security hardening, so all self-hosted installs should upgrade; from v0.1.2 the upgrade takes two steps, so follow the [upgrade guide](https://docs.nibleaf.com/self-hosting/upgrade-v0-2) instead of only changing the image tag.

### Upgrade actions

These apply when you upgrade a self-hosted installation. New installations need
none of them. The
[upgrade guide](https://docs.nibleaf.com/self-hosting/upgrade-v0-2) has the full
procedure from v0.1.2.

- **Upgrade in two hops from v0.1.2.** Changing only the image tag does not work.
  BullMQ 6 refuses the repeat definitions left by v0.1.2: the log shows `Unknown
  recurring configuration`, scheduling is refused, and the API and worker do not
  become ready. Migrate the schedules from the staged image first (#123, #147).
- **Take a tested backup.** From v0.1.2, nineteen Prisma migrations run on start
  and are forward-only. Going back means restoring the pre-upgrade backup. Rolling
  back the schedules alone is not enough.
- **Check for duplicate linked accounts.** Better Auth refuses a sign-in when two
  `account` rows share a provider and account ID. The check in the upgrade guide must
  return no rows (#249).
- **Replace the Compose file** with the release's verified copy, keeping `.env`, the
  Compose project name, and the volume names. Changing only the version misses the
  `MCP_*` and `INTEGRATION_*` settings.
- **Add `INTEGRATION_CREDENTIAL_ENCRYPTION_KEY`** to `.env`, as a base64-encoded
  32-byte key, before using integrations or a workspace AI connection. Do not change
  it once they are in use.
- **Confirm a sign-in path.** Sign-in uses email codes, or Google when configured.
  The worker health check returns 503 while required email delivery has no provider.
  Configure Postmark or SMTP, or set `EMAIL_DELIVERY_REQUIRED=false` on an instance
  that signs in through Google.
- **Move AI to OpenRouter.** The instance AI provider reads `OPENROUTER_API_KEY`.
  `OPENAI_API_KEY` is no longer used (#100). The release Compose file passes the new
  key to the services (#241).
- **Add `erasure` to `WORKER_QUEUES` if you set it.** Deleting a project also erases
  its stored files through the `erasure` queue. An allowlist without it leaves those
  files in place (#248).
- **From the v0.2.0 image**, which was published without a release, no staged step
  is needed. Take a backup, replace the Compose file, pin `v0.2.1`, and run
  `migrate`, as in [back up and upgrade](https://docs.nibleaf.com/self-hosting/backups-upgrades).
- **Rebuild the search index if you already run hybrid search.** v0.1.2 has no
  hybrid search, so this applies only to Qdrant indexes built by the v0.2.0 image or
  a source build. The new embeddings need a new collection. Until you switch to it,
  readers get keyword results and AI answers and Ask AI are paused. After the
  upgrade, queue a rebuild of every published site:

  ```bash
  docker compose exec -T server pnpm --filter @nibleaf/server search:reindex-all
  ```

  Wait until every site's index is READY with the new settings, then switch the
  alias:

  ```bash
  docker compose exec -T -e QDRANT_PREVIOUS_COLLECTION=nibleaf_search_active_v1_1536 -e QDRANT_SWITCH_TO=nibleaf_search_active_v2_3072 server pnpm --filter @nibleaf/qdrant alias:switch
  ```

  Keep `nibleaf_search_active_v1_1536` until you are satisfied. To stay on the
  previous model, or to roll back, follow
  [hybrid search and grounded answers](https://docs.nibleaf.com/self-hosting/search-ai)
  (#355, #356).

### Security

- Security hardening. All self-hosted installs should upgrade.

## v0.2.0

> Not published as a release. The `v0.2.0` image was built, but no `v0.2.0` tag or
> GitHub release was made. v0.2.1 supersedes it and includes everything below.

### Highlights

v0.2.0 adds optional hybrid search with grounded AI answers, a GitBook importer, project add-ons, portable documentation themes, usage metering, project integrations, and a read-only MCP endpoint, and published sites now move between pages without a full reload. Upgrading from v0.1.2 takes two steps because of the move to BullMQ 6, so follow the [upgrade guide](https://docs.nibleaf.com/self-hosting/upgrade-v0-2) instead of only changing the image tag. Dependency scanning still reports three Medium advisories, in `glob`, `minimatch`, and `deepmerge`, which the image includes through its email packages.

### Upgrade actions

These apply when you upgrade a self-hosted v0.1.2 installation. New installations
need none of them. The
[upgrade guide](https://docs.nibleaf.com/self-hosting/upgrade-v0-2) has the full
procedure.

- **Upgrade in two hops.** Changing only the image tag does not work. BullMQ 6
  refuses the repeat definitions left by v0.1.2: the log shows `Unknown recurring
  configuration`, scheduling is refused, and the API and worker do not become ready.
  Migrate the schedules from the staged image first (#123, #147).
- **Take a tested backup.** Eight Prisma migrations run on start and are
  forward-only. Going back means restoring the pre-upgrade backup. Rolling back the
  schedules alone is not enough.
- **Check for duplicate linked accounts.** Better Auth now refuses a sign-in when two
  `account` rows share a provider and account ID. The check in the upgrade guide must
  return no rows (#249).
- **Replace the Compose file** with the release's verified copy, keeping `.env`, the
  Compose project name, and the volume names. Changing only the version misses the
  new `MCP_*` and `INTEGRATION_*` settings.
- **Add `INTEGRATION_CREDENTIAL_ENCRYPTION_KEY`** to `.env`, as a base64-encoded
  32-byte key, before using integrations. Do not change it once integrations are in
  use.
- **Confirm a sign-in path.** Sign-in uses email codes, or Google when configured.
  The worker health check returns 503 while required email delivery has no provider.
  Configure Postmark or SMTP, or set `EMAIL_DELIVERY_REQUIRED=false` on an instance
  that signs in through Google.
- **Move AI to OpenRouter.** AI writing assist and search read `OPENROUTER_API_KEY`.
  `OPENAI_API_KEY` is no longer used (#100). The release Compose file passes the new
  key to the services (#241).
- **Add `erasure` to `WORKER_QUEUES` if you set it.** Deleting a project now also
  erases its stored files through a new `erasure` queue. An allowlist without it
  leaves those files in place. This applies only to projects deleted after the upgrade
  (#248).

### Added

- A GitBook Git Sync importer, thanks to @Zhincore, that keeps sidebar sections and
  URLs, maps GitBook blocks onto Nibleaf components, and copies images into project
  storage (#235).
- Published sites move between pages without a full reload, thanks to @Zhincore, with
  focus, announcements and page views handled for each navigation (#237).
- Pages with subpages collapse in the published sidebar, with only the branch holding
  the current page open, and Harbor and Signal show a visible scrollbar. Readers
  without JavaScript still see every page (#262).
- The admin funnel shows first manual publishes and day 1 to 7 publishing retention
  (#244).
- The installer refuses to run over an existing installation, checks the Docker
  architecture, and requires a sign-in path (#241).
- Tenant-safe hybrid search over Qdrant with optional grounded AI answers, project
  search configuration, and privacy-safe index diagnostics (#98, #106).
- Project add-ons with entitlement-aware availability, consent controls, reader
  actions, publish checks, revisions, and audit history (#103).
- Harbor, Manuscript, and Signal documentation themes with safe template exchange
  and runnable Git exports (#96, #101, #104).
- Provider-neutral usage metering with exact quantities, advisory entitlements,
  reconciliation, export, deletion, and degraded states (#105).
- Optional ClickHouse product analytics (#97).
- A project integrations engine with encrypted credentials, confirmations, audit,
  and key rotation (#107).
- An authenticated, project-bound HTTP MCP endpoint with least-privilege read
  adapters, audit, API-key expiry, host validation, and rate limiting (#108).
- An English and Arabic guide library, plus Markdown delivery for public pages
  (#142).

### Changed

- Moved to Prisma 7, Vite 8, TypeScript 7, BullMQ 6, and stable TanStack Start (#90,
  #91, #92, #123, #188).
- AI features now use OpenRouter (#100).
- The release image installs a separate production dependency graph (#198).
- Services receive termination signals directly, so they shut down gracefully (#173).
- Worker readiness now checks its queue connections (#202).
- Project routes wait for access and show a clear not-found state, and member
  administration controls follow the member's role (#168).
- Mobile navigation reaches sign-in and product pages, and privacy choices moved to
  an explicit footer dialog (#176).
- Removed the View Markdown and Copy Markdown buttons from the public reader (#175).
- Self-hosting documentation now covers the upgrade, the `amd64` requirement, the
  sign-in prerequisite, and backups that work from an installer directory.
- Upgraded Better Auth to 1.7.14, with an additive migration for the `invitation.createdAt`
  column its schema check requires. Builds of `main` on 1.7.0 to 1.7.2 could not
  complete Google sign-in; no published release was affected (#249).

### Fixed

- **AI:** When an AI provider fails, drafting shows a translated error in the editor
  instead of offline placeholder text, and AI controls no longer appear on instances
  without a provider (#259, #260).
- **Projects:** Deleting a project also erases its stored files (#248), and a project
  has no icon unless one is picked (#263).
- **Exports:** GitHub alert callouts render without the literal marker (#257).
- **Published sites:** Public asset routes serve only a project's assets (#250), and
  custom domains keep the right paths and canonical origins (#246).
- **CLI:** `inspect` checks a path that gets the real Markdown 404, and publishing uses
  npm trusted publishing (#242).
- **Editor and publishing:** Saving a page no longer corrupts an image placed directly
  before an MDX block tag or paragraph (#236, thanks @Zhincore). Pages already saved
  in the corrupted form need a manual fix or a re-import. Saves are serialized so
  rapid or blank edits are not lost, and a publish uses the latest draft (#194).
  Python `import` lines survive the visual editor (#212).
- **Published reader:** Invalid site URLs return 404 instead of 500 (#239). Rate-limited
  requests keep their 429, and Try again reloads the route (#216). Server rendering
  works when public and container ports differ (#198). Articles stay visible during
  hydration (#209), accessible names are localized (#207), and reader links use clean
  canonical URLs (#174). Transient failures no longer look like an unpublished site
  (#212).
- **Search and answers:** Pages that begin at `##` and definitions held in headings are
  retrievable (#212, #213). Answers keep complementary evidence (#214, #215),
  weak dense matches are filtered before fusion (#218), custom-domain search works
  (#137), and index diagnostics recover during first-time indexing (#213).
- **Imports:** Mintlify sync is atomic with navigation-exact replacements (#129, #131).
  Cross-language imports no longer duplicate pages (#148), literal code and fenced MDX
  examples are preserved (#167, #169), and Ghost fallback warnings are kept (#199).
- **Exports:** PDF export uses bounded memory on image-heavy sites (#220), Arabic PDFs
  are readable (#198), cross-language links resolve (#221), and attachment downloads
  and localized file sizes are correct (#211).
- **Sign-in and administration:** A failed email enqueue returns an error instead of
  claiming a code was sent, expired codes are not delivered, and those errors are
  localized (#202, #205). Email templates render correctly (#128), and the admin
  panel renders and keeps its session on a shared auth origin (#124, #145).
- **Arabic and RTL:** Fixed the command palette crash, direction handling, select
  labels, and digit display across the dashboard (#136, #137), and labelled settings
  controls for assistive technology (#139).
- **Projects:** Deleting a project and analytics writes no longer fail on a database
  lock result (#170).
- **Math:** Sanitization no longer strips KaTeX layout and accessibility metadata
  (#197).

### Security

- Patched runtime dependency advisories and upgraded the MCP server SDK with input
  limits (#258, #261).
- Moved `next`, `vite`, `vitest`, `body-parser`, `fast-uri`, `qs`, and `toml` to
  patched versions (#268).
- Removed the unused Better Auth organization deletion endpoint, so workspace removal
  uses the full erasure workflow (#245).
- Tightened remote image downloads in the importers (#243).
- Disabled an unused Better Auth invitation endpoint, so invitations keep following
  Nibleaf's rules (#249).
- Updated the runtime image's zlib, Expat, Chromium, and bundled pnpm (#203, #217,
  #219).
- Patched the MDX frontmatter TOML parser for GHSA-82x6-q7mm-w9cf and
  GHSA-v5mp-jgw5-2x6j (#146), and applied compatible updates for vulnerable transitive
  dependencies (#197).
- The release image no longer carries development tools or accepts private local
  environment and QA files during `COPY` (#198).

### Known limitations

- The published image supports `linux/amd64` only.
- `docker-compose.prod.yml` includes neither Qdrant nor ClickHouse. Hybrid search needs
  the optional overlay, and AI features need a provider key that you supply.
- The MCP endpoint is off by default and its adapters are read-only.
- Usage metering does not enable billing or payments, and entitlements remain
  advisory.
- Dependency scanning still reports three Medium advisories, in `glob`, `minimatch`,
  and `deepmerge`. The image includes them through its email packages. Nibleaf does
  not import them directly, and removing them needs upstream changes.
