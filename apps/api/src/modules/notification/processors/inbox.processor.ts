/**
 * The `notification-inbox` queue.
 *
 * The one channel with no vendor: delivery is a row in PostgreSQL, and it goes
 * through a queue anyway. That is deliberate rather than ceremonial — putting it
 * on the same path as the other three is what gives it the same throttle, the
 * same frequency cap, the same delivery log line and the same retry on a
 * transient database failure, without the inbox needing a second implementation
 * of any of them.
 *
 * Both deep links are stored, so the same item opens the right screen on the web
 * and in the app (PDD §12).
 */

import { Processor } from '@nestjs/bullmq';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { InboxService } from '../inbox.service.js';
import { NotificationLogService } from '../notification-log.service.js';
import { NotificationMetrics } from '../notification-metrics.js';
import type { ChannelJob, DeliveryResult } from '../notification.types.js';
import { ThrottleGate } from '../pipeline/throttle.js';
import { TemplateStore } from '../template-store.service.js';
import { ChannelProcessor } from './channel.processor.js';
import { firstLine } from './push.processor.js';

@Processor('notification-inbox')
export class InboxProcessor extends ChannelProcessor {
  protected readonly channel = 'inbox' as const;

  constructor(
    queues: QueueService,
    templates: TemplateStore,
    throttle: ThrottleGate,
    log: NotificationLogService,
    metrics: NotificationMetrics,
    private readonly inbox: InboxService,
  ) {
    super({ queues, templates, throttle, log, metrics });
  }

  protected async deliver(job: ChannelJob): Promise<DeliveryResult> {
    const userId = job.recipient.userId;
    /* c8 ignore next 3 -- unreachable: an inbox item is addressed by user id, and
       the dispatcher logs `no_address` when there is none. */
    if (userId === undefined) {
      throw new Error('An inbox job reached the processor with no user id.');
    }

    await this.inbox.deliver({
      notificationId: job.notificationId,
      userId,
      templateKey: job.templateKey,
      category: job.category,
      title: job.subject.length > 0 ? job.subject : firstLine(job.body),
      body: job.body,
      linkWeb: job.linkWeb,
      linkApp: job.linkApp,
    });

    return {
      outcome: 'sent',
      provider: 'inbox',
      // The notification id *is* the item's identity here — `(notification_id,
      // user_id)` is unique — so the log can point at the row without a second
      // read to fetch a generated uuid.
      providerMessageId: job.notificationId,
    };
  }
}
