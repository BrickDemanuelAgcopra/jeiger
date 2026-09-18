/**
 * The registrations Snooze, Incognito and Review Before You Send make into
 * other modules' seams (P71 · `DATE-7`, `SOC-2`; ADR-079). Each does its work
 * in `onModuleInit` and is injected by nothing.
 *
 * - **`'dating'` in `LeaderboardVisibilityRegistry`** (profile, P64) — an
 *   incognito dater is kept off the public RPS boards, closing PRD §12 q363.
 *   Snooze is not a reason: it pauses dating, not the games somebody played.
 * - **`'review_before_send'` in `NoteReviewRegistry`** (this module, P68) —
 *   a Note is judged by the same `MESSAGE_REVIEW` decision as a chat message.
 *   A `warn` is returned to the client after the Note is recorded, the P68
 *   semantics; `require_edit` and `block` refuse it.
 * - **`subscription.changed` → Incognito** — a plan that stops granting
 *   `dating.incognito` turns it off (`DatingVisibilityService.onPlanChanged`).
 */

import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { LeaderboardVisibilityRegistry } from '../../profile/privacy/leaderboard-visibility.registry.js';
import {
  MESSAGE_REVIEW,
  type MessageReviewPort,
} from '../../social/messaging/review/message-review.port.js';
import { NoteReviewRegistry } from '../consumables/note-review.registry.js';
import { DatingVisibilityService } from './dating-visibility.service.js';
import { DatingVisibilityStore } from './dating-visibility.store.js';

@Injectable()
export class IncognitoLeaderboardContributor implements OnModuleInit {
  constructor(
    private readonly registry: LeaderboardVisibilityRegistry,
    private readonly store: DatingVisibilityStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({ name: 'dating', hiddenAmong: async (ids) => this.hiddenAmong(ids) });
  }

  async hiddenAmong(userIds: readonly string[]): Promise<ReadonlySet<string>> {
    const { incognito } = await this.store.hiddenCandidatesAmong(userIds, new Date());
    return incognito;
  }
}

@Injectable()
export class NoteReviewContributor implements OnModuleInit {
  constructor(
    private readonly registry: NoteReviewRegistry,
    @Inject(MESSAGE_REVIEW) private readonly review: MessageReviewPort,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'review_before_send',
      review: async (input) => {
        const verdict = await this.review.review({
          text: input.text,
          senderId: input.senderId,
          country: input.country,
          audience: 'consumer',
          surface: 'note',
        });
        return { outcome: verdict.outcome };
      },
    });
  }
}

@Injectable()
export class IncognitoPlanListener {
  private readonly logger = new Logger(IncognitoPlanListener.name);

  constructor(private readonly visibility: DatingVisibilityService) {}

  @OnDomainEvent('subscription.changed')
  async onSubscriptionChanged(envelope: DomainEventEnvelope): Promise<void> {
    const userId = accountOf(envelope);
    if (userId === undefined) return;
    try {
      await this.visibility.onPlanChanged(userId, envelope.id);
    } catch (error) {
      // Rethrown: a lapsed plan that kept its Incognito is the effect that
      // would otherwise be lost, so the envelope is redelivered.
      this.logger.warn(
        `could not re-check Incognito for ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw error;
    }
  }
}

/** The subject when it is the account, else `payload.userId` (the P26 envelope, either way). */
function accountOf(envelope: DomainEventEnvelope): string | undefined {
  if (envelope.subject.type === 'user') return envelope.subject.id;
  const userId = (envelope.payload as { userId?: unknown } | null | undefined)?.userId;
  return typeof userId === 'string' && userId.length > 0 ? userId : undefined;
}
