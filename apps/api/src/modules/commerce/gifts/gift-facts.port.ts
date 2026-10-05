/**
 * `GIFT_FACTS` — "what was this gift's purchase, and does it still stand?"
 * (P106c · `MON-4`; ADR-164).
 *
 * A gift is the first purchase an affiliate link can earn on: a product, at a
 * business, paid for by a signed-in sender. `modules/monetization/affiliates`
 * hears `gift.updated` (ids only, the P76 rule) and asks this port for the rest,
 * so it never reads `gifts`.
 *
 * The answer is a **state, not an event**: whether the money was taken and
 * whether it has since gone back. A listener that applies the state rather than
 * the change it was woken by is indifferent to order and redelivery — the store
 * billing rule (TASK-078).
 */

import type { CurrencyCode, GiftStatus } from '@jeiger/contracts';

export const GIFT_FACTS = Symbol('GIFT_FACTS');

export interface GiftFacts {
  readonly giftId: string;
  readonly productId: string;
  readonly businessId: string;
  /** The sender; `null` once their account was erased. */
  readonly buyerUserId: string | null;
  /** The product's price — what the purchase was worth to the business, before JEIGER's fees. */
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
  /** The fee region the gift was priced in. */
  readonly region: string | null;
  readonly status: GiftStatus;
  /** When the payment arrived; `null` for a gift that was never paid for. */
  readonly paidAt: Date | null;
  /**
   * The purchase was undone: refunded (sender or console), charged back, or
   * expired under a refunding breakage policy. A gift kept as breakage stands.
   */
  readonly moneyReturned: boolean;
}

export interface GiftFactsPort {
  /** One gift's facts, or `null` when there is no such gift. Read-only; never throws for a miss. */
  factsOf(giftId: string): Promise<GiftFacts | null>;
}
