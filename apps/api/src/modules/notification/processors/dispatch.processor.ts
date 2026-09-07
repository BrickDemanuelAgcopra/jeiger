/* oxlint-disable no-await-in-loop -- the fan-out is sequential on purpose: a
   trigger to fifty invitees must not open fifty concurrent template lookups and
   preference reads against one pool. */
/**
 * Steps 2 to 8 of PDD §12, in order, for one trigger.
 *
 * ```
 * template lookup → audience → preference & suppression → localization
 * → render → channel fan-out → delay
 * ```
 *
 * Everything here is decided *before* anything is enqueued for delivery, and
 * that ordering is the design rather than an accident:
 *
 *  - **A refusal is logged, not dropped.** A recipient who is suppressed, opted
 *    out, out of audience or has no address for the channel produces a
 *    `notification_log` line saying which — and no channel job. "Why did this
 *    user not get the email?" is the question the log exists to answer, and a
 *    pipeline that silently skipped would leave it unanswerable.
 *  - **Rendering happens here, not in the channel worker.** What lands on a
 *    channel queue is finished text. An administrator editing copy therefore
 *    cannot change a message that has already been promised to a user, and a
 *    scheduled job that outlives a template deletion still sends what it said it
 *    would.
 *  - **One recipient's failure does not fail the others.** A trigger to fifty
 *    invitees where one render fails should send forty-nine and log one failure;
 *    throwing would retry the whole job and send those forty-nine again.
 *
 * The two things that are *not* decided here are the throttle and the provider:
 * both belong at delivery time, because a job that waits an hour in a batched
 * window must be throttled against the hour it is sent in, not the hour it was
 * queued in.
 */

import { Processor } from '@nestjs/bullmq';
import { UnrecoverableError, type Job } from 'bullmq';
import {
  notificationTemplate,
  type DeliveryOutcome,
  type NotificationCategory,
  type NotificationChannel,
} from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { addressFor, addressHash, recipientKey } from '../address.js';
import { NotificationLogService } from '../notification-log.service.js';
import { NotificationMetrics } from '../notification-metrics.js';
import type { ChannelJob, NotificationRecipient } from '../notification.types.js';
import type { DispatchJob } from '../notifications.service.js';
import { matchesAudience } from '../pipeline/audience.js';
import { buildDeepLinks } from '../pipeline/deep-links.js';
import { planDelay } from '../pipeline/delay-policy.js';
import { ANONYMOUS_DISPLAY_NAME, buildRenderValues } from '../pipeline/render-context.js';
import { renderBody, renderHandlebars } from '../pipeline/renderer.js';
import { PreferencesService } from '../preferences.service.js';
import { SuppressionService } from '../suppression.service.js';
import { TemplateStore, type ResolvedTemplate } from '../template-store.service.js';
import { createUnsubscribeToken } from '../unsubscribe-token.js';
import { channelQueueName } from './channel-queues.js';

/** The per-trigger values resolved once and reused for every recipient. */
interface DispatchContext {
  readonly notificationId: string;
  readonly trigger: DispatchJob['trigger'];
  readonly category: NotificationCategory;
  readonly transactional: boolean;
  readonly siteName: string;
  readonly scheme: string;
  readonly webBaseUrl: string;
}

@Processor('notification')
export class DispatchProcessor extends JeigerWorkerHost<DispatchJob, { enqueued: number }> {
  protected readonly queue = 'notification' as const;

  constructor(
    queues: QueueService,
    private readonly templates: TemplateStore,
    private readonly preferences: PreferencesService,
    private readonly suppression: SuppressionService,
    private readonly log: NotificationLogService,
    private readonly metrics: NotificationMetrics,
    private readonly config: ConfigStore,
    private readonly env: EnvService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<DispatchJob>): Promise<{ enqueued: number }> {
    const { notificationId, trigger } = job.data;

    const definition = notificationTemplate(trigger.templateKey);
    // A key that left the catalogue between the trigger and this job — a
    // rollback — is not worth five attempts: it will not come back.
    if (definition === undefined) {
      throw new UnrecoverableError(
        `"${trigger.templateKey}" is not a catalogued notification template.`,
      );
    }

    const [siteName, scheme, webBaseUrl] = await Promise.all([
      this.config.get('site.name'),
      this.config.get('notification.deep_link_scheme'),
      this.config.get('notification.web_base_url'),
    ]);

    const context: DispatchContext = {
      notificationId,
      trigger,
      category: definition.category,
      transactional: definition.transactional,
      siteName,
      scheme,
      webBaseUrl,
    };

    const channels = channelsFor(definition.channels, trigger.channels);
    let enqueued = 0;

    for (const recipient of trigger.recipients) {
      for (const channel of channels) {
        const sent = await this.dispatchOne(context, recipient, channel);
        if (sent) enqueued += 1;
      }
    }

    return { enqueued };
  }

  /** One (recipient, channel) pair through steps 2–8. Returns whether it was enqueued. */
  private async dispatchOne(
    context: DispatchContext,
    recipient: NotificationRecipient,
    channel: NotificationChannel,
  ): Promise<boolean> {
    const key = recipientKey(recipient);
    const address = addressFor(channel, recipient);

    const refuse = async (
      outcome: DeliveryOutcome,
      locale: string,
      error?: string,
    ): Promise<boolean> => {
      await this.log.record({
        notificationId: context.notificationId,
        recipientKey: key,
        templateKey: context.trigger.templateKey,
        category: context.category,
        channel,
        locale,
        outcome,
        provider: 'none',
        attempt: 0,
        ...(error === undefined ? {} : { error }),
        ...(address === undefined ? {} : { address }),
        ...(context.trigger.correlationId === undefined
          ? {}
          : { correlationId: context.trigger.correlationId }),
      });
      this.metrics.recordDelivery({
        channel,
        provider: 'none',
        outcome,
        template: context.trigger.templateKey,
      });
      return false;
    };

    // 2 — template lookup, and 5 — localization, in one call.
    const template = await this.templates.resolve(
      context.trigger.templateKey,
      channel,
      recipient.locale,
    );
    if (template === undefined) return refuse('no_template', recipient.locale ?? '');

    // 3 — audience.
    if (!matchesAudience(template.audienceRule, recipient)) {
      return refuse('out_of_audience', template.locale);
    }

    // The destination. `inbox` addresses a user id, so this also catches "no
    // account, so no inbox".
    if (address === undefined || address.length === 0) {
      return refuse('no_address', template.locale);
    }

    // 4a — preferences. Only a recipient with an account has any.
    if (recipient.userId !== undefined) {
      const verdict = await this.preferences.allows(
        recipient.userId,
        context.category,
        channel,
        context.transactional,
      );
      if (verdict === 'opted_out') return refuse('opted_out', template.locale);
    }

    // 4b — suppression. Nothing overrides it, transactional included.
    if (await this.suppression.isSuppressed(channel, address)) {
      return refuse('suppressed', template.locale);
    }

    // 6 — render.
    let rendered: ChannelJob;
    try {
      rendered = await this.render(context, recipient, channel, template, address);
    } catch (error) {
      // A template that will not render will not render on the next attempt
      // either — the body is a stored row and the values are on this job — so the
      // recipient is logged as failed and the fan-out continues. Throwing would
      // retry the whole trigger and re-send everyone who already succeeded.
      return refuse(
        'failed',
        template.locale,
        error instanceof Error ? error.message : String(error),
      );
    }

    // 7 and 8 — channel fan-out, with the delay policy deciding when, and whether
    // this is a fresh message or one that coalesces into an open batch window.
    const plan = planDelay(
      template.delayPolicy,
      { templateKey: context.trigger.templateKey, channel, recipientKey: key },
      Date.now(),
    );

    await this.queues.add<ChannelJob>(channelQueueName(channel), channel, rendered, {
      ...(plan.delayMs > 0 ? { delay: plan.delayMs } : {}),
      ...deliveryIdempotency(plan.jobId, context.trigger.idempotencyKey, channel, key),
    });

    return true;
  }

  /** Steps 5 and 6 for one channel: subject, body, links, unsubscribe. */
  private async render(
    context: DispatchContext,
    recipient: NotificationRecipient,
    channel: NotificationChannel,
    template: ResolvedTemplate,
    address: string,
  ): Promise<ChannelJob> {
    const templateId = `${template.key}:${channel}:${template.locale}:v${template.version}`;

    const links =
      template.deepLinkTpl === null
        ? { web: '', app: '' }
        : buildDeepLinks(
            renderHandlebars(
              `${templateId}:link`,
              template.deepLinkTpl,
              context.trigger.variables ?? {},
            ),
            context.scheme,
            context.webBaseUrl,
          );

    const base = buildRenderValues(
      context.trigger.variables,
      {
        siteName: context.siteName,
        deepLink: links.web,
        deepLinkApp: links.app,
        unsubscribeUrl: this.unsubscribeUrl(context, recipient, channel, address, template.key),
        displayName: ANONYMOUS_DISPLAY_NAME,
        subject: '',
      },
      recipient,
    );

    // The subject first, so the body can reuse it — an MJML `<mj-title>` should
    // say what the subject line says without the template repeating the words.
    const subject =
      template.subject.length === 0
        ? ''
        : renderHandlebars(`${templateId}:subject`, template.subject, base);

    const { body } = await renderBody(templateId, template.body, { ...base, subject }, channel);

    return {
      notificationId: context.notificationId,
      templateKey: template.key,
      templateVersion: template.version,
      category: context.category,
      channel,
      locale: template.locale,
      recipient,
      subject,
      body,
      linkWeb: links.web === '' ? null : links.web,
      linkApp: links.app === '' ? null : links.app,
      sender: template.sender,
      ...(context.trigger.correlationId === undefined
        ? {}
        : { correlationId: context.trigger.correlationId }),
    };
  }

  /**
   * The one-click unsubscribe URL, or `''`.
   *
   * Every non-transactional template carries one, which is what makes the
   * `List-Unsubscribe` header honest. A transactional message carries none:
   * "unsubscribe from your own verification email" is a link that, followed,
   * breaks the account.
   */
  private unsubscribeUrl(
    context: DispatchContext,
    recipient: NotificationRecipient,
    channel: NotificationChannel,
    address: string,
    templateKey: string,
  ): string {
    if (context.transactional) return '';

    const token = createUnsubscribeToken(
      {
        addressHash: addressHash(channel, address),
        channel,
        templateKey,
        ...(recipient.userId === undefined ? {} : { userId: recipient.userId }),
      },
      this.env.get('NOTIFICATION_UNSUBSCRIBE_SECRET'),
    );
    const origin = context.webBaseUrl.replace(/\/+$/u, '');
    return `${origin}/notifications/unsubscribe?token=${encodeURIComponent(token)}`;
  }
}

/**
 * Which channels this trigger actually fans out to.
 *
 * The intersection of the catalogue's channels and the caller's narrowing. The
 * catalogue is the ceiling: a caller asking for `sms` on a template the catalogue
 * gives no SMS row gets nothing, rather than a template lookup that always misses.
 */
export function channelsFor(
  catalogued: readonly NotificationChannel[],
  requested: readonly NotificationChannel[] | undefined,
): readonly NotificationChannel[] {
  if (requested === undefined) return catalogued;
  return catalogued.filter((channel) => requested.includes(channel));
}

/**
 * The delivery job's id.
 *
 * A batch window's id wins when there is one — that is what coalescing means.
 * Otherwise the trigger's own key is extended by the channel and the recipient:
 * one trigger delivered twice must not become two emails, and two channels of one
 * trigger must not collide on a single id. A trigger with no key gets none, and
 * relies on the dispatch job's own de-duplication upstream.
 */
export function deliveryIdempotency(
  batchJobId: string | undefined,
  triggerKey: string | undefined,
  channel: string,
  recipient: string,
): { idempotencyKey?: string } {
  if (batchJobId !== undefined) return { idempotencyKey: batchJobId };
  if (triggerKey === undefined) return {};
  return { idempotencyKey: `notif:${triggerKey}:${channel}:${recipient}` };
}
