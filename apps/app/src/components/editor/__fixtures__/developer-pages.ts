/*
 * Pages as developers write them by hand or with Prettier, in the Markdown styles the
 * visual editor's serializer writes differently: `_italic_`, `*` lists, padded tables,
 * setext headings, `***` rules, reference links, code indented four columns and MDX the
 * editor keeps whole. Invented for the tests: no customer content.
 *
 * `rewrittenLines` is how many of its lines a save by the serializer alone changes with no edit
 * to them, so a page that stops drifting (or starts to) is noticed. 0 is a page that
 * already round-trips.
 */

interface DeveloperPage {
  name: string;
  source: string;
  /** Source lines the serializer alone does not write back. */
  rewrittenLines: number;
}

const T = '```';

const PRETTIER_README = `# Ledgerline

Ledgerline is a **small** library for _double-entry_ bookkeeping. It has no
runtime dependencies and works in Node.js, Deno and the browser.

## Install

${T}sh
npm install ledgerline
${T}

## Options

| Option      | Type      | Default | Description                          |
| ----------- | --------- | ------- | ------------------------------------ |
| \`currency\`  | \`string\`  | \`"EUR"\` | The _ISO 4217_ code of every amount. |
| \`precision\` | \`number\`  | \`2\`     | Digits kept after the decimal point. |
| \`strict\`    | \`boolean\` | \`true\`  | Throw when an entry doesn't balance. |

## What it does

- Checks that every entry balances
- Rounds with the _banker's_ rule
- Exports to CSV

> _Note:_ version 2 removed the \`legacy\` option.

Read the [changelog](/changelog) before you upgrade.
`;

const STAR_LISTS = `# Deploying

Before you start:

* Create an account
* Install the command line tool
    * On macOS, use Homebrew
    * On Linux, use the install script
* Sign in with \`acme login\`

Then run these commands in order:

1. Build the project
1. Upload the build
1. Point the domain at it

+ Rollbacks are instant
+ Previews get their own address

Ask in the community forum if a step fails.
`;

const SETEXT = `Release process
===============

Every release starts from the main branch.


Cutting a release
-----------------

Run the script and wait for the checks.

***

### Fixing a bad release ###

Revert the commit, then cut another release.

___

The previous build stays available for __thirty__ days.
`;

const REFERENCE_LINKS = `# Authentication

Every request needs a token. Read [how tokens work][tokens] first, then
create one in the [dashboard][].

Tokens expire after an hour. The [OAuth guide][oauth] shows how to refresh one.

## Scopes

A token carries one or more scopes. Ask for the fewest you need.

[tokens]: /concepts/tokens
[dashboard]: https://dashboard.example.test "Open the dashboard"
[oauth]: https://oauth.example.test/guide
`;

const MDX = `import { Playground } from '../components/playground';

export const version = '3.2.0';

# Components

This page documents version {version} of the _component_ library.

{/* Keep this in sync with the package. */}

<Playground code={sample} height={320} theme="dark">
  Loading the playground…
</Playground>

<Callout type="warning">
  The API of this component is _not_ stable.
</Callout>

<!-- TODO: add a screenshot -->

* Works with the keyboard
* Works with a screen reader

The last paragraph of the page.
`;

const HTML_IN_LISTS = `# Upgrading

Read this first.

- <Note>
  Back up the database.
  </Note>
- Stop the workers

Set <strong class="flag">MAINTENANCE</strong> to <em class="value">on</em> before you start.

Start the workers again when the migration ends.
`;

const HAND_ALIGNED = `# Status codes

Code | Meaning
:--- | ---:
200  | The request worked
404  | Nothing is there

Each code links to \`\`a longer page\`\` with examples.\\
Retry a 5xx after a pause.

* * *

Term one
: A definition list is plain text here.

Final notes follow.
`;

const INDENTED_CODE = `Configuration
-------------

Put this in the file:

    server:
      port: 8080
      host: 0.0.0.0

Restart the server _after_ you change it.

- [ ] Check the port
- [x] Check the host

~~~yaml
server:
  port: 8080
~~~

Done.
`;

const NESTED_LISTS = `# Permissions

* **Owner** can do everything

  Including deleting the workspace.

* **Editor** can write pages

  1. Create a page
  2. Publish it

* **Viewer** can read


Permissions apply at once.

* Ask an owner to change yours.
`;

const TIGHT_BLOCKS = `# Commands
Run these from the project folder.
## Build
Use the _release_ profile:
* \`acme build\` writes to \`dist\`
* \`acme clean\` empties it
${T}sh
acme build --profile release
${T}
## Test
| Flag | Effect |
|------|--------|
| \`-w\` | Watch |
> Tests need a database.

Report failures with the full log.`;

const ARABIC_README = `# مكتبة الدفاتر

هذه مكتبة _صغيرة_ لإدارة القيود. تعمل في Node.js والمتصفح
من دون أي اعتماديات.

## الخيارات

| الخيار      | القيمة الافتراضية | الوصف                 |
| ----------- | ----------------- | --------------------- |
| \`currency\`  | \`"SAR"\`           | رمز العملة لكل مبلغ.  |
| \`precision\` | \`2\`               | عدد الخانات العشرية.  |

* تتحقق من توازن كل قيد
* تصدّر الملفات بصيغة CSV

راجع [سجل التغييرات][log] قبل الترقية.

[log]: /ar/changelog
`;

const ARABIC_MIXED = `النشر على الخادم
================

شغّل الأمر \`acme deploy --prod\` ثم انتظر الرابط.

* أنشئ حسابًا في Acme Cloud
* ثبّت الأداة __أولًا__

***

إذا فشل النشر، فأعد تشغيل \`acme deploy\` مرة _واحدة_ فقط.
`;

const ROUND_TRIPS = `# Quickstart

Install the package, then *start* the server.

- One
- Two

| Name | Value |
| --- | --- |
| a | 1 |

The end.
`;

export const DEVELOPER_PAGES: readonly DeveloperPage[] = [
  { name: 'a Prettier-formatted README', source: PRETTIER_README, rewrittenLines: 9 },
  { name: '`*` and `+` lists, four-column nesting, repeated `1.`', source: STAR_LISTS, rewrittenLines: 9 },
  { name: 'setext headings, `***` rules and extra blank lines', source: SETEXT, rewrittenLines: 8 },
  { name: 'reference links with definitions at the end', source: REFERENCE_LINKS, rewrittenLines: 6 },
  { name: 'MDX with imports, expressions, comments and unknown components', source: MDX, rewrittenLines: 4 },
  { name: 'a component in a list item (#871) and attributes on emphasis (#575)', source: HTML_IN_LISTS, rewrittenLines: 4 },
  { name: 'a table without outer pipes and spaced rules', source: HAND_ALIGNED, rewrittenLines: 6 },
  { name: 'indented code, tasks and a tilde fence', source: INDENTED_CODE, rewrittenLines: 6 },
  { name: 'loose `*` lists with nested blocks', source: NESTED_LISTS, rewrittenLines: 4 },
  { name: 'blocks with no blank line between them, and no final newline', source: TIGHT_BLOCKS, rewrittenLines: 4 },
  { name: 'an Arabic README', source: ARABIC_README, rewrittenLines: 10 },
  { name: 'an Arabic page with mixed direction', source: ARABIC_MIXED, rewrittenLines: 6 },
  { name: 'a page that already round-trips', source: ROUND_TRIPS, rewrittenLines: 0 },
];
