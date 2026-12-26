import type { MessageKey } from '@nibleaf/i18n';
import type { ImportRehearsal } from '@nibleaf/shared/import-rehearsal';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRepositoryRehearsal } from '../api/repository-rehearsal';
import { type GitbookImportRequest, gitbookImportRequest, type RepositoryImportFields } from '../model/repository-import';

/** A preview with the request it was made for, which is what Import then sends. */
type ShownRehearsal = { request: GitbookImportRequest; report: ImportRehearsal };

/**
 * Previews a GitBook import. The preview belongs to the panel it was asked for
 * in and to the fields as they were: closing the panel (another source, another
 * site) or editing a field (`clear`) drops it, and an answer that arrives after
 * that shows nothing.
 */
export function useRepositoryRehearsalCommand({ projectId, open }: { projectId: string; open: boolean }) {
  const rehearsal = useRepositoryRehearsal(projectId);
  const [shown, setShown] = useState<ShownRehearsal | null>(null);
  // What an answer must still match: a new object for each panel, edit and press.
  const current = useRef<object | null>(null);
  const clear = useCallback(() => {
    current.current = {};
    setShown(null);
  }, []);
  useEffect(() => {
    if (!open || !projectId) return;
    clear();
    return () => {
      current.current = null;
      setShown(null);
    };
  }, [projectId, open, clear]);

  const start = (
    fields: Omit<RepositoryImportFields, 'provider'>,
    report: { refused: (message: MessageKey) => void; failed: (error: unknown) => void },
  ) => {
    if (!current.current || rehearsal.isPending()) return;
    const { request, refusal } = gitbookImportRequest(projectId, fields);
    if (refusal) {
      report.refused(refusal);
      return;
    }
    clear();
    const asked = current.current;
    rehearsal.send(request).then(
      (answer) => {
        if (current.current === asked) setShown({ request, report: answer });
      },
      (error: unknown) => {
        if (current.current === asked) report.failed(error);
      },
    );
  };

  return { busy: rehearsal.pending, shown: shown?.request.projectId === projectId ? shown : null, start, clear };
}
