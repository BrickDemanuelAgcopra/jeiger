/**
 * `AUTH-6` for gifts (P76 · `HOME-5`; ADR-084).
 *
 * **A gift is part of a financial record, so erasure unlinks rather than
 * deletes** — the `transactions` and `wallet_ledger` rule. The person's id
 * comes off both ends of every gift and off the transition log; the gift, its
 * terms and its money stay. An address or number somebody *else* typed to
 * send a gift is not the erased person's data unless it is theirs, and this
 * module cannot tell (it holds only a sealed value and a blind index), so it
 * is not touched here: a gift addressed to a contact is closed by its own
 * expiry or refund like any other.
 *
 * Its own contributor rather than a paragraph in `CommerceDataRightsContributor`,
 * so the registry names `gifts` in an erasure receipt and a failure here is
 * reported as this module's.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { toAdminGift } from './gift-views.service.js';
import { GiftStore } from './gift.store.js';

@Injectable()
export class GiftDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: GiftStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'gifts',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detach(userId);
    return {
      removed: {},
      retained: { gifts_sent: detached.sent, gifts_received: detached.received },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.involving(userId);
    return {
      gifts: rows.map((row) => {
        const view = toAdminGift(row);
        return {
          id: view.id,
          role: row.senderId === userId ? 'sender' : 'recipient',
          product: view.productName,
          business: view.businessName,
          currency: view.currency,
          price: view.price,
          giftFee: row.senderId === userId ? view.giftFee : undefined,
          status: view.status,
          createdAt: view.createdAt,
          redeemedAt: view.redeemedAt,
          expiresAt: view.expiresAt,
        };
      }),
    };
  }
}
