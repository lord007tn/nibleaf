---
title: 'Make your docs private'
description: 'Limit who can read your published docs, invite readers into audiences, sign readers in from your own portal, and revoke access quickly.'
audience: 'site admins and customer-portal developers'
content_type: 'how-to'
last_reviewed: '2027-01-02'
verified_against: 'apps/app/src/features/reader-access/components, apps/app/src/features/reader-access/model/access.ts, apps/server/src/actions/reader-access.ts, apps/server/src/actions/site-sign-in.ts, apps/server/src/lib/reader-jwt.ts, apps/server/src/env.ts, apps/server/src/middlewares/app.ts, and packages/i18n/messages'
lang: 'en'
dir: 'ltr'
translation_key: 'private-reader-access'
---

A new site is public: anyone can read your published docs until you change it. You can
instead limit them to your team or to readers you invite, such as customers. You need
to be the site's Owner or an Admin.

## Choose who can read

1. Open **Settings → Visibility & access**.
2. Under **Who can read this site**, choose an option:
   - **Public:** anyone with the link can read the site, and search engines can list it.
   - **Team only:** only people on the site's team can read it, including Viewers. They
     sign in with their Nibleaf account or with a code sent to their email.
   - **Invited readers:** your team and the people you invite can read it. Readers can't
     open the dashboard or edit anything, and they don't take a seat.
3. Select **Save visibility**, then confirm with **Change visibility**.

As soon as you save, every Nibleaf server checks the new setting for each new request.
You don't need to publish again. Visitors who haven't signed in see a sign-in page.

> [!WARNING]
> With Nibleaf's cache settings, content delivery networks (CDNs) and other shared
> caches can show page data and text documents for up to 6 minutes. Browsers that
> support background checks can reuse stale page data for up to 5 minutes while
> checking for updates. Browsers and CDNs can show cached images and other files
> for up to 24 hours. Your CDN may use different limits.
> Search results can show them for longer, and people keep the copies they saved. Make
> the site private before you publish anything sensitive for the first time.

Check who can read imported pages before you publish.

- Both Git sync and the older one-way Git import hide pages marked `hidden: true`. Only the dashboard can show them again.
- A GitBook import drops the conditions that limit who can see a page, so everyone who
  can read your site can read that page, unless you
  [set up audiences](#limit-readers-to-some-pages) for those pages in Nibleaf.
- If your Mintlify files mention `public` or reader groups, Nibleaf hides pages
  unless the page or its group is explicitly public and no restriction applies.
  If no file mentions either setting, Nibleaf cannot detect sign-in, so check
  reader access before you publish.
- A Ghost import leaves out cards that signed-out visitors cannot see, skips
  the affected posts’ descriptions and lists up to 20 titles in the import summary.

Previews of unpublished changes work in two ways:

- **Preview** in the editor always needs a signed-in member of the site's team.
- The preview link of a Git pull request depends on this setting. On a **Public** site,
  anyone who has the link can read the unpublished pages. On a private site, only team
  members who are signed in to the dashboard can.

A [help panel](/product/help-panel) in your product never shows private docs, only
a link to them.

## Invite readers

Choose **Invited readers** and save it first. The controls for readers show only after
that.

1. Under **Readers**, enter one or more addresses in **Email addresses**, up to 100 at a
   time.
2. If **Can read** shows, choose **The whole site** or a group of pages. It shows only
   after you [limit an audience to some pages](#limit-readers-to-some-pages).
3. Select **Send invitations**. Nibleaf emails each person a link. If you invite one
   person, it also shows the link, so you can copy and share it.

An invitation link works once and expires after 7 days. Someone whose link no longer
works can enter their email address on the site's sign-in page to get a code. To send a
new link, open the reader's menu under **People with access** and select
**Resend invitation**. Earlier unused links stop working.

If you see **Invitation not delivered**, choose **Resend invitation** beside it.

You can also let people in without an invitation:

- **A whole email domain:** enter it in **Allowed email domains** and select
  **Save changes**. Anyone with an address at that domain can sign in with a code and
  read the whole site. If you remove the domain later, people who already signed in
  through it keep their access. Revoke them one by one.
- **People who ask:** under **Access requests**, turn on
  **Let people ask for access**. If you approve a request, the person gets an
  invitation to read the whole site.

Connect your [custom domain](/product/custom-domains) before you invite readers.
Invitation links use your primary domain, so readers stay signed in on your
docs address.

To remove a reader, open their menu under **People with access** and select **Revoke**.
Their invitations and sessions stop working straight away, and they can't sign in again,
even from an allowed email domain, until you invite them again.

### Limit readers to some pages

1. Open **Advanced access** and find **Audiences and content rules**.
2. In **Audience name**, name a group of readers, such as "Customers".
3. In **Pages**, select the pages the group may read. If you select none, the audience
   gets the **Entire site**.
4. Select **Create audience**. You can now choose it in **Can read** when you invite
   readers.

Readers limited to some pages see only those pages, plus the groups that contain
them, in navigation and search.

To change what a reader can read, invite the same address again with another choice.
They have to accept the invitation or sign in again. After that, devices where they
signed in earlier can work again too, with the new choice. If an old device must lose
access for good, select **Revoke** for the reader first, and then invite them again.

## Sign readers in from your own portal

If your customers already sign in to your product, your developers can send them
to the docs without a separate invitation. This uses a JWT, a short signed
message from your system that says who the reader is and which groups they
belong to.

Portal sign-in works only while the site is set to **Invited readers**. Create the
[audiences](#limit-readers-to-some-pages) for your groups first. Then open
**Advanced access**, find **JWT portal handoff**, and fill in:

- **Issuer** and **Audience:** the exact `iss` and `aud` values your system puts in the
  token.
- **JWKS URL** or **Public JWKS:** your public signing keys, as an HTTPS address or as
  pasted text. Use one of them. Never paste a private key or shared secret.
- **Groups claim:** the name of the claim that lists the reader's groups.
- **Claim mapping:** Enter the group name and choose the audience by name.
  If an audience is unknown, choose a replacement or delete the mapping.

If **Test JWT** reports two readers, check the reader shown before choosing **Unlink portal ID**.
A portal sign-in that changes a reader's portal ID or email ends that reader's earlier invitation links and sessions.

Then test the settings before you turn them on:

1. Leave **Enable JWT handoff** off and select **Save changes**.
2. Paste a signed sample token under **Test JWT** and select the button. This signs
   nobody in.
3. Look at `audienceIds` in the result. It must list the audiences you expect. If it is
   empty, the mapping is wrong and readers will be refused, even though the result says
   **JWT valid**.
4. Turn on **Enable JWT handoff**, select **Save changes**, and confirm.

Your portal then posts the token to Nibleaf:

```http
POST /api/public/reader-access/jwt/{projectId}
Content-Type: application/json

{"token":"eyJ...","redirect":"/guides/getting-started"}
```

Nibleaf checks the token, signs the reader in by setting a session cookie on the
docs domain, and replies with `200` and JSON. It does not move the browser:
the reply contains the path you sent as `data.redirect`, and your portal must
open that page itself after a successful reply.

For the cookie to stick, the reader's browser must send the request:

- to your docs domain, the same address readers use to open the docs;
- with credentials included, so the browser keeps the cookie;
- from a page on the same site as your docs, such as `app.example.com` for docs
  at `docs.example.com`. Browsers don't keep this cookie from a request made by
  an unrelated site.

Which docs address meets that rule depends on where Nibleaf runs:

- **Nibleaf Cloud:** your docs must be on a [custom domain](/product/custom-domains)
  under your portal's own domain. The default address Nibleaf Cloud gives your
  site is never on the same site as your portal, so the handoff can't work there.
- **Self-hosted:** the docs address must be on the same site as your portal. A
  custom domain works, and so does the free site address when the instance's
  `SITE_BASE_DOMAIN` is under your portal's domain: with
  `SITE_BASE_DOMAIN=docs.example.com`, a site at `handbook.docs.example.com` is
  on the same site as `app.example.com`.

Your portal's address must also be allowed to call Nibleaf from a browser:

- **Self-hosted:** the operator adds your portal's address to
  `CORS_ALLOWED_ORIGINS` on the API service. Keep the values already there and
  separate entries with commas, for example
  `CORS_ALLOWED_ORIGINS=https://nibleaf.example.com,https://admin.example.com,https://app.example.com`
  for your `APP_URL`, your `ADMIN_URL`, and the portal. Replacing the existing
  values can lock out the operator console and other apps already allowed. If the
  variable was never set, the production Compose file defaults it to `APP_URL`,
  and the Coolify Compose file defaults it to `https://nibleaf.com`,
  `https://www.nibleaf.com`, and `https://admin.nibleaf.com`; those defaults
  aren't in your `.env`, so include the ones you rely on. The source
  `docker-compose.yml` always sets the value to `APP_URL` and ignores `CORS_ALLOWED_ORIGINS` in `.env`,
  so set it on `server` in `docker-compose.override.yml` next to `docker-compose.yml`.
  `docker compose` loads the override automatically when it discovers the default file. If you specify files explicitly, use
  `-f docker-compose.yml -f docker-compose.override.yml` in that order.

```yaml
# docker-compose.override.yml, next to the source docker-compose.yml
services:
  server:
    environment:
      CORS_ALLOWED_ORIGINS: ${CORS_ALLOWED_ORIGINS:?set CORS_ALLOWED_ORIGINS in .env}
```

- **Nibleaf Cloud:** there is no setting for this in the dashboard. Contact
  Nibleaf support at support@nibleaf.com with your site and your portal's
  address.

For example:

```js
const response = await fetch(
  'https://docs.example.com/api/public/reader-access/jwt/PROJECT_ID',
  {
    method: 'POST',
    credentials: 'include', // keep the reader cookie Nibleaf sets
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, redirect: '/guides/getting-started' }),
  },
);
if (response.ok) {
  const { data } = await response.json();
  window.location.assign(`https://docs.example.com${data.redirect}`);
}
```

The `redirect` must be a path on the same site, starting with a single `/`.
The token must:

- be signed with `RS256`, `PS256`, `ES256`, or `EdDSA`;
- contain the exact `iss`, a matching `aud`, and a stable `sub` for the reader;
- contain `iat` and `exp` within the allowed age;
- contain a unique `jti`, which can be used only once;
- contain the groups claim you mapped. It can be nested, such as `profile.groups`.

Optional `email` and `name` claims fill in the reader's profile. Nibleaf never
stores tokens or keys in its activity log.

To change signing keys safely, publish the old and new public keys together with
different `kid` values, start signing with the new key, wait longer than a token
lives, then remove the old key.

## Respond to a security problem

If a portal key or reader may be compromised:

1. In **Advanced access**, under **Audit and emergency revocation**, select
   **Emergency revoke all access**. This signs out every reader, cancels all unused
   invitations, and turns off JWT handoff.
2. Select **Revoke** for each reader who must not come back. Emergency revocation alone
   doesn't block readers: they can sign in again with a code sent to their email. If an
   email domain isn't safe, also remove it from **Allowed email domains**.
3. Replace your portal's signing key and publish the new public keys. If you use a
   **JWKS URL**, Nibleaf can accept the old key for up to 10 more minutes. Keep JWT
   handoff off until then.
4. Review the list of recent activity under **Audit and emergency revocation**, and
   correct any wrong settings.
5. Test a new token, turn JWT handoff back on, and invite readers again where
   needed.

Emergency revocation doesn't sign out your team. To stop a team member from reading a
private site:

1. In **Settings → Team**, remove them from the site. Owners and Admins of the
   organization can always read every site, whatever you choose here. For them, also
   change their role in the [organization](/product/team), or remove them from it.
2. Under **People with access**, select **Revoke** if the same address is listed as a
   reader.
3. If their address is at a domain in **Allowed email domains**, they can still sign in
   as a reader. Remove the domain, or invite the address and then select **Revoke**, which
   blocks it.
4. If you use portal sign-in, remove their access to the docs in your portal.

## What stays private

When a site is private, Nibleaf checks access on the server for every page,
search, the sitemap, `llms.txt`, analytics, and uploaded files. In a browser, visitors
who aren't signed in get a sign-in page with your site's name, logo, and colors, but
nothing from its content. Direct requests for the content, such as a file or
`llms.txt`, get a "not found" response. Private pages are never stored in shared caches.

Who can open an uploaded file depends on what they may read:

- Your team can open any file of the site.
- A reader who can read the whole site can open the files that the published site uses.
- A reader limited to some pages can open a file only if one of those pages, or the
  site's own design, such as its logo, uses it.
- The logo and icon on the sign-in page are public.

## Files that only hidden pages use

On public and private sites, readers can open an uploaded file only if the published
site uses it: on a page they can open, in the API reference, or in the site's own design.
Files that only hidden or deleted pages use get a "not found" response. Your team can
still open every file in the dashboard.

This starts the next time you publish the site. A copy in a browser or cache can last up
to a day. Links from outside your docs, such as in a README or an email, stop working
when no visible page uses the file. To keep such a link working, use the file on a page
that readers can open.
