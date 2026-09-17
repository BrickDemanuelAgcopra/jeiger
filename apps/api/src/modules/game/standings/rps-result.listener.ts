/**
 * A decided match updates both players' statistics at once (`RPS-7`; P64).
 *
 * `rps.result` is this module's own event, consumed here so that a player who
 * opens their history a minute after the match sees the new row without
 * waiting for `rps.stats_cron`. The handler *recomputes* the two players from
 * `rps_games` rather than bumping a counter, so a redelivered envelope (the
 * bus is at-least-once) writes the same row twice and changes nothing — and
 * a failure is logged and acknowledged, because the nightly job recomputes
 * everyone anyway (the notification-listener posture, not the challenge
 * listener's rethrow: nothing is lost for good).
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { RpsStandingsService } from './rps-standings.service.js';

@Injectable()
export class RpsResultListener {
  private readonly logger = new Logger(RpsResultListener.name);

  constructor(private readonly standings: RpsStandingsService) {}

  @OnDomainEvent('rps.result')
  async onResult(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  /** The handler, answering which players it recomputed. */
  async handle(envelope: DomainEventEnvelope): Promise<readonly string[]> {
    const payload = (envelope.payload ?? {}) as { winnerId?: unknown; loserId?: unknown };
    const players = [payload.winnerId, payload.loserId].filter(
      (id): id is string => typeof id === 'string' && id.length > 0,
    );
    if (players.length === 0) return [];
    try {
      await this.standings.recomputeFor(players);
      return players;
    } catch (error) {
      this.logger.warn(
        `could not recompute statistics after ${envelope.subject.id}; the nightly job will: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return [];
    }
  }
}
