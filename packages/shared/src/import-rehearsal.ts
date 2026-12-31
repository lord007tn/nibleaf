/**
 * What an import would do to a site, worked out without writing anything. The
 * server builds it, the dashboard shows it and saves it as JSON or Markdown.
 * Types and constants only.
 */

/** How many pages one import may create, counting navigation groups. The importers stop at it and the dashboard states it. */
export const MAX_IMPORT_FILES = 500;

/** Long lists are cut here; `truncated` then holds the full count. */
export const IMPORT_REHEARSAL_LIST_LIMIT = 2000;

export type ImportRehearsalBlocker = {
  kind: 'page' | 'include' | 'too_large';
  path: string;
  /** The repository file that names it. */
  from?: string;
};
export type ImportRehearsalPageChange = 'title' | 'text' | 'images' | 'details' | 'order';
export type ImportRehearsalRedirectStatus = 'applied' | 'no_destination' | 'kept_existing' | 'over_limit' | 'invalid';
export type ImportRehearsalBlock = {
  page: string;
  /** Imported as hidden: `page_condition` for a condition on the page, `unreadable_settings` when the settings at the top of its file
   *  can't be read, and `parent_condition` for either of these on a page above it.
   *  `limited_include`: the text of file `name` is left out of the page for the same reason. The list's limit never cuts these or `no_index`. */
  kind:
    | 'openapi'
    | 'condition'
    | 'unreadable_condition'
    | 'unclosed'
    | 'unmatched'
    | 'metadata'
    | 'variables'
    | 'images'
    | 'unsupported'
    | 'embed'
    | 'nested_include'
    | 'page_condition'
    | 'unreadable_settings'
    | 'parent_condition'
    | 'limited_include'
    | 'no_index';
  name?: string;
  /** Blocks for conditions, affected pages for other grouped omissions. */
  count?: number;
};
export type ImportRehearsalSkipped = {
  path: string;
  reason: 'external' | 'not_markdown' | 'section_link' | 'duplicate' | 'not_in_summary' | 'invalid_settings';
};

export interface ImportRehearsalPage {
  /** The repository file. */
  source: string;
  title: string;
  /** The address the repository's navigation asks for, before pages that share one are told apart. */
  plannedPath: string;
  /** The address after the import. */
  path: string;
  status: 'new' | 'identical' | 'changed';
  changes?: ImportRehearsalPageChange[];
  /** The last dashboard edit since an import wrote the page, which this import would overwrite. */
  editedAt?: string;
}

export interface ImportRehearsal {
  version: 1;
  provider: 'gitbook';
  createdAt: string;
  source: { repo: string; ref: string; revision: string; folder?: string; siteUrl?: string };
  target: { language: string; replaceExisting: boolean };
  /** Sent back with Import, so it imports exactly what was previewed. `options` stands for every choice the preview was made with. */
  guard: { revision: string; draft: string; language: string; options: string };
  /** False while there are blockers. */
  importable: boolean;
  blockers: ImportRehearsalBlocker[];
  pages: ImportRehearsalPage[];
  /** Current pages with no counterpart after the import. `language` is set for pages outside the target language. */
  removed: Array<{ title: string; path: string; language?: string; comments: number; audienceGrants: number; editedAt?: string }>;
  redirects: Array<{ from: string; to: string; status: ImportRehearsalRedirectStatus /** It leads to a page imported as hidden. */; hidden?: true }>;
  images: Array<{ page: string; reference: string; status: 'missing' | 'external' }>;
  /** `hidden`: the file of the page the link leads to, which is imported as hidden. Without it, no page answers the link. */
  links: Array<{ page: string; reference: string; hidden?: string }>;
  /** Links to a heading that the target page does not have. */
  anchors: Array<{ page: string; target: string; fragment: string }>;
  blocks: ImportRehearsalBlock[];
  skipped: ImportRehearsalSkipped[];
  untranslated: Array<{ path: string; languages: string[] }>;
  truncated?: Partial<Record<ImportRehearsalList, number>>;
}

export type ImportRehearsalList = 'blockers' | 'removed' | 'redirects' | 'images' | 'links' | 'anchors' | 'blocks' | 'skipped' | 'untranslated';
