/**
 * A decided match earns both players coins, and perhaps a free item
 * (P102a · `RPS-8`; `virtual_goods.earn_rules`).
 *
 * `rps.result` is this module's own event — the `RpsResultListener` shape.
 * Earning is idempotent per game and player (`earn:rps:<game>:<user>` is the
 * ledger row's unique key), so a redelivered envelope credits nothing twice.
 * A failure is logged and acknowledged: a missed participation reward is not
 * worth a redelivery loop, and nothing a person paid for is lost.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { VirtualGoodsService } from './virtual-goods.service.js';

@Injectable()
export class RpsEarnListener {
  private readonly logger = new Logger(RpsEarnListener.name);

  constructor(private readonly goods: VirtualGoodsService) {}

  @OnDomainEvent('rps.result')
  async onResult(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  async handle(envelope: DomainEventEnvelope): Promise<number> {
    const payload = (envelope.payload ?? {}) as {
      gameId?: unknown;
      winnerId?: unknown;
      loserId?: unknown;
      byForfeit?: unknown;
    };
    const { gameId, winnerId, loserId, byForfeit } = payload;
    if (typeof gameId !== 'string' || typeof winnerId !== 'string' || typeof loserId !== 'string') {
      return 0;
    }
    try {
      const outcomes = await this.goods.earnFromGame({
        gameId,
        winnerId,
        loserId,
        // Absent means unknown, and unknown earns nothing.
        byForfeit: byForfeit !== false,
      });
      return outcomes.length;
    } catch (error) {
      this.logger.warn(
        `could not credit earnings for game ${gameId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return 0;
    }
  }
}
