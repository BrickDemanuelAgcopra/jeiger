/**
 * `SDK_LICENSEES` — what SDK licensing needs to know of the partner registry
 * (TASK-107c · `MON-4`; ADR-172 §1): whether a partner may hold a licence, and
 * which partner a business is. Read-only; `sdk/` never reads `partners`
 * itself. The `BRAND_PARTNERS` shape.
 */

import type { PartnerKind, PartnerState } from '@jeiger/contracts';

export interface SdkLicensee {
  readonly partnerId: string;
  readonly kind: PartnerKind;
  readonly state: PartnerState;
  readonly name: string;
  /** The business whose dashboard holds the partner's keys and usage, if it is one. */
  readonly businessId: string | null;
}

export interface SdkLicenseesPort {
  /** One partner, or `null` when there is no such row. */
  partner(partnerId: string): Promise<SdkLicensee | null>;
  /** The business's live (not terminated) partner, if it is one. */
  partnerOfBusiness(businessId: string): Promise<SdkLicensee | null>;
}

export const SDK_LICENSEES = Symbol.for('jeiger:monetization:sdk-licensees');
