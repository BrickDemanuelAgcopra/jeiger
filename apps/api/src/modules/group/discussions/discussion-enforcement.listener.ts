/**
 * `trust.action` → a removed group discussion or reply (`TS-2`, `GRP-4`; P50 ·
 * TASK-050).
 *
 * The `EventCommentEnforcementListener` arrangement for `targetType:
 * 'discussion'`: trust files the opening post and a reply under one entity
 * type, so `DiscussionService.applyRemoval` accepts either id. Idempotent; a
 * failure is logged and never rethrown.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { DiscussionService } from './discussion.service.js';

interface TrustActionPayload {
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

@Injectable()
export class DiscussionEnforcementListener {
  private readonly logger = new Logger(DiscussionEnforcementListener.name);

  constructor(private readonly discussions: DiscussionService) {}

  @OnDomainEvent('trust.action')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as TrustActionPayload;
    if (payload.action !== 'remove_content' || payload.targetType !== 'discussion') return;
    if (typeof payload.targetId !== 'string') {
      this.logger.error('trust.action remove_content named no discussion; not applied');
      return;
    }

    const reason = typeof payload.reason === 'string' ? payload.reason : 'Trust & Safety decision';
    const moderatorId = typeof payload.actorId === 'string' ? payload.actorId : null;
    try {
      const removed = await this.discussions.applyRemoval(payload.targetId, moderatorId, reason);
      this.logger.log(
        removed
          ? `discussion post ${payload.targetId} removed on a Trust & Safety decision`
          : `discussion post ${payload.targetId} was already removed or no longer exists`,
      );
    } catch (error) {
      this.logger.error(
        `could not remove discussion post ${payload.targetId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
