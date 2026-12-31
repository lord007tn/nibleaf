---
title: 'Connect a GitHub repository'
description: 'Connect GitHub so browser edits become a draft pull request, repository changes flow back into Nibleaf, and conflicts are never overwritten silently.'
audience: 'site admins and documentation teams using GitHub'
content_type: 'how-to'
last_reviewed: '2026-12-28'
verified_against: 'apps/app/src/components/settings/git-tab.tsx and git-workflow.tsx, apps/server/src/actions/git, apps/worker/src/processors/git.ts, packages/shared/src/theme-repository.ts, and packages/i18n/messages'
lang: 'en'
dir: 'ltr'
translation_key: 'git-authoring'
---

If your team keeps documentation in GitHub, you can connect a repository so
people can edit in Nibleaf or in Git. Nibleaf sends browser edits to GitHub as a
draft pull request for review, brings repository changes back into Nibleaf, and
stops to ask you when both sides changed the same file.

To bring in docs from Mintlify, GitBook, or Ghost once, without two-way editing,
see [Move your docs to Nibleaf](/product/migration).

## Before you start

- You need to be the site's Owner or an Admin. The Git settings are not shown to
  Editors.
- You need a GitHub repository and permission to create a token for it.
- On a self-hosted instance, an operator must set the Git encryption and worker
  secrets first; see [Configure a production deployment](/self-hosting/configuration).
- Practice with a test repository before you connect your main one.

## Create a GitHub token

A token is a password that lets Nibleaf act on one repository. In GitHub, create
a **fine-grained personal access token** limited to the repository you want to
connect, with only these permissions:

- **Metadata:** read
- **Contents:** read and write
- **Pull requests:** read and write

Nibleaf doesn't need any other permission. It encrypts the token, never shows it
again, and never writes it to logs.

## Connect the repository

1. Open **Settings → Git**. Under **Two-way Git workflow**, select
   **Connect GitHub**.
2. **Authorize:** paste the token into **Fine-grained token** and select
   **Authorize GitHub**.
3. **Repository:** choose the repository and:
   - the **Base branch** your docs come from, usually `main`;
   - a separate **Dedicated Nibleaf branch**, for example `nibleaf/docs`, where
     Nibleaf writes its changes;
   - the **Content path**, the folder that holds your docs (`docs` by default).
4. **Review:** check the account, source, and destination, then select
   **Connect GitHub**.

Connecting does not copy anything yet. Importing and sending changes are
separate steps.

## Bring repository changes into Nibleaf

Open **Import and sync** and select **Import existing docs**. Nibleaf reads the
base branch and creates a draft page for each `.md` and `.mdx` file already in the
content path. After the first sync the button is **Sync latest changes**: it compares
the base branch with the last version both sides agreed on, and updates your
pages. Imported changes are drafts until you publish.

**Recent operations** names the files imported as hidden or kept out of search.
Nibleaf hides a page with `hidden: true`, `draft: true`, `published: false`,
`unlisted: true` or a page-level `if:` condition. It does not evaluate the condition.
After publication the page is missing from navigation, search, Ask AI, the sitemap
and both `llms` files. Its address, Markdown and reader API return 404.
Git can hide a page or exclude it from search. Only the dashboard can show it or restore indexing.
If Git removes a restriction since the last sync of that branch, **Recent operations** names the file and tells you which setting remains on.
If you show a page in the dashboard, syncing from the main branch can hide it again until you merge the pull request.

If Nibleaf cannot read the settings at the top of a file, it hides the page and names the file in **Recent operations**.
A common cause is a colon in an unquoted value, such as `title: Guide: Setup`.

`noindex: true`, `noIndex: true`, `noRobotsIndex: true` and `robots: noindex`
(including ReadMe's `metadata.robots`) turn on **Hide from search engines**.
Readers can still open the page, but site search and Ask AI leave it out.

**Recent operations** also counts imported pages and explains skipped files.
Some files need your attention:

- **A page already has the file's address and different text**, such as a sample
  page. Nibleaf reports a conflict and changes nothing until you choose. If you
  choose the Git version, the page's earlier text stays in its History, unless it
  was over 512 KB. Recent operations names those pages.
- **A file is too large for a page** (over 2 MB). It is skipped and stays in the
  repository. Split it into smaller files, then sync again. If a file you already
  imported grows over 2 MB, the whole sync stops until you make it smaller.
- **A folder in the content path is named like another language or version of your
  site**, for example `fr/`. The import stops and names the file. Move the folder
  out of the content path, then import again.
- **Images** are not imported. They stay in the repository.

When a file is deleted in Git, the next sync moves its page to **Trash**, where you
can restore it for 30 days. If you restore it, the next pull request adds the file
back. A page that has pages under it becomes a group instead.

If you use an import from Mintlify, GitBook or Ghost with **Replace the current draft with this repository**, the
files in your repository stay. The next sync or commit brings their pages back as
drafts beside the imported ones.

To sync automatically after every push, add a webhook in GitHub. Open
**Connection settings** in Nibleaf to copy the payload URL and secret. In GitHub,
open the repository's **Settings → Webhooks → Add webhook**, paste both values,
set the content type to `application/json`, and subscribe to **Pushes** and
**Pull requests**.

## Send Nibleaf edits to GitHub

1. Open **Create or update PR**.
2. Check the changed files, and fill in the **Commit message**, **Author name**,
   **Author email**, and **Pull request title**.
3. Select the commit button, such as **Commit and update draft PR**.

Nibleaf commits to the dedicated branch and creates or updates one draft pull
request. It never force-pushes. If the branch changed on GitHub in the meantime,
Nibleaf stops so you can sync first.

**Check the first pull request before you merge it.** Nibleaf rewrites the top of
each file it saves (the front matter). It writes the title, description and icon,
plus `hidden: true` for a hidden page and `noindex: true` for one kept out of search.
Anyone can read a hidden page's file in a public repository.
Other fields, such as `sidebar_position` and `slug`, are removed, even if
nobody edited the page. If another tool needs those fields, don't merge.

Nibleaf saves pages as `.mdx`. For a page imported from `.md`, the pull request
removes the original only when it writes the replacement. If it cannot write the
replacement, Nibleaf reports a conflict and keeps the original. Otherwise, a pull
request deletes a file only when someone deleted, renamed, or moved its page in
Nibleaf. A file that
was never imported is never deleted.

If a pull request opened by an earlier Nibleaf version deletes docs that were
never imported, don't merge it. Select **Sync latest changes**, then commit again:
Nibleaf puts the docs back in the same pull request.

On a public site, anyone with the preview link can read the draft pages in it.
On a private site, only signed-in team members can. The preview asks search engines
not to index it. Find it under **Pull requests and previews**.
Hidden pages are left out of the preview, but their files are still in the repository,
so anyone who can read the repository can read them.

Closing the pull request retires its preview. A preview also ends after 30 days,
and when the preview of a newer commit is ready. An ended link never works again:
the next sync of an open pull request makes a new one.

## Resolve conflicts

When a file changed both in Nibleaf and in Git, Nibleaf marks it as a
**Conflict** and changes nothing until you decide. In **Reconcile conflicts** you
see three versions of each file: the **Base** both sides started from, the
Nibleaf version, and the Git version. For each file, choose **Use Nibleaf**,
**Use Git**, **Use custom** to write your own version, or **Delete file**.

When every file has a decision, Nibleaf continues. If only one side changed a
file, Nibleaf keeps that change automatically.

## How files are laid out in the repository

Inside the content path, Nibleaf uses this layout:

```text
docs/
  guides/authentication.mdx        default language
  ar/guides/authentication.mdx     other languages, by language code
  versions/v1/guides/...           other documentation versions
```

Folders become navigation groups, and an `index.mdx` file is a folder's landing
page. Arabic file names stay readable. Nibleaf creates `docs.json` and the
`.nibleaf/` folder itself and rewrites them on every sync, so don't edit them by
hand.

## Troubleshoot

- **The panel says authorization failed:** the token expired or is missing a
  permission. Create a new token with the permissions above and connect again.
- **The remote branch changed:** select **Sync latest changes**, resolve any
  conflicts, then send your changes again.
- **A sync or pull request seems stuck:** check **Status and activity**. On a
  self-hosted instance, ask your operator to check that the Git worker is
  running; see [Troubleshooting](/self-hosting/troubleshooting).
- **The webhook secret was lost:** rotate it in **Connection settings**, update it
  in GitHub straight away, and redeliver missed events from GitHub.

To stop syncing, open **Connection settings** and select **Disconnect**. This
removes the stored token and sync history, but keeps your pages and your
repository as they are.
