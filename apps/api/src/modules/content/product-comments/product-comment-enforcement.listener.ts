/**
 * `trust.action` → a removed product comment (TASK-132 · `HOME-9`, `TS-2`).
 *
 * A product comment is reported as `entityType: 'comment'`, the catalogue
 * value event comments already use (PRD §12 q1235), so a `remove_content` on a
 * `comment` reaches this listener **and** `EventCommentEnforcementListener`.
 * Each applies the removal to its own table only; ids are UUIDs, so the one
 * that does not hold the row finds nothing and logs that.
 *
 * **Idempotent**: a comment already removed is left as it is, which is what a
 * redelivery produces. Nothing is rethrown — a throw would redeliver for ever
 * behind a failure that will not change.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { ProductComments } from './product-comments.service.js';

interface TrustActionPayload {
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

@Injectable()
export class ProductCommentEnforcementListener {
  private readonly logger = new Logger(ProductCommentEnforcementListener.name);

  constructor(private readonly comments: ProductComments) {}

  @OnDomainEvent('trust.action')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as TrustActionPayload;
    if (payload.action !== 'remove_content' || payload.targetType !== 'comment') return;
    if (typeof payload.targetId !== 'string') {
      this.logger.error('trust.action remove_content named no comment; not applied');
      return;
    }

    const reason = typeof payload.reason === 'string' ? payload.reason : 'Trust & Safety decision';
    const moderatorId = typeof payload.actorId === 'string' ? payload.actorId : null;
    try {
      const removed = await this.comments.applyRemoval(payload.targetId, moderatorId, reason);
      this.logger.log(
        removed
          ? `product comment ${payload.targetId} removed on a Trust & Safety decision`
          : `comment ${payload.targetId} is not a live product comment (already removed, or another module's)`,
      );
    } catch (error) {
      this.logger.error(
        `could not remove product comment ${payload.targetId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
