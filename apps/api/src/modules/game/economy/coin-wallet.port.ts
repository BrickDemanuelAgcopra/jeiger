/**
 * `COIN_WALLET` — what another module may do to an account's coins
 * (P102a · `RPS-8`; PDD §9.4).
 *
 * For P102b: `modules/commerce` asks the age gate before it takes money,
 * credits coins a money purchase paid for, and takes them back on a refund, a
 * lost dispute or a store revocation. Each move is idempotent on the caller's
 * key (a redelivered webhook credits once).
 *
 * There is deliberately **no method naming two accounts**. Coins never move
 * between people; the one exchange between two accounts is a cosmetic gift,
 * which is this module's own route and moves an item, not coins.
 */

import type { CoinLedgerReason, VirtualGoodsEligibility } from '@jeiger/contracts';

export const COIN_WALLET = Symbol.for('jeiger:game:coin-wallet');

export interface CoinCredit {
  readonly userId: string;
  /** `purchase` and `adjustment` add; `revoke` takes back. `earn` and `spend` are this module's. */
  readonly reason: Extract<CoinLedgerReason, 'purchase' | 'adjustment' | 'refund' | 'revoke'>;
  /** Coins, a positive whole number; the reason gives the sign. */
  readonly amount: number;
  readonly reference: string | null;
  /** Required: a coin movement another module asks for is always a retryable one. */
  readonly idempotencyKey: string;
  readonly at?: Date;
}

/** P102b · coins a reversal takes back — as many as the balance still holds. */
export interface CoinTakeBack {
  readonly userId: string;
  /** Coins, a positive whole number: the most this may take. */
  readonly amount: number;
  readonly reference: string | null;
  readonly idempotencyKey: string;
  readonly at?: Date;
}

export interface CoinWalletPort {
  /**
   * Move coins for one account. A key already used answers its first result
   * (`replayed: true`); a `revoke` that would overdraw is refused with
   * `VirtualGoodsRefusedError('insufficient_coins')`.
   */
  credit(credit: CoinCredit): Promise<{ readonly balance: number; readonly replayed: boolean }>;
  balanceOf(userId: string): Promise<number>;

  /**
   * P102b · a refunded or revoked purchase: a `revoke` row for
   * `min(amount, balance)` under the account's lock — coins already spent
   * are not there to take, and a balance never goes negative (`taken` may be
   * less than asked, or zero, which writes no row). A key already used
   * answers what it took the first time (`replayed: true`).
   */
  takeBack(
    request: CoinTakeBack,
  ): Promise<{ readonly taken: number; readonly balance: number; readonly replayed: boolean }>;

  /**
   * P102b · the hard age gate (`virtual_goods.min_age_years`, never under 18,
   * an unknown age refused), asked **before** money is taken for coins.
   */
  eligibility(
    userId: string,
    context?: { readonly region?: string | undefined; readonly now?: Date | undefined },
  ): Promise<VirtualGoodsEligibility>;
}
