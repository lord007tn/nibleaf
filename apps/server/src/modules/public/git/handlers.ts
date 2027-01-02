import { timingSafeEqual } from 'node:crypto';
import { type GitConnection, prisma } from '@nibleaf/database';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { gitWebhookParams } from '@nibleaf/validators';
import { type Context, Hono } from 'hono';
import { clearClosedBranch, lockGitConnection } from '@/actions/git/pull-requests';
import {
  getConnectionWebhookSecret,
  getReadyGitPreview,
  processGitOperation,
  queueGitOperation,
  recordWebhookDelivery,
} from '@/actions/git/workflow';
import { extractPushBranch, getStoredGitConfig, runGitWebhookSync, verifyGitHubSignature, verifyGitLabToken } from '@/actions/git-webhook';
import { readGitWebhookSecret } from '@/actions/git-webhook-secret';
import { canReadPreviewFiles } from '@/actions/sites';
import { env } from '@/env';
import { AppError, badRequest, notFound } from '@/errors';
import { streamStoredAsset } from '@/lib/asset-stream';
import type { HonoEnv } from '@/lib/hono/context';
import { validator } from '@/lib/hono/validate';
import { previewUsesFile } from '@/lib/preview-files';
import gitRoutes from './routes';

const unauthorized = (message: string) => new AppError({ code: 'http:unauthorized', message });
const safeEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

type GitHubWebhookPayload = {
  ref?: string;
  repository?: { full_name?: string };
  action?: string;
  pull_request?: { number?: number; state?: string; head?: { ref?: string; sha?: string; repo?: { full_name?: string } }; base?: { ref?: string } };
  number?: number;
};

const parsePayload = (rawBody: string): GitHubWebhookPayload => {
  try {
    return JSON.parse(rawBody) as GitHubWebhookPayload;
  } catch {
    throw badRequest('Webhook body must be JSON (content type application/json).');
  }
};

const handleTwoWayGitHubWebhook = async (ctx: Context<HonoEnv>, connection: GitConnection, rawBody: string) => {
  const secret = getConnectionWebhookSecret(connection);
  if (!secret || !verifyGitHubSignature(rawBody, ctx.req.header('x-hub-signature-256'), secret)) {
    throw unauthorized('Invalid webhook signature.');
  }
  const event = ctx.req.header('x-github-event') ?? '';
  if (event === 'ping') return ctx.json({ data: { ok: true, event: 'ping' } }, 200);
  const deliveryId = ctx.req.header('x-github-delivery');
  if (!deliveryId || !/^[A-Za-z0-9-]{8,100}$/.test(deliveryId)) throw badRequest('Missing or invalid X-GitHub-Delivery id.');
  const payload = parsePayload(rawBody);
  if (payload.repository?.full_name?.toLowerCase() !== connection.repository.toLowerCase()) {
    throw unauthorized('Webhook repository does not match the configured connection.');
  }
  const delivery = await recordWebhookDelivery({ connectionId: connection.id, deliveryId, event, rawBody });

  let sourceRef: string | undefined;
  let pullRequestNumber: number | undefined;
  let sourceSha: string | undefined;
  if (event === 'push') {
    sourceRef = extractPushBranch(payload) ?? undefined;
    if (!sourceRef || ![connection.baseBranch, connection.headBranch].includes(sourceRef)) {
      await prisma.gitWebhookDelivery.update({ where: { id: delivery.id }, data: { status: 'IGNORED', processedAt: new Date() } });
      return ctx.json({ data: { ok: true, ignored: 'branch', branch: sourceRef ?? null } }, 200);
    }
  } else if (event === 'pull_request') {
    const action = payload.action ?? '';
    pullRequestNumber = payload.number ?? payload.pull_request?.number;
    if (action === 'closed' && pullRequestNumber) {
      const pullRequest = { connectionId: connection.id, number: pullRequestNumber };
      await prisma.$transaction(
        async (tx) => {
          await lockGitConnection(tx, connection.id);
          // GitHub can deliver a close again after the pull request reopened: it is carried out once.
          const { count } = await tx.gitWebhookDelivery.updateMany({
            where: { id: delivery.id, status: { not: 'PROCESSED' } },
            data: { status: 'PROCESSED', processedAt: new Date() },
          });
          if (count === 0) return;
          const [closed] = await tx.gitPullRequest.updateManyAndReturn({
            where: pullRequest,
            data: {
              state: 'closed',
              draft: false,
              lastSyncedAt: new Date(),
              headRepository: payload.pull_request?.head?.repo?.full_name,
            },
            select: { headBranch: true, headRepository: true },
          });
          if (closed) await clearClosedBranch(tx, connection, closed);
          await tx.gitPreview.updateMany({ where: { pullRequest, status: 'READY' }, data: { status: 'SUPERSEDED' } });
        },
        { timeout: 90_000, maxWait: 10_000 },
      );
      return ctx.json({ data: { ok: true, pullRequest: pullRequestNumber, state: 'closed' } }, 200);
    }
    if (!['opened', 'reopened', 'synchronize', 'ready_for_review', 'converted_to_draft'].includes(action)) {
      await prisma.gitWebhookDelivery.update({ where: { id: delivery.id }, data: { status: 'IGNORED', processedAt: new Date() } });
      return ctx.json({ data: { ok: true, ignored: 'action', action } }, 200);
    }
    if (payload.pull_request?.base?.ref !== connection.baseBranch) {
      await prisma.gitWebhookDelivery.update({ where: { id: delivery.id }, data: { status: 'IGNORED', processedAt: new Date() } });
      return ctx.json({ data: { ok: true, ignored: 'base' } }, 200);
    }
    sourceRef = payload.pull_request?.head?.ref;
    sourceSha = payload.pull_request?.head?.sha;
    if (!(sourceRef && pullRequestNumber)) throw badRequest('Pull request webhook is missing branch or number.');
  } else {
    await prisma.gitWebhookDelivery.update({ where: { id: delivery.id }, data: { status: 'IGNORED', processedAt: new Date() } });
    return ctx.json({ data: { ok: true, ignored: 'event', event } }, 200);
  }

  const operation = await queueGitOperation(connection.projectId, null, {
    idempotencyKey: `webhook-${deliveryId}`,
    kind: 'PULL',
    sourceRef,
    sourceSha,
    ...(pullRequestNumber && { sourceRepository: payload.pull_request?.head?.repo?.full_name ?? '' }),
    pullRequestNumber,
  });
  await prisma.gitWebhookDelivery.update({ where: { id: delivery.id }, data: { status: 'QUEUED', attempts: { increment: 1 } } });
  return ctx.json({ data: { accepted: true, operationId: operation.id, duplicate: delivery.duplicate } }, 202);
};

const app = new Hono<HonoEnv>()
  .post('/jobs/:operationId', ...gitRoutes.job, async (ctx) => {
    const provided = ctx.req.header('x-nibleaf-git-worker') ?? '';
    if (!env.GIT_WORKER_SECRET || !safeEqual(provided, env.GIT_WORKER_SECRET)) throw unauthorized('Invalid Git worker credential.');
    await processGitOperation(ctx.req.param('operationId'));
    return ctx.json({ data: { ok: true } }, 200);
  })
  .get('/previews/:token', ...gitRoutes.preview, async (ctx) => {
    const token = ctx.req.param('token');
    const preview = await getReadyGitPreview(token, ctx.req.raw.headers);
    ctx.header('Cache-Control', 'private, no-store');
    ctx.header('X-Robots-Tag', 'noindex, nofollow');
    // Where the preview page loads the site's files from. In report mode the
    // public address serves every file, also one the check below would miss.
    const filesUrl =
      env.PUBLISHED_FILES_CHECK === 'report' ? null : new URL(`/api/public/git/previews/${encodeURIComponent(token)}/files/`, env.APP_URL).href;
    return ctx.json({ data: { ...preview, filesUrl } }, 200);
  })
  // A file that a page of this preview shows, for whoever may open the preview.
  // Every refusal is the same, so it tells nothing about a file or a preview.
  .get('/previews/:token/files/*', ...gitRoutes.previewFile, async (ctx) => {
    const token = ctx.req.param('token');
    const headers = ctx.req.raw.headers;
    try {
      const key = decodeURIComponent(ctx.req.path.slice(ctx.req.path.indexOf('/files/') + '/files/'.length));
      const open = async () => (await getReadyGitPreview(token, headers)).snapshot as unknown as SiteSnapshot;
      if (await previewUsesFile({ token, key, headers, open, canRead: canReadPreviewFiles })) return await streamStoredAsset(ctx, key, true);
    } catch (error) {
      if (!(error instanceof URIError || (error instanceof AppError && error.status === 404))) throw error;
    }
    throw notFound('file');
  })
  .post('/webhook/:projectId', ...gitRoutes.webhook, validator('param', gitWebhookParams), async (ctx) => {
    const { projectId } = ctx.req.valid('param');
    const rawBody = await ctx.req.text();
    const twoWay = await prisma.gitConnection.findUnique({ where: { projectId } });
    if (twoWay) return handleTwoWayGitHubWebhook(ctx, twoWay, rawBody);

    // One-way webhooks use the website-owned configuration and original secret.
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { organizationId: true } });
    if (!project) throw notFound('project', { projectId });
    const git = await getStoredGitConfig(projectId);
    const stored = await readGitWebhookSecret(projectId);
    const secret = stored.secret;
    if (!secret) throw unauthorized('No webhook secret is configured for this project. Generate one in Settings → Git.');
    const githubEvent = ctx.req.header('x-github-event');
    const gitlabEvent = ctx.req.header('x-gitlab-event');
    let isPush: boolean;
    if (githubEvent !== undefined || ctx.req.header('x-hub-signature-256') !== undefined) {
      if (!verifyGitHubSignature(rawBody, ctx.req.header('x-hub-signature-256'), secret)) throw unauthorized('Invalid webhook signature.');
      isPush = githubEvent === 'push';
    } else if (gitlabEvent !== undefined || ctx.req.header('x-gitlab-token') !== undefined) {
      if (!verifyGitLabToken(ctx.req.header('x-gitlab-token'), secret)) throw unauthorized('Invalid webhook token.');
      isPush = gitlabEvent === 'Push Hook';
    } else {
      throw badRequest('Unrecognized webhook provider headers.');
    }
    if (githubEvent === 'ping') return ctx.json({ data: { ok: true, event: 'ping' } }, 200);
    if (!isPush) return ctx.json({ data: { ok: true, ignored: 'event' } }, 200);
    const pushedBranch = extractPushBranch(parsePayload(rawBody));
    const configuredBranch = git.branch?.trim() || 'main';
    if (pushedBranch !== configuredBranch) return ctx.json({ data: { ok: true, ignored: 'branch', branch: pushedBranch } }, 200);
    void runGitWebhookSync(project.organizationId, projectId, configuredBranch);
    return ctx.json({ data: { accepted: true, branch: configuredBranch, legacy: true } }, 202);
  });

export default app;
