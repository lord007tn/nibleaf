import { ghostImportBody, gitbookImportBody, gitbookRehearsalBody, mintlifyImportBody } from '@nibleaf/validators';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { trackProjectEvent } from '@/actions/analytics';
import { type ImportSummary, importers, rehearseGitBookImport } from '@/actions/importers';
import { importFailure } from '@/actions/importers/import-failure';
import { type ImportProgress, startImportProgress } from '@/actions/importers/types';
import { createNotificationsForOrgMembers } from '@/actions/notifications';
import { badRequest } from '@/errors';
import { getContextOrganizationIdOrThrow, getContextUserOrThrow, type HonoEnv } from '@/lib/hono/context';
import { validator } from '@/lib/hono/validate';
import { limitImport } from './limit';
import importsRoutes from './routes';

/** Ghost exports ship the whole site in one JSON document — allow up to 15 MB. */
const GHOST_MAX_BODY_BYTES = 15 * 1024 * 1024;

/** Tell the acting admin's fellow members an import landed (bell inbox). Best-effort. */
const notifyImportCompleted = (projectId: string, actorUserId: string, source: string, summary: ImportSummary) =>
  createNotificationsForOrgMembers(
    projectId,
    {
      type: 'import_completed',
      params: { imported: summary.imported, updated: summary.updated, source },
      title: 'Content import completed',
      body: `${summary.imported} pages imported and ${summary.updated} updated from ${source}.`,
      href: `/app/projects/${projectId}`,
    },
    actorUserId,
  ).catch(() => undefined);

const trackedImport = async <T extends ImportSummary>(
  projectId: string,
  sourceType: 'ghost' | 'gitbook' | 'mintlify',
  run: (progress: ImportProgress) => Promise<T>,
): Promise<T> => {
  const started = performance.now();
  const progress = startImportProgress();
  const operationId = `${sourceType}-${crypto.randomUUID()}`;
  await trackProjectEvent(projectId, { name: 'import_started', sourceType, operationId }, { source: 'dashboard' }).catch(() => undefined);
  try {
    const result = await run(progress);
    await trackProjectEvent(
      projectId,
      {
        name: 'import_completed',
        sourceType,
        operationId,
        itemCount: result.imported + result.updated,
        durationMs: Math.round(performance.now() - started),
      },
      { source: 'dashboard' },
    ).catch(() => undefined);
    return result;
  } catch (error) {
    await trackProjectEvent(
      projectId,
      { name: 'import_failed', sourceType, operationId, outcomeReason: 'import_failed', durationMs: Math.round(performance.now() - started) },
      { source: 'dashboard' },
    ).catch(() => undefined);
    throw importFailure(error, { projectId, importer: sourceType, progress });
  }
};

// organizationId is the PROJECT's own org (resolved from :projectId by the guards),
// mirroring the project-settings module. Mounted under /projects/:projectId/settings/import.
const app = new Hono<HonoEnv>()
  .post('/mintlify', ...importsRoutes.mintlify, limitImport('mintlify'), validator('json', mintlifyImportBody), async (ctx) => {
    const organizationId = getContextOrganizationIdOrThrow();
    const user = getContextUserOrThrow();
    // Always present — the module is mounted under /projects/:projectId/settings/import.
    const projectId = ctx.req.param('projectId') ?? '';
    const summary = await trackedImport(projectId, 'mintlify', (progress) =>
      importers.mintlify.run({
        signal: ctx.req.raw.signal,
        locale: ctx.var.locale,
        organizationId,
        projectId,
        userId: user.id,
        input: ctx.req.valid('json'),
        progress,
      }),
    );
    await notifyImportCompleted(projectId, user.id, 'Mintlify', summary);
    return ctx.json({ data: summary }, 200);
  })
  .post('/gitbook', ...importsRoutes.gitbook, limitImport('gitbook'), validator('json', gitbookImportBody), async (ctx) => {
    const organizationId = getContextOrganizationIdOrThrow();
    const user = getContextUserOrThrow();
    const projectId = ctx.req.param('projectId') ?? '';
    const summary = await trackedImport(projectId, 'gitbook', (progress) =>
      importers.gitbook.run({ locale: ctx.var.locale, organizationId, projectId, userId: user.id, input: ctx.req.valid('json'), progress }),
    );
    await notifyImportCompleted(projectId, user.id, 'GitBook', summary);
    return ctx.json({ data: summary }, 200);
  })
  // Takes the import's own slot, so a preview and an import never run together on one site.
  .post('/gitbook/rehearsal', ...importsRoutes.gitbookRehearsal, limitImport('gitbook'), validator('json', gitbookRehearsalBody), async (ctx) => {
    const organizationId = getContextOrganizationIdOrThrow();
    const projectId = ctx.req.param('projectId') ?? '';
    const report = await rehearseGitBookImport({ organizationId, projectId, input: ctx.req.valid('json') }).catch((error: unknown) => {
      throw importFailure(error, { projectId, importer: 'gitbook', progress: startImportProgress('preview') });
    });
    return ctx.json({ data: report }, 200);
  })
  .post(
    '/ghost',
    ...importsRoutes.ghost,
    limitImport('ghost'),
    bodyLimit({
      maxSize: GHOST_MAX_BODY_BYTES,
      onError: () => {
        throw badRequest('The Ghost export is larger than 15 MB. Split the export and try again.', { reason: 'file_too_large' });
      },
    }),
    validator('json', ghostImportBody),
    async (ctx) => {
      const organizationId = getContextOrganizationIdOrThrow();
      const user = getContextUserOrThrow();
      const projectId = ctx.req.param('projectId') ?? '';
      const summary = await trackedImport(projectId, 'ghost', (progress) =>
        importers.ghost.run({ locale: ctx.var.locale, organizationId, projectId, userId: user.id, input: ctx.req.valid('json'), progress }),
      );
      await notifyImportCompleted(projectId, user.id, 'Ghost', summary);
      return ctx.json({ data: summary }, 200);
    },
  );

export default app;
