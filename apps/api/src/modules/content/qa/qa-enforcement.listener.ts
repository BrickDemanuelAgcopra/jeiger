/**
 * `trust.action` → a removed question or answer (`TS-2`, `QA-1`; P83a).
 *
 * Q&A is the one reportable surface with **no second reader**: a question is
 * about the listing, so its owner may not decide what stays visible (PRD §12
 * q558). That makes this listener the only way a reported Q&A post comes down,
 * rather than one of two — which is why it resolves the kind itself.
 *
 * ## One `CaseEntityType` for two tables
 *
 * `CASE_ENTITY_TYPES` already contained **`qa`** before this task, and it is
 * not split into `qa_question` / `qa_answer`: widening a catalogue that feeds
 * a `CHECK (… IN (${list(…)}))` needs a migration that drops and re-adds the
 * constraint on every existing database (P75's rule), and the whole benefit
 * would be saving one lookup. So the id is tried as a question and then as an
 * answer, and an id that is neither is logged and dropped.
 *
 * **Idempotent**: a post already removed is left as it is, which is what a
 * redelivery produces. Nothing is rethrown — a throw would redeliver for ever
 * behind a failure that will not change. (The P61 rule cuts the other way for
 * an effect that would otherwise be lost for good; a removal that failed is
 * still visible in the moderation queue, so a person can act on it.)
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { QaService } from './qa.service.js';
import { QaStore } from './qa.store.js';

interface TrustActionPayload {
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

@Injectable()
export class QaEnforcementListener {
  private readonly logger = new Logger(QaEnforcementListener.name);

  constructor(
    private readonly qa: QaService,
    private readonly store: QaStore,
  ) {}

  @OnDomainEvent('trust.action')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as TrustActionPayload;
    if (payload.action !== 'remove_content' || payload.targetType !== 'qa') return;
    if (typeof payload.targetId !== 'string') {
      this.logger.error('trust.action remove_content named no Q&A post; not applied');
      return;
    }

    const postId = payload.targetId;
    const reason = typeof payload.reason === 'string' ? payload.reason : 'Trust & Safety decision';
    const moderatorId = typeof payload.actorId === 'string' ? payload.actorId : null;

    try {
      const kind = await this.kindOf(postId);
      if (kind === null) {
        this.logger.warn(`trust.action named Q&A post ${postId}, which no longer exists`);
        return;
      }

      const removed = await this.qa.applyRemoval(kind, postId, moderatorId, reason);
      this.logger.log(
        removed
          ? `${kind} ${postId} removed on a Trust & Safety decision`
          : `${kind} ${postId} was already removed`,
      );
    } catch (error) {
      this.logger.error(
        `could not remove Q&A post ${postId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** A question first, then an answer. The ids are uuids, so they cannot collide. */
  private async kindOf(postId: string): Promise<'question' | 'answer' | null> {
    if ((await this.store.findQuestion(postId)) !== null) return 'question';
    if ((await this.store.findAnswer(postId)) !== null) return 'answer';
    return null;
  }
}
