/**
 * `trust.action` → a removed event comment (`TS-2`, `SOC-4`; P50 · TASK-050).
 *
 * `remove_content` joined `DELEGATED_ACTIONS` in P50: the content a case names
 * is a row some other module owns, and for `targetType: 'comment'` that module
 * is this one. The removal is `EventComments.applyRemoval` — the organizer's own
 * path — so a Trust & Safety removal and an organizer's look the same to a
 * reader, carry the moderator's reason on the row, and resolve the open
 * reports in the organizer's queue.
 *
 * **Idempotent**: a comment already removed is left as it is, which is what a
 * redelivery produces. A comment that does not exist (retention took it, or the
 * case named a stale id) is logged and dropped. Nothing is rethrown — a throw
 * would redeliver for ever behind a failure that will not change.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { EventComments } from './event-comments.service.js';

interface TrustActionPayload {
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

@Injectable()
export class EventCommentEnforcementListener {
  private readonly logger = new Logger(EventCommentEnforcementListener.name);

  constructor(private readonly comments: EventComments) {}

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
          ? `comment ${payload.targetId} removed on a Trust & Safety decision`
          : `comment ${payload.targetId} was already removed or no longer exists`,
      );
    } catch (error) {
      this.logger.error(
        `could not remove comment ${payload.targetId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
