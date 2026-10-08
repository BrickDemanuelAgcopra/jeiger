/**
 * `BRAND_OPERATORS` — who runs a white-label brand, for the one module that
 * pays them (TASK-107i · `MON-4`; ADR-171 §4).
 *
 * `commerce/brand-rev-share` accrues and pays a brand operator's share, and
 * may not read `brands` or `partners`; this answers the one fact it needs —
 * the brand's operator partner, whether that partner is `active`, and the
 * business (else the account) a transfer goes to. Read-only, ids in, ids out.
 * Any brand state: a suspended or retired brand's operator is still owed what
 * it earned.
 */

import type { PartnerState } from '@jeiger/contracts';

export interface BrandOperator {
  readonly brandId: string;
  readonly partnerId: string;
  readonly partnerState: PartnerState;
  /** The business the operator partner is, if it is one — whose Connect account is paid. */
  readonly businessId: string | null;
  /** Otherwise the account it is. */
  readonly userId: string | null;
}

export interface BrandOperatorsPort {
  /** The brand's operator, or `null` when there is no such brand. */
  operatorOf(brandId: string): Promise<BrandOperator | null>;
}

export const BRAND_OPERATORS = Symbol.for('jeiger:monetization:brand-operators');
