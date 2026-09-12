/**
 * The `notification-push` queue.
 *
 * Unchanged by P34 except for the shape of a token, which is the claim P09's
 * adapter header made: *"Nothing else in this module moves — the processor, the
 * queue, the preference check and the log line are already the ones a real push
 * will use."* What moved is that `job.recipient.pushTargets` carries a platform
 * with each token, because `PushAdapter` splits the fan-out between FCM and
 * APNs and a bare string cannot say which vendor can reach it.
 *
 * A deployment with neither vendor's credentials still gets P09's behaviour:
 * `NoProviderConfiguredError`, which `ChannelProcessor` turns into an
 * `UnrecoverableError`, so the job dead-letters with the reason instead of
 * retrying five times.
 *
 * The deep link travels as **data**, not as a URL in the body: a push payload's
 * `data` map is what the mobile router reads to open the right screen, and
 * putting the link in the visible text would show the user a URL they cannot
 * usefully tap.
 */

import { Processor } from '@nestjs/bullmq';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { NotificationLogService } from '../notification-log.service.js';
import { NotificationMetrics } from '../notification-metrics.js';
import type { ChannelJob, DeliveryResult } from '../notification.types.js';
import { ThrottleGate } from '../pipeline/throttle.js';
import { NoProviderConfiguredError } from '../providers/provider.types.js';
import { PushAdapter } from '../providers/push.adapter.js';
import { TemplateStore } from '../template-store.service.js';
import { ChannelProcessor } from './channel.processor.js';

@Processor('notification-push')
export class PushProcessor extends ChannelProcessor {
  protected readonly channel = 'push' as const;

  constructor(
    queues: QueueService,
    templates: TemplateStore,
    throttle: ThrottleGate,
    log: NotificationLogService,
    metrics: NotificationMetrics,
    private readonly adapter: PushAdapter,
  ) {
    super({ queues, templates, throttle, log, metrics });
  }

  protected async deliver(job: ChannelJob): Promise<DeliveryResult> {
    if (!this.adapter.isConfigured()) throw new NoProviderConfiguredError('push');

    const tokens = job.recipient.pushTargets ?? [];
    /* c8 ignore next 3 -- unreachable: the dispatcher logs `no_address` when the
       recipient has no device. */
    if (tokens.length === 0) {
      throw new Error('A push job reached the processor with no device tokens.');
    }

    const result = await this.adapter.send({
      tokens,
      // A push has one line of prominent text and one of body; the subject is the
      // template's own title when it set one, and the first line of the body
      // otherwise, so a template author is not forced to write the same words twice.
      title: job.subject.length > 0 ? job.subject : firstLine(job.body),
      body: job.body,
      ...(job.linkApp === null ? {} : { data: { deepLink: job.linkApp } }),
    });

    return {
      outcome: 'sent',
      provider: this.adapter.name,
      ...(result.messageId === undefined ? {} : { providerMessageId: result.messageId }),
    };
  }
}

/** The first line of a body, for a push that has no subject of its own. */
export function firstLine(body: string): string {
  const [line] = body.split('\n');
  return (line ?? '').trim();
}
