/**
 * The `notification-sms` queue.
 *
 * The body is whatever the template rendered, unchanged — no truncation. A
 * silently shortened SMS is one whose last words are missing, and the words at
 * the end of a message are the ones that carry the code or the link. A template
 * that produces four segments costs four segments and shows up in the provider
 * bill, which is where an operator will notice it and shorten the copy.
 */

import { Processor } from '@nestjs/bullmq';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { NotificationLogService } from '../notification-log.service.js';
import { NotificationMetrics } from '../notification-metrics.js';
import type { ChannelJob, DeliveryResult } from '../notification.types.js';
import { ThrottleGate } from '../pipeline/throttle.js';
import { SmsProviderRegistry } from '../providers/sms-provider.registry.js';
import { TemplateStore } from '../template-store.service.js';
import { ChannelProcessor } from './channel.processor.js';

@Processor('notification-sms')
export class SmsProcessor extends ChannelProcessor {
  protected readonly channel = 'sms' as const;

  constructor(
    queues: QueueService,
    templates: TemplateStore,
    throttle: ThrottleGate,
    log: NotificationLogService,
    metrics: NotificationMetrics,
    private readonly providers: SmsProviderRegistry,
  ) {
    super({ queues, templates, throttle, log, metrics });
  }

  protected async deliver(job: ChannelJob): Promise<DeliveryResult> {
    const to = job.recipient.phone;
    /* c8 ignore next 3 -- unreachable: the dispatcher logs `no_address` and
       never enqueues a job whose recipient has no phone number. */
    if (to === undefined) {
      throw new Error('An SMS job reached the processor with no recipient number.');
    }

    const result = await this.providers.send({
      to,
      body: job.body,
      // A template that names its own sender overrides the Messaging Service
      // pool — an alphanumeric sender id in the countries that require one.
      ...(job.sender === null ? {} : { from: job.sender }),
    });

    return {
      outcome: 'sent',
      provider: result.provider,
      ...(result.messageId === undefined ? {} : { providerMessageId: result.messageId }),
    };
  }
}
