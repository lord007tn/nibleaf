import type { Locale } from '@nibleaf/i18n/locales';
import type { ImportFidelityIssue } from './import-fidelity';
import { importLocation, importName } from './repository-file';
/**
 * Content-importer framework: one-way imports from other documentation
 * systems into a project's pages. Each source implements `ImporterSource`
 * and registers itself in `./index.ts`; new systems (GitBook, Docusaurus,
 * ReadMe, …) slot in by adding an id here and a module next to the others.
 *
 * This module is intentionally pure (no prisma / fetch / `@/…` imports) so
 * mapping logic and unit tests can share it without a database.
 */

/** Known import sources. Extend this union when adding a new importer. */
export type ImporterSourceId = 'mintlify' | 'ghost' | 'gitbook' | 'docusaurus' | 'readme';

/** What every importer reports back — shown to the user as-is. */
export interface ImportSummary {
  imported: number;
  updated: number;
  skipped: number;
  /** Remote media copied into project storage by importers that support it. */
  assetsImported?: number;
  trashed?: number;
  /** Remote media left at its source URL because it could not be migrated. */
  assetsSkipped?: number;
  /** Non-fatal issues (unmatched nav entries, unparseable files, config keys kept). */
  warnings: string[];
  fidelityIssues?: ImportFidelityIssue[];
}

/** How far an import got, for the answer and the log when it fails. */
export interface ImportProgress {
  /** Reading the draft, reading the source, creating pages, or putting them in the draft; or making a preview. */
  stage: 'draft' | 'source' | 'pages' | 'promote' | 'preview';
  /** Something outside the import's own temporary version may already be different. */
  mayHaveChanged: boolean;
}

export const startImportProgress = (stage: ImportProgress['stage'] = 'draft'): ImportProgress => ({ stage, mayHaveChanged: false });

/** Everything an importer needs to run: the tenant scope plus its validated input. */
interface ImporterContext<TInput = unknown> {
  organizationId: string;
  projectId: string;
  /** Who runs it: the author of the history entries it leaves. */
  userId?: string;
  locale?: Locale;
  input: TInput;
  /** Kept up to date while it runs. */
  progress?: ImportProgress;
  signal?: AbortSignal;
}

/** A single import source (Mintlify, Ghost, …). */
export interface ImporterSource<TInput = unknown> {
  id: ImporterSourceId;
  run(ctx: ImporterContext<TInput>): Promise<ImportSummary>;
}

export const emptySummary = (): ImportSummary => ({ imported: 0, updated: 0, skipped: 0, warnings: [] });

/** Keep each occurrence, even when two destinations differ only in their query. */
export const importResult = (summary: ImportSummary): ImportSummary => {
  if (summary.fidelityIssues) {
    summary.fidelityIssues = summary.fidelityIssues.map(({ kind, page, reference }) => ({
      kind,
      page: importName(page),
      reference: importLocation(reference),
    }));
  }
  return summary;
};
