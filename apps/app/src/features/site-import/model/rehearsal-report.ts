/**
 * An import preview as sections of rows: what the page shows and what the
 * Markdown file holds come from the same list. Pure; tested in
 * `rehearsal-report.test.ts`.
 */
import type { MessageKey } from '@nibleaf/i18n/message-ids';
import type { ImportRehearsal, ImportRehearsalBlock, ImportRehearsalList, ImportRehearsalSkipped } from '@nibleaf/shared/import-rehearsal';
import { MAX_REDIRECT_RULES } from '@nibleaf/shared/redirects';

// Server importer tests also use this report. Keep it independent of the browser runtime.
type RehearsalKey = Extract<MessageKey, `settings.import.rehearsal.${string}`>;

/** The page's own wording and formats. */
export type RehearsalWording = {
  t: (key: RehearsalKey, variables?: Record<string, string | number>) => string;
  number: (value: number) => string;
  dateTime: (value: string) => string;
  language: (code: string) => string;
};

export type RehearsalRow = {
  /** A page title. Everything else in a row but `notes` is an address, file or link, shown as written. */
  title?: string;
  code?: string;
  /** What `code` becomes. */
  to?: string;
  notes: string[];
  /** The repository file it is in. */
  file?: string;
};
export type RehearsalSection = {
  id: string;
  title: string;
  /** Shown open: something is lost, or the import can't run. */
  urgent: boolean;
  note?: string;
  rows: RehearsalRow[];
  /** The full count, when the server cut the list. */
  total: number;
};

const REDIRECT_NOTES = {
  no_destination: 'settings.import.rehearsal.noDestination',
  kept_existing: 'settings.import.rehearsal.keptExisting',
  over_limit: 'settings.import.rehearsal.overLimit',
  invalid: 'settings.import.rehearsal.invalid',
} as const satisfies Record<Exclude<ImportRehearsal['redirects'][number]['status'], 'applied'>, RehearsalKey>;
const BLOCK_NOTES = {
  openapi: 'settings.import.rehearsal.openapi',
  condition: 'settings.import.rehearsal.condition',
  unreadable_condition: 'settings.import.rehearsal.unreadableCondition',
  unclosed: 'settings.import.rehearsal.unclosed',
  unmatched: 'settings.import.rehearsal.unmatched',
  metadata: 'settings.import.rehearsal.metadata',
  variables: 'settings.import.rehearsal.variables',
  images: 'settings.import.rehearsal.imageSettings',
  unsupported: 'settings.import.rehearsal.unsupported',
  embed: 'settings.import.rehearsal.embed',
  nested_include: 'settings.import.rehearsal.nestedInclude',
  page_condition: 'settings.import.rehearsal.pageCondition',
  unreadable_settings: 'settings.import.rehearsal.unreadableSettings',
  parent_condition: 'settings.import.rehearsal.parentCondition',
  limited_include: 'settings.import.rehearsal.limitedInclude',
  no_index: 'settings.import.rehearsal.noIndex',
} as const satisfies Record<ImportRehearsalBlock['kind'], RehearsalKey>;
const SKIPPED_NOTES = {
  external: 'settings.import.rehearsal.skippedExternal',
  not_markdown: 'settings.import.rehearsal.notMarkdown',
  section_link: 'settings.import.rehearsal.sectionLink',
  duplicate: 'settings.import.rehearsal.duplicate',
  not_in_summary: 'settings.import.rehearsal.notListed',
  invalid_settings: 'settings.import.rehearsal.invalidSettings',
} as const satisfies Record<ImportRehearsalSkipped['reason'], RehearsalKey>;

export const rehearsalCounts = (report: ImportRehearsal, { t, number, language }: RehearsalWording): string => {
  const count = (status: ImportRehearsal['pages'][number]['status']) => number(report.pages.filter((page) => page.status === status).length);
  // A first import has nothing to compare with: its other counts could only be zero.
  if (report.pages.every((page) => page.status === 'new'))
    return t('settings.import.rehearsal.countsFirst', { added: count('new'), language: language(report.target.language) });
  return t('settings.import.rehearsal.counts', {
    added: count('new'),
    changed: count('changed'),
    same: count('identical'),
    language: language(report.target.language),
  });
};

/** Only pages at matching addresses are recreated. Removed pages go to Trash. */
export const recreatesPages = ({ target, pages }: ImportRehearsal): boolean => target.replaceExisting && pages.some((page) => page.status !== 'new');

/** The report's sections in reading order, without the empty ones. */
export const rehearsalSections = (report: ImportRehearsal, { t, number, dateTime, language }: RehearsalWording): RehearsalSection[] => {
  const edited = (date: string | undefined) => (date ? [t('settings.import.rehearsal.editedOn', { date: dateTime(date) })] : []);
  const total = (...lists: ImportRehearsalList[]) => lists.reduce((sum, list) => sum + (report.truncated?.[list] ?? report[list].length), 0);
  const redirects = [...report.redirects].sort(
    (a, b) => Number(b.hidden ?? false) - Number(a.hidden ?? false) || Number(b.status === 'applied') - Number(a.status === 'applied'),
  );
  const lost = report.pages.filter((page) => page.editedAt);
  // A page the site has already keeps its address.
  const moved = report.pages.filter((page) => page.status === 'new' && page.path !== page.plannedPath);
  // Every new or changed page, also those listed for their edits or address, so each list is as long as its count at the top.
  const pagesSection = (id: 'new' | 'changed', title: string): RehearsalSection => {
    const pages = report.pages.filter((page) => page.status === id);
    return { id, title, urgent: false, rows: pages.map(({ title, path }) => ({ title, code: path, notes: [] })), total: pages.length };
  };
  const sections: RehearsalSection[] = [
    {
      id: 'blockers',
      title: t('settings.import.rehearsal.blockers'),
      urgent: true,
      rows: report.blockers.map(({ kind, path, from }) => ({
        code: path,
        notes: [t(kind === 'too_large' ? 'settings.import.rehearsal.tooLarge' : 'settings.import.rehearsal.missing')],
        file: from,
      })),
      total: total('blockers'),
    },
    {
      id: 'edits',
      title: t('settings.import.rehearsal.edits'),
      urgent: true,
      rows: lost.map(({ title, path, editedAt }) => ({ title, code: path, notes: edited(editedAt) })),
      total: lost.length,
    },
    {
      id: 'removed',
      title: t(report.target.replaceExisting ? 'settings.import.rehearsal.trash' : 'settings.import.rehearsal.removed'),
      urgent: true,
      rows: report.removed.map((page) => ({
        title: page.title,
        code: page.path,
        notes: [
          ...(page.language ? [language(page.language)] : []),
          ...(page.comments > 0 ? [t('settings.import.rehearsal.comments', { count: number(page.comments) })] : []),
          ...edited(page.editedAt),
        ],
      })),
      total: total('removed'),
    },
    pagesSection('new', t('settings.import.rehearsal.newPages')),
    pagesSection('changed', t('settings.import.rehearsal.changedPages')),
    {
      id: 'addresses',
      title: t('settings.import.rehearsal.addresses'),
      note: t('settings.import.rehearsal.addressesNote'),
      urgent: false,
      rows: moved.map(({ title, plannedPath, path }) => ({ title, code: plannedPath, to: path, notes: [] })),
      total: moved.length,
    },
    {
      id: 'redirects',
      title: t('settings.import.rehearsal.redirects'),
      urgent: false,
      rows: redirects.map(({ from, to, status, hidden }) => ({
        code: from,
        to,
        notes: hidden
          ? [t('settings.import.rehearsal.toHidden')]
          : status === 'applied'
            ? []
            : [t(REDIRECT_NOTES[status], { limit: number(MAX_REDIRECT_RULES) })],
      })),
      total: total('redirects'),
    },
    {
      id: 'images',
      title: t('settings.import.rehearsal.images'),
      urgent: false,
      rows: report.images.map(({ page, reference, status }) => ({
        code: reference,
        notes: [t(status === 'missing' ? 'settings.import.rehearsal.missing' : 'settings.import.rehearsal.external')],
        file: page,
      })),
      total: total('images'),
    },
    {
      id: 'links',
      title: t('settings.import.rehearsal.links'),
      urgent: false,
      rows: [
        ...report.links.map(({ page, reference, hidden }) => ({
          code: reference,
          notes: hidden ? [t('settings.import.rehearsal.toHidden')] : [],
          file: page,
        })),
        ...report.anchors.map(({ page, target, fragment }) => ({
          code: `/${target}#${fragment}`,
          notes: [t('settings.import.rehearsal.noHeading')],
          file: page,
        })),
      ],
      total: total('links', 'anchors'),
    },
    {
      id: 'blocks',
      title: t('settings.import.rehearsal.blocks'),
      urgent: false,
      rows: report.blocks.map(({ page, kind, name, count }) =>
        kind === 'unreadable_condition' || kind === 'unclosed' || kind === 'unmatched'
          ? { notes: [t(BLOCK_NOTES[kind], { file: name ? `${name} (${page})` : page })] }
          : { code: name, notes: [t(BLOCK_NOTES[kind], { count: count ?? 1 })], file: page },
      ),
      total: total('blocks'),
    },
    {
      id: 'skipped',
      title: t('settings.import.rehearsal.skipped'),
      urgent: false,
      rows: report.skipped.map(({ path, reason }) => ({ code: path, notes: [t(SKIPPED_NOTES[reason])] })),
      total: total('skipped'),
    },
    {
      id: 'untranslated',
      title: t('settings.import.rehearsal.untranslated'),
      urgent: false,
      rows: report.untranslated.map(({ path, languages }) => ({ code: path, notes: languages.map(language) })),
      total: total('untranslated'),
    },
  ];
  return sections.filter((section) => section.rows.length > 0);
};

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
/** Repository text can hold any Markdown or HTML: show its characters, never their meaning. */
const plain = (value: string) => oneLine(value).replace(/[\\`*_{}[\]()<>#+!|~&]/g, '\\$&');
const code = (value: string) => {
  const text = oneLine(value);
  const fence = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length)) + 1);
  // A space keeps a backtick at either end apart from the fence.
  return text.startsWith('`') || text.endsWith('`') ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
};

/** The whole preview as a Markdown file, with every row. */
export const rehearsalMarkdown = (report: ImportRehearsal, wording: RehearsalWording): string => {
  const { t, number, dateTime } = wording;
  const { repo, revision } = report.source;
  const lines = [
    `# ${t('settings.import.rehearsal.title')}`,
    t('settings.import.rehearsal.source', { repo: code(repo), commit: code(revision), date: dateTime(report.createdAt) }),
    rehearsalCounts(report, wording),
    ...(recreatesPages(report) ? [t('settings.import.rehearsal.replaces')] : []),
  ];
  for (const section of rehearsalSections(report, wording)) {
    lines.push(`## ${section.title} (${number(section.total)})`);
    if (section.note) lines.push(section.note);
    lines.push(
      section.rows
        .map(({ title, code: from, to, notes, file }) => {
          const address = [from, to].flatMap((value) => (value ? [code(value)] : [])).join(' → ');
          const details = notes.map(plain).join(', ');
          return `- ${[title ? plain(title) : '', address, details ? `(${details})` : '', file ? code(file) : ''].filter(Boolean).join(' ')}`;
        })
        .join('\n'),
    );
    if (section.total > section.rows.length) {
      lines.push(t('settings.import.rehearsal.cut', { shown: number(section.rows.length), total: number(section.total) }));
    }
  }
  return `${lines.join('\n\n')}\n`;
};

/** `import-preview-handbook-1a2b3c4`, without an extension. */
export const rehearsalFileName = ({ source }: ImportRehearsal): string =>
  `import-preview-${source.repo.split('/')[1] ?? 'repository'}-${source.revision.slice(0, 7)}`;
