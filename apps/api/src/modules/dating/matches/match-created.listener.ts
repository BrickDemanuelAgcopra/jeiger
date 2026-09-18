/**
 * `dating.swiped {mutual: true}` → a match (P67 · `DATE-4`; ADR-075 §1).
 *
 * The swipe service publishes after commit and this subscribes — module A
 * acting on module B's decision through B's event, re-asking every
 * precondition through B's ports because a message can arrive late
 * (TASK-061's rule; `MatchService.createFromMutualLike` does the re-asking).
 * The create is idempotent, and a failure to make the row or its chat is
 * **rethrown** so the envelope is redelivered — the alternative is a mutual
 * like that never becomes a match, silently. Every skip is a named value for
 * the log and the tests.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { MatchService, type MatchCreationSkip } from './match.service.js';

export type MatchCreatedSkip = 'not_a_like' | 'not_mutual_yet' | 'malformed' | MatchCreationSkip;

@Injectable()
export class MatchCreatedListener {
  private readonly logger = new Logger(MatchCreatedListener.name);

  constructor(private readonly matches: MatchService) {}

  @OnDomainEvent('dating.swiped')
  async onSwiped(envelope: DomainEventEnvelope): Promise<void> {
    const outcome = await this.handle(envelope);
    if ('skipped' in outcome) this.logger.debug(`dating.swiped ${envelope.id}: ${outcome.skipped}`);
  }

  async handle(
    envelope: DomainEventEnvelope,
  ): Promise<
    { readonly matchId: string; readonly created: boolean } | { readonly skipped: MatchCreatedSkip }
  > {
    const payload = (envelope.payload ?? {}) as {
      actorId?: unknown;
      targetId?: unknown;
      action?: unknown;
      mutual?: unknown;
    };
    if (typeof payload.actorId !== 'string' || typeof payload.targetId !== 'string') {
      return { skipped: 'malformed' };
    }
    if (payload.action !== 'like') return { skipped: 'not_a_like' };
    if (payload.mutual !== true) return { skipped: 'not_mutual_yet' };

    // The window starts when the match is made, not when the like was — a
    // late envelope would otherwise create a match already half expired.
    const outcome = await this.matches.createFromMutualLike(payload.actorId, payload.targetId);
    if ('skipped' in outcome) return { skipped: outcome.skipped };
    return { matchId: outcome.match.id, created: outcome.created };
  }
}
