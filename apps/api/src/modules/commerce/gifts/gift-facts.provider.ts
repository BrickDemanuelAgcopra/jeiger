/**
 * `GIFT_FACTS` over `gifts` (P106c · `MON-4`). See the port.
 */

import { Injectable } from '@nestjs/common';

import { minorUnits } from '../entities/transaction.entity.js';
import type { GiftRow } from './gift.entity.js';
import type { GiftFacts, GiftFactsPort } from './gift-facts.port.js';
import { GiftStore } from './gift.store.js';

@Injectable()
export class GiftFactsProvider implements GiftFactsPort {
  constructor(private readonly store: GiftStore) {}

  async factsOf(giftId: string): Promise<GiftFacts | null> {
    const gift = await this.store.findById(giftId);
    return gift === null ? null : giftFactsOf(gift);
  }
}

/** The facts of one row — pure, so the rule for "the purchase was undone" has a test of its own. */
export function giftFactsOf(gift: GiftRow): GiftFacts {
  return {
    giftId: gift.id,
    productId: gift.productId,
    businessId: gift.businessId,
    buyerUserId: gift.senderId,
    amountMinor: minorUnits(gift.priceAmount) ?? 0,
    currency: gift.currency,
    region: gift.region,
    status: gift.status,
    paidAt: gift.activatedAt,
    moneyReturned:
      gift.status === 'refunded' ||
      gift.status === 'charged_back' ||
      // Breakage kept records what it kept; a refunding policy keeps nothing.
      (gift.status === 'expired' && (minorUnits(gift.breakageAmount) ?? 0) === 0),
  };
}
