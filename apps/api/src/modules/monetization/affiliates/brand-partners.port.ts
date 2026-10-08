/**
 * `BRAND_PARTNERS` — what the white-label brands need to know of the partner
 * registry (TASK-107a · `MON-4`; ADR-011 §5): whether a partner may operate a
 * brand, and which partner a business is. Read-only; `brands/` never reads
 * `partners` itself.
 */

import type { PartnerKind, PartnerState } from '@jeiger/contracts';

export interface BrandPartner {
  readonly partnerId: string;
  readonly kind: PartnerKind;
  readonly state: PartnerState;
  /** The business whose dashboard runs the partner's brands, if it is one. */
  readonly businessId: string | null;
}

export interface BrandPartnersPort {
  /** One partner, or `null` when there is no such row. */
  partner(partnerId: string): Promise<BrandPartner | null>;
  /** The business's live (not terminated) partner, if it is one. */
  partnerOfBusiness(businessId: string): Promise<BrandPartner | null>;
}

export const BRAND_PARTNERS = Symbol.for('jeiger:monetization:brand-partners');
