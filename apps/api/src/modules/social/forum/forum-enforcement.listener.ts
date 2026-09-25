/**
 * `trust.action` → a removed Talk thread or reply (`TS-2`, `SOC-4`; P88b).
 *
 * The forum has **no second reader** — §19 gives the Business/Organizer column
 * "—" — so this listener and the Super Admin console are the only ways a
 * reported post comes down. `CASE_ENTITY_TYPES` names both kinds `talk_post`
 * (feature map §31's "Talk post"), so the id is tried as a thread and then as
 * a reply; the ids are uuids and cannot collide. Q&A's arrangement.
 *
 * **Idempotent**: a post already removed is left as it is, which is what a
 * redelivery produces. Nothing is rethrown — a throw would redeliver for ever
 * behind a failure that will not change, and a removal that failed is still an
 * open case a person can act on (P61's rule cuts the other way only for an
 * effect that would otherwise be lost for good).
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { ForumService } from './forum.service.js';

interface TrustActionPayload {
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

@Injectable()
export class ForumEnforcementListener {
  private readonly logger = new Logger(ForumEnforcementListener.name);

  constructor(private readonly forum: ForumService) {}

  @OnDomainEvent('trust.action')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as TrustActionPayload;
    if (payload.action !== 'remove_content' || payload.targetType !== 'talk_post') return;
    if (typeof payload.targetId !== 'string') {
      this.logger.error('trust.action remove_content named no Talk post; not applied');
      return;
    }

    const postId = payload.targetId;
    const reason = typeof payload.reason === 'string' ? payload.reason : 'Trust & Safety decision';
    const moderatorId = typeof payload.actorId === 'string' ? payload.actorId : null;

    try {
      const kind = await this.forum.kindOf(postId);
      if (kind === null) {
        this.logger.warn(`trust.action named Talk post ${postId}, which no longer exists`);
        return;
      }
      const removed = await this.forum.applyRemoval(kind, postId, moderatorId, reason);
      this.logger.log(
        removed
          ? `Talk ${kind} ${postId} removed on a Trust & Safety decision`
          : `Talk ${kind} ${postId} was already removed`,
      );
    } catch (error) {
      this.logger.error(
        `could not remove Talk post ${postId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
