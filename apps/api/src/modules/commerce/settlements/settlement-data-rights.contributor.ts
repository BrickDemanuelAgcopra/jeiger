/**
 * `AUTH-6` for settlements (P77 · `CS-8`; ADR-085).
 *
 * **A settlement is part of a financial record, so erasure unlinks rather than
 * deletes** — the gifts and `transactions` rule. The person's id comes off every
 * charge they were asked for, off every settlement they organized and off the
 * transition log; the shares, the amounts and the ledger rows stay. A
 * participant invited by address has no id here at all: their contact lives
 * with the event, whose own erasure owns it.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { chargeMoney } from './settlement.service.js';
import { SettlementStore } from './settlement.store.js';

@Injectable()
export class SettlementDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: SettlementStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'settlements',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detach(userId);
    return {
      removed: {},
      retained: {
        settlement_charges: detached.charges,
        settlements_organized: detached.organized,
      },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const charges = await this.store.chargesForPayer(userId, 1_000);
    const settlements = new Map(
      (await this.store.findMany([...new Set(charges.map((charge) => charge.settlementId))])).map(
        (row) => [row.id, row],
      ),
    );
    return {
      settlementCharges: charges.map((charge) => {
        const money = chargeMoney(charge);
        const settlement = settlements.get(charge.settlementId);
        return {
          id: charge.id,
          eventId: settlement?.eventId ?? null,
          currency: settlement?.currency ?? null,
          sharePct: charge.sharePct,
          amount: money.amount,
          refunded: money.refunded,
          status: charge.status,
          paidAt: charge.paidAt?.toISOString() ?? null,
          createdAt: charge.createdAt.toISOString(),
        };
      }),
    };
  }
}
