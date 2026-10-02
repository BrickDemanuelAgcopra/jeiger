/**
 * `COIN_WALLET` — what another module may do to an account's coins
 * (P102a · `RPS-8`; PDD §9.4).
 *
 * For P102b: `modules/commerce` credits coins a money purchase paid for, and
 * takes them back on a refund or a store revocation. Both are idempotent on
 * the caller's key (a redelivered webhook credits once).
 *
 * There is deliberately **no method naming two accounts**. Coins never move
 * between people; the one exchange between two accounts is a cosmetic gift,
 * which is this module's own route and moves an item, not coins.
 */

import type { CoinLedgerReason } from '@jeiger/contracts';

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

export interface CoinWalletPort {
  /**
   * Move coins for one account. A key already used answers its first result
   * (`replayed: true`); a `revoke` that would overdraw is refused with
   * `VirtualGoodsRefusedError('insufficient_coins')`.
   */
  credit(credit: CoinCredit): Promise<{ readonly balance: number; readonly replayed: boolean }>;
  balanceOf(userId: string): Promise<number>;
}
