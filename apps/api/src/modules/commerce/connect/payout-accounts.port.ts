/**
 * `PAYOUT_ACCOUNTS` — "may this person or business be paid, and where?" (P86b ·
 * `RSVP-4`; ADR-104).
 *
 * The fifth thing `commerce` exports, and the narrowest. P76's gifts and P77's
 * settlements both refuse to take money for a payee who cannot be paid, but
 * both live *inside* this module and reach `ConnectService` directly. `RSVP-4`'s
 * ticketing lives in `modules/rsvp` — PDD §4 files tickets there, beside the
 * `rsvps` row a ticket buys — so it needs the same answer through a port.
 *
 * Two answers and no more: whether an owner is payable, and the Stripe account
 * id a transfer is addressed to. Onboarding, the account link, the requirements
 * list and every write stay here, because a module that could *open* a Connect
 * account would be a second place the licensing rules (`billing.connect_countries`)
 * are decided.
 *
 * Read-only, and it never throws for a missing account: "no account" and "an
 * account that cannot receive payouts" are the same answer to the only question
 * a caller is asking, which is whether to sell.
 */

import type { PayoutAccountOwner } from '@jeiger/contracts';

/** What a payer needs to know about a payee, and nothing else. */
export interface PayableAccount {
  readonly ownerType: PayoutAccountOwner;
  readonly ownerId: string;
  readonly stripeAccountId: string;
  readonly country: string;
  readonly defaultCurrency: string | null;
}

export interface PayoutAccountsPort {
  /**
   * The account a transfer may be sent to, or `null` — which covers "there is
   * no account", "onboarding is unfinished" and "Stripe has disabled payouts"
   * alike, because a seller cannot act on the difference.
   */
  payableAccount(ownerType: PayoutAccountOwner, ownerId: string): Promise<PayableAccount | null>;

  /**
   * TASK-193 (PRD §12 q1302): the subset of `ownerIds` that `payableAccount`
   * would answer non-null for, in one read — for a page of masonry cards, which
   * must not ask once per card. Never throws for an unknown id; it is simply
   * not in the set.
   */
  payableOwners(
    ownerType: PayoutAccountOwner,
    ownerIds: readonly string[],
  ): Promise<ReadonlySet<string>>;
}

export const PAYOUT_ACCOUNTS = Symbol.for('jeiger:commerce:payout-accounts');
