/**
 * `review.created` → "look at this listing's digest" (P84b · `AI-1`, `BIZ-6`).
 *
 * It **enqueues and returns**. Nothing is decided here: whether the listing has
 * enough reviews, whether its digest is old enough to rebuild and whether the
 * count has moved far enough to pay for one are `businessDigestAction`'s, asked
 * inside the job. A listener that decided would be a second copy of the rule
 * running in `api-core`, where the model call it is deciding about cannot even
 * happen.
 *
 * **It never rethrows.** The review is committed and the API has answered; a
 * lost enqueue costs a digest that stays as it is until the nightly sweep
 * reaches it, which is the whole reason that sweep exists. Compare
 * `RpsChallengeListener`, which *does* rethrow — there the effect would be lost
 * for good.
 *
 * Only `entityType: 'business'`. `REV-1` puts reviews on products, events and
 * groups too, and none of those has a digest.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import {
  BUSINESS_DIGEST_QUEUE,
  DIGEST_REBUILD_JOB,
  digestRebuildKey,
  type DigestRebuildJob,
} from './business-digest.jobs.js';

interface ReviewCreatedPayload {
  readonly entityType?: unknown;
  readonly entityId?: unknown;
}

@Injectable()
export class BusinessDigestListener {
  private readonly logger = new Logger(BusinessDigestListener.name);

  constructor(private readonly queues: QueueService) {}

  @OnDomainEvent('review.created')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as ReviewCreatedPayload;
    if (payload.entityType !== 'business' || typeof payload.entityId !== 'string') return;

    const businessId = payload.entityId;
    try {
      await this.queues.add<DigestRebuildJob>(
        BUSINESS_DIGEST_QUEUE,
        DIGEST_REBUILD_JOB,
        { businessId },
        { idempotencyKey: digestRebuildKey(businessId, new Date()) },
      );
    } catch (error) {
      this.logger.warn(
        `Could not enqueue a digest rebuild for ${businessId}; the sweep will reach it: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
