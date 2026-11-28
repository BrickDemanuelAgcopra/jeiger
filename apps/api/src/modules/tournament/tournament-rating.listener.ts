/**
 * `tournament.match.final` (this module's own announcement) — a result became
 * final, so the JEIGER rating records the match (TASK-248d, `TRN-12`, q1453).
 *
 * The listener only enqueues: one `tournament-rating-record` job keyed on the
 * match id, so a redelivered envelope is a no-op at the queue, and the worker's
 * insert is keyed on the match id too. A failure is rethrown so the envelope is
 * retried; the tournament sweep records any final match that never arrives.
 */

import { Injectable } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../infra/event-bus/on-domain-event.decorator.js';
import { TournamentRatingService } from './tournament-rating.service.js';

@Injectable()
export class TournamentRatingListener {
  constructor(private readonly ratings: TournamentRatingService) {}

  @OnDomainEvent('tournament.match.final')
  async onFinal(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as { matchId?: unknown };
    if (typeof payload.matchId !== 'string') return;
    if (!(await this.ratings.enabled())) return;
    await this.ratings.enqueueRecord(payload.matchId);
  }
}
