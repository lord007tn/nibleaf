/** What this reads of an operation. */
interface FinishedSync {
  kind: string;
  status: string;
  changedFiles: Array<{ status: string; page?: boolean; reason?: string }> | null;
}

/**
 * What a finished sync from Git did to the site's pages. Null for a commit, for
 * a sync that has not finished, and for one an older server ran: it does not
 * say which files are pages.
 */
export const gitSyncResult = ({ kind, status, changedFiles }: FinishedSync): { imported: number; skipped: number; unchanged: boolean } | null => {
  if (kind !== 'PULL' || status !== 'SUCCEEDED' || !changedFiles || changedFiles.some((file) => file.page === undefined)) return null;
  const pages = changedFiles.filter((file) => file.page);
  const withStatus = (wanted: string) => pages.filter((file) => file.status === wanted && file.reason !== 'path').length;
  return { imported: withStatus('added'), skipped: withStatus('skipped'), unchanged: pages.length === 0 };
};
