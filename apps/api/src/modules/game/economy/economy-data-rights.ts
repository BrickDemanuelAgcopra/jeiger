/**
 * The economy's registration into `DataRightsRegistry` (`AUTH-6`; P102a).
 *
 * **Erasure** deletes the inventory, the equips and the balance snapshot,
 * detaches `user_id` from the append-only `coin_ledger` (the one UPDATE its
 * trigger allows — a financial record is unlinked, never destroyed, the P68
 * wallet precedent), and detaches the person as the sender of gifts other
 * people keep. What an unspent balance is owed on deletion is legal checklist
 * B5, still open (PRD §12 q1017).
 *
 * **Export** is the person's balance, ledger, inventory and equips.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { VirtualGoodsStore } from './virtual-goods.store.js';

@Injectable()
export class EconomyDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: VirtualGoodsStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'game_economy',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string): Promise<ErasureOutcome> {
    const counts = await this.store.eraseFor(userId);
    return {
      removed: {
        user_cosmetic_equips: counts['user_cosmetic_equips'] ?? 0,
        user_inventory: counts['user_inventory'] ?? 0,
        coin_balances: counts['coin_balances'] ?? 0,
      },
      retained: {
        coin_ledger: counts['coin_ledger_detached'] ?? 0,
        user_inventory_gifts_sent: counts['user_inventory_gifts_detached'] ?? 0,
      },
    };
  }

  async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [balance, ledger, inventory, equips] = await Promise.all([
      this.store.balanceOf(userId),
      this.store.ledgerOf(userId),
      this.store.inventoryOf(userId),
      this.store.equipsOf([userId]),
    ]);
    return {
      coins: {
        balance,
        ledger: ledger.map((row) => ({
          reason: row.reason,
          delta: row.delta,
          balanceAfter: row.balanceAfter,
          reference: row.reference,
          createdAt: row.createdAt.toISOString(),
        })),
      },
      inventory: inventory.map((row) => ({
        itemId: row.itemId,
        source: row.source,
        acquiredAt: row.acquiredAt.toISOString(),
      })),
      equipped: equips.map((row) => ({ slot: row.slot, itemId: row.itemId })),
    };
  }
}
