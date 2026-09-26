/**
 * `WALLET` — "spend one SuperSwipe, Spotlight or Note for this person", for
 * the module that sells the thing it buys (P68 · `PAY-2`; ADR-076 §3).
 *
 * `modules/dating` spends; `modules/commerce` decides whether there is
 * anything to spend. The port answers with a receipt and the caller hands the
 * receipt back through {@link WalletPort.release} whenever the thing it paid
 * for did not happen — the like-quota shape P66 uses with `QuotaService`
 * (consume before the transaction, release whenever the write did not happen),
 * because the wallet commits in its own transaction and nothing that needs a
 * connection runs under the caller's row lock (P60).
 *
 * ## What a spend asks, in order
 *
 * 1. `can(<kind's feature key>)`, peeked. A refusal at `flag`, `geo`, `mode`
 *    or `role` refuses the spend — a purchased pack does not buy past a
 *    regulator, Date Mode or a flag. A refusal at `plan` or `quota` only means
 *    there is no weekly allowance: purchased credits still spend.
 * 2. An allowed, unlimited grant spends nothing (`from: 'unlimited'`).
 * 3. Otherwise, under the wallet lock: settle what has expired, grant this
 *    period's allowance if it is not there yet, take one credit from the lot
 *    that expires soonest (`spendOrder`), or refuse `insufficient`.
 */

import type { ConsumableBoost, ConsumableKind, DenyReason, WalletView } from '@jeiger/contracts';

import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';

export const WALLET = Symbol.for('jeiger:commerce:wallet');

export interface WalletSpendRequest {
  readonly userId: string;
  readonly kind: ConsumableKind;
  /** The request's own context, so `can()` is asked as the request was made. */
  readonly entitlement: EntitlementContext;
  /** What the credit bought, for the ledger — `superswipe:<target>`, never free text. */
  readonly reference: string;
  /**
   * Minted by the caller when the person commits and reused on a retry of the
   * same decision (P56). A key the ledger already holds answers the recorded
   * spend instead of spending again.
   */
  readonly idempotencyKey: string;
}

export interface WalletReceipt {
  readonly userId: string;
  readonly kind: ConsumableKind;
  readonly from: 'unlimited' | 'grant' | 'purchase' | 'adjustment';
  /** Credits left after the spend; `null` under an unlimited grant. */
  readonly available: number | null;
  /** The lot spent from; `null` when nothing was counted. */
  readonly lotId: string | null;
  /**
   * TASK-092g · the boost terms the spent credit was bought under (a Spotlight
   * pack's own), or `null` — a grant, an unlimited plan, an adjustment or a
   * pack sold on the region's terms.
   */
  readonly boost: ConsumableBoost | null;
  readonly idempotencyKey: string;
}

/** Why a spend was refused. */
export type WalletRefusal =
  | { readonly kind: 'denied'; readonly reason: Exclude<DenyReason, 'plan' | 'quota'> }
  | { readonly kind: 'insufficient'; readonly resetsAt: string | null };

export class WalletRefusedError extends Error {
  constructor(readonly refusal: WalletRefusal) {
    super(
      refusal.kind === 'denied'
        ? `The capability is not available (${refusal.reason}).`
        : 'There are no credits left to spend.',
    );
    this.name = 'WalletRefusedError';
  }
}

export interface WalletPort {
  /** @throws {WalletRefusedError} */
  spend(request: WalletSpendRequest, now?: Date): Promise<WalletReceipt>;

  /**
   * Hand a spent credit back. Idempotent per receipt, a no-op for an unlimited
   * one, and never throws: a release that fails is logged at `error` and costs
   * the person one credit, which is the direction that cannot be exploited.
   */
  release(receipt: WalletReceipt | null, now?: Date): Promise<void>;

  /** The wallet as a screen shows it: this period's grant made, expiry settled. */
  view(userId: string, entitlement: EntitlementContext, now?: Date): Promise<WalletView>;
}
