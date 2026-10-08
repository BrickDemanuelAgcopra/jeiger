/**
 * `HOME_BRANDS` — which white-label brand an account belongs to (TASK-107b ·
 * `MON-4`; ADR-170 §4).
 *
 * The ledger attributes a movement to the **paying account's** home brand and
 * prices it by that brand, and it may not read `users`. So the one fact
 * crosses as a port, built to `ACCOUNT_SIGNALS`' rule: an id in, an id out,
 * nothing about the person.
 */

export interface HomeBrandsPort {
  /**
   * The brand id the account signed up on, `null` for the core **or for no
   * such account** (an erased payer's money was the core's to report as far as
   * anybody can now tell). An unreachable database throws: the caller decides
   * what an unknown brand means for it.
   */
  homeBrandOf(userId: string): Promise<string | null>;
}

export const HOME_BRANDS = Symbol.for('jeiger:identity:home-brands');
