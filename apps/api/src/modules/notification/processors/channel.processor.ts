/**
 * Steps 9 to 12 of PDD §12, shared by all four channels:
 *
 * ```
 * throttle → provider adapter → delivery log → retry
 * ```
 *
 * One base class, four four-line subclasses. The channels differ only in which
 * adapter they call and what "no address" means for them; everything else — the
 * two counters, the log line, the metric, the classification of a failure as
 * retryable or not — has to be identical, and four copies of it would not stay
 * identical.
 *
 * **The throttle is checked here, not at dispatch.** A batched job can wait an
 * hour before it runs, and it must be counted against the window it is actually
 * sent in. Checking at enqueue time would let an hour's worth of queued digests
 * all pass a limit that was measured when they were queued.
 *
 * **A throttled or capped job is not retried.** It is a decision, not a failure:
 * retrying would re-check the same counters five times and then dead-letter a
 * message that was deliberately suppressed. It is logged with its outcome and
 * the job completes.
 *
 * **A provider failure *is* retried**, by throwing, which is BullMQ's contract
 * and `JeigerWorkerHost`'s: five attempts with jittered exponential backoff, then
 * the dead-letter queue. `NoProviderConfiguredError` is the exception — no
 * number of retries will configure a provider — so it becomes an
 * `UnrecoverableError` and dead-letters immediately with a message an operator
 * can act on.
 */

import { UnrecoverableError, type Job } from 'bullmq';
import type { DeliveryOutcome, NotificationChannel } from '@jeiger/contracts';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import type { QueueName } from '../../../infra/queue/queue.constants.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { addressFor, recipientKey } from '../address.js';
import { NotificationLogService } from '../notification-log.service.js';
import { NotificationMetrics } from '../notification-metrics.js';
import type { ChannelJob, DeliveryResult } from '../notification.types.js';
import { ThrottleGate } from '../pipeline/throttle.js';
import { NoProviderConfiguredError } from '../providers/provider.types.js';
import { PushTargetsUnusableError } from '../providers/push.adapter.js';
import { TemplateStore } from '../template-store.service.js';
import { channelQueueName } from './channel-queues.js';

/** What a subclass supplies. */
export interface ChannelDependencies {
  readonly queues: QueueService;
  readonly templates: TemplateStore;
  readonly throttle: ThrottleGate;
  readonly log: NotificationLogService;
  readonly metrics: NotificationMetrics;
}

export abstract class ChannelProcessor extends JeigerWorkerHost<ChannelJob, DeliveryResult> {
  protected readonly templates: TemplateStore;
  protected readonly throttle: ThrottleGate;
  protected readonly log: NotificationLogService;
  protected readonly metrics: NotificationMetrics;

  constructor(dependencies: ChannelDependencies) {
    super(dependencies.queues);
    this.templates = dependencies.templates;
    this.throttle = dependencies.throttle;
    this.log = dependencies.log;
    this.metrics = dependencies.metrics;
  }

  /** Which channel this processor drains. Must match its `@Processor()` queue. */
  protected abstract readonly channel: NotificationChannel;

  /**
   * Derived from the channel rather than declared again by each subclass.
   *
   * `JeigerWorkerHost` needs the queue name to dead-letter onto, and a second
   * declaration next to `channel` would be two facts that can disagree — a
   * dead-letter queue that does not match the queue the job came from is a
   * failure nobody notices until they go looking for the message.
   */
  protected get queue(): QueueName {
    return channelQueueName(this.channel);
  }

  /**
   * Hand the message to the provider.
   *
   * Throws on a vendor failure — that is what makes BullMQ retry. Returns the
   * provider's name and id on success.
   */
  protected abstract deliver(job: ChannelJob): Promise<DeliveryResult>;

  protected async handle(job: Job<ChannelJob>): Promise<DeliveryResult> {
    const data = job.data;
    const key = recipientKey(data.recipient);
    const address = addressFor(this.channel, data.recipient);
    const attempt = job.attemptsMade + 1;

    const record = async (result: DeliveryResult): Promise<DeliveryResult> => {
      await this.log.record({
        notificationId: data.notificationId,
        recipientKey: key,
        templateKey: data.templateKey,
        category: data.category,
        channel: this.channel,
        locale: data.locale,
        outcome: result.outcome,
        provider: result.provider,
        attempt,
        ...(result.providerMessageId === undefined
          ? {}
          : { providerMessageId: result.providerMessageId }),
        ...(result.error === undefined ? {} : { error: result.error }),
        ...(address === undefined ? {} : { address }),
        ...(data.correlationId === undefined ? {} : { correlationId: data.correlationId }),
      });
      this.metrics.recordDelivery({
        channel: this.channel,
        provider: result.provider,
        outcome: result.outcome,
        template: data.templateKey,
      });
      return result;
    };

    // Step 9 — throttle. The rules come from the *current* template row rather
    // than from the job, so an operator can throttle a template that is already
    // queued, which is exactly what happens when a bad loop is discovered.
    const decision = await this.checkThrottles(data, key);
    if (decision !== undefined) {
      return record({ outcome: decision, provider: 'none' });
    }

    // Steps 10 and 11 — provider, then log.
    try {
      return await record(await this.deliver(data));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await record({ outcome: 'failed', provider: this.providerNameFor(error), error: message });

      if (isUnrecoverable(error)) {
        // No number of retries configures a provider, and none revives an
        // uninstalled app. Dead-letter now, with the reason, rather than four
        // more attempts and a longer wait for the same answer.
        throw new UnrecoverableError(message);
      }
      // Step 12 — retry. `JeigerWorkerHost` dead-letters on the final attempt.
      throw error;
    }
  }

  /**
   * The two counters. Returns the outcome that stops the send, or `undefined`.
   *
   * The order matters: the template-wide throttle is checked first, so a burst
   * that is going to be rejected anyway does not consume every recipient's
   * personal frequency budget on the way.
   */
  private async checkThrottles(
    data: ChannelJob,
    key: string,
  ): Promise<DeliveryOutcome | undefined> {
    const template = await this.templates.resolve(data.templateKey, this.channel, data.locale);
    // A template deleted or disabled while this job waited: the message was
    // already promised and is already rendered, so it is *not* dropped — the
    // rules simply no longer exist to check.
    if (template === undefined) return undefined;

    const now = Date.now();
    const global = await this.throttle.allowTemplate(
      template.throttle,
      { templateKey: data.templateKey, channel: this.channel },
      now,
    );
    if (!global.allowed) return 'throttled';

    const perRecipient = await this.throttle.allowRecipient(
      template.frequencyCap,
      { templateKey: data.templateKey, channel: this.channel, recipientKey: key },
      now,
    );
    return perRecipient.allowed ? undefined : 'capped';
  }

  /**
   * Which provider a failure should be attributed to.
   *
   * `none` when nothing was configured, and the channel's own name otherwise:
   * the email registry already records per-adapter failures itself, so
   * attributing the *job's* failure to one of them again would double-count it
   * in the "delivery success by provider" panel.
   */
  private providerNameFor(error: unknown): string {
    return error instanceof NoProviderConfiguredError ? 'none' : this.channel;
  }
}

/**
 * Failures no retry can fix.
 *
 * `NoProviderConfiguredError` is P09's — a missing API key is not a transient
 * fault. `PushTargetsUnusableError` is P34's and has the same shape: every one
 * of the recipient's devices was rejected as permanently gone, the rows are now
 * disabled, and four more attempts would collect four more rejections. The
 * *next* trigger for this recipient logs `no_address`, which is the honest
 * answer rather than a dead-letter per notification.
 */
function isUnrecoverable(error: unknown): boolean {
  return error instanceof NoProviderConfiguredError || error instanceof PushTargetsUnusableError;
}
