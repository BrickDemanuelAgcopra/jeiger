/**
 * `BRAND_REV_SHARE` — what a white-label brand's operator has earned and been
 * paid (TASK-107i · `MON-4`; feature map §39 "payment accounts"; ADR-171).
 *
 * `monetization/brands` serves the operator's and the console's reads and may
 * not read this module's tables, so the reads (and the console's retry) are a
 * port — the `BRAND_REVENUE` shape. The accrual sweep and the payout run are
 * this module's own hourly job and are not on it.
 */

import type {
  BrandPayout,
  BrandPayoutList,
  BrandPayoutStatus,
  BrandRevShare,
} from '@jeiger/contracts';

export const BRAND_REV_SHARE = Symbol.for('jeiger:commerce:brand-rev-share');

/** No such payout. */
export class BrandPayoutNotFoundError extends Error {
  constructor(readonly payoutId: string) {
    super('No such payout.');
    this.name = 'BrandPayoutNotFoundError';
  }
}

/** Only a `failed` payout is tried again by hand. */
export class BrandPayoutNotRetryableError extends Error {
  constructor(readonly payoutId: string) {
    super('Only a failed payout is tried again.');
    this.name = 'BrandPayoutNotRetryableError';
  }
}

export interface BrandRevSharePort {
  /** The brand's balance per currency, whether it can be paid, and its payouts, newest first. */
  ofBrand(
    brandId: string,
    page: { readonly after: string | null; readonly limit: number },
  ): Promise<BrandRevShare>;

  /** Every brand's payouts, newest first. */
  list(filter: {
    readonly brandId: string | null;
    readonly status: BrandPayoutStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<BrandPayoutList>;

  /** @throws BrandPayoutNotFoundError */
  get(payoutId: string): Promise<BrandPayout>;

  /**
   * Try a failed payout again now — the same ledger row and the same transfer
   * key. Answers the payout before and after, for the caller's audit row.
   *
   * @throws BrandPayoutNotFoundError, BrandPayoutNotRetryableError
   */
  retry(payoutId: string): Promise<{ readonly before: BrandPayout; readonly after: BrandPayout }>;
}
