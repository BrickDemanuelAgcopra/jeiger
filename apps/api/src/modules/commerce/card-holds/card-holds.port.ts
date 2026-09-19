/**
 * `CARD_HOLDS` — whether a guest holds a card a reservation may name (P81 ·
 * `RST-1`; feature map §22 "credit-card hold"; ADR-089 §4).
 *
 * The hold itself is the SetupIntent flow commerce already has: the guest's
 * client asks `POST /me/billing/setup-intent`, confirms it with Stripe
 * Elements, and `POST /me/billing/payment-methods/sync` records the method
 * — so the card is exchanged with Stripe directly and never transits JEIGER. A
 * reservation then names that method by JEIGER's own id. This port answers the
 * one question `modules/restaurant` has: is this one of the guest's own saved
 * methods, and how should it be labelled? It charges nothing: no document says
 * what a no-show fee is paid to (PRD §12 q537).
 */

export const CARD_HOLDS = Symbol.for('jeiger:commerce:card-holds');

export interface HeldCard {
  readonly paymentMethodId: string;
  readonly brand: string | null;
  readonly last4: string | null;
}

export interface CardHoldsPort {
  /** The method, when it is one of this account's own saved methods; else null. */
  describe(userId: string, paymentMethodId: string): Promise<HeldCard | null>;
}
