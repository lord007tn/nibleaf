import type { SendEmailJobData } from '@nibleaf/bullmq/jobs/email';
import { prisma } from '@nibleaf/database';
import { createLogger } from '@nibleaf/logger';
import type { Job } from 'bullmq';
import nodemailer from 'nodemailer';
import { ServerClient } from 'postmark';
import { env } from '@/env';
import { resolveEmailDelivery } from './email-delivery';
import { authEmailSkipReason } from './email-expiry';
import { postmarkPrivacyOptions } from './email-options';

const log = createLogger({ processor: 'email' });

const recordDelivery = async (job: Job<SendEmailJobData>, deliveryFailedAt: Date | null) => {
  const id = job.data.readerInvitationId;
  if (!id) return;
  try {
    await prisma.readerInvitation.updateMany({ where: { id }, data: { deliveryFailedAt } });
  } catch {
    // A bookkeeping failure must not send an already delivered email twice.
    log.error({ jobId: job.id }, 'Could not update invitation delivery');
  }
};

// BullMQ rejects a deferred failure before calling the processor.
export const recordDeferredEmailFailure = async (job: Job<SendEmailJobData> | undefined) => {
  if (job?.deferredFailure) await recordDelivery(job, new Date());
};

/**
 * Deliver an email. Postmark is preferred when configured; SMTP remains a
 * generic fallback for self-hosters. Required delivery fails closed when no
 * provider is configured so BullMQ can retry and surface the outage.
 */
export async function handleEmailJobs(job: Job<SendEmailJobData>): Promise<{ sent: boolean }> {
  const scope = job.data.teamAccess;
  if (scope) {
    const member = await prisma.member.findFirst({
      where: {
        userId: scope.userId,
        user: { email: job.data.to, banned: false, suspendedAt: null },
        organization: { projects: { some: { id: scope.projectId } } },
        OR: [
          { orgRole: { in: ['owner', 'admin'] } },
          { orgRole: 'member', projectGrants: { some: { projectId: scope.projectId, ...(scope.minimumRole === 'admin' ? { role: 'admin' } : {}) } } },
        ],
      },
      select: { user: { select: { preference: { select: { notifications: true } } } } },
    });
    if (!member) return { sent: false };
    const preferences = member.user.preference?.notifications as Record<string, unknown> | undefined;
    if (scope.notificationId && preferences?.[scope.notificationId] === false) return { sent: false };
  }
  const skipReason = authEmailSkipReason(job.data, job.timestamp);
  if (skipReason) {
    log.info({ jobId: job.id, reason: skipReason }, 'auth email skipped before delivery');
    return { sent: false };
  }
  if (job.data.auth?.existingUserOnly) {
    const user = await prisma.user.findUnique({ where: { email: job.data.to.toLowerCase() }, select: { id: true } });
    if (!user) return { sent: false };
  }
  const { to, subject, html, text } = job.data;
  const delivery = resolveEmailDelivery({
    postmarkApiKey: env.POSTMARK_API_KEY,
    smtpUrl: env.SMTP_URL,
    required: env.EMAIL_DELIVERY_REQUIRED,
  });

  try {
    if (delivery.provider === 'postmark' && env.POSTMARK_API_KEY) {
      const client = new ServerClient(env.POSTMARK_API_KEY);
      const response = await client.sendEmail({
        From: env.EMAIL_FROM,
        To: to,
        Subject: subject,
        HtmlBody: html,
        TextBody: text,
        ...postmarkPrivacyOptions,
        ...(env.POSTMARK_MESSAGE_STREAM ? { MessageStream: env.POSTMARK_MESSAGE_STREAM } : {}),
      });
      log.info({ jobId: job.id, messageId: response.MessageID, provider: 'postmark' }, 'email sent');
      await recordDelivery(job, null);
      return { sent: true };
    }

    if (!delivery.provider) {
      if (delivery.required) {
        throw new Error('Email delivery is required, but neither POSTMARK_API_KEY nor SMTP_URL is configured.');
      }

      await recordDelivery(job, new Date());
      log.info({ jobId: job.id }, 'email delivery is optional and no provider is configured');
      return { sent: false };
    }

    if (!env.SMTP_URL) {
      throw new Error('SMTP was selected but SMTP_URL is unavailable.');
    }

    const transport = nodemailer.createTransport(env.SMTP_URL);
    const response = await transport.sendMail({ from: env.EMAIL_FROM, to, subject, html, text });
    log.info({ jobId: job.id, messageId: response.messageId, provider: 'smtp' }, 'email sent');
    await recordDelivery(job, null);
    return { sent: true };
  } catch (error) {
    if (job.data.readerInvitationId && job.attemptsMade + 1 >= (job.opts.attempts || 1)) await recordDelivery(job, new Date());
    log.error({ jobId: job.id, provider: delivery.provider ?? 'none' }, 'email delivery failed');
    throw error;
  }
}
