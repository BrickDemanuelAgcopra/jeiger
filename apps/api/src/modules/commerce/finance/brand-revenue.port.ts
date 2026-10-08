/**
 * `BRAND_REVENUE` — one white-label brand's own money, for the operator who
 * runs it (TASK-107b · `MON-4`; feature map §39 "cross-brand reporting";
 * ADR-170 §5).
 *
 * `monetization/brands` serves the operator's report and may not read
 * `transactions`, so the question is a port — the `GIFT_FACTS` shape: ids in,
 * figures out. It answers the brand's rows only (`transactions.brand_id`), by
 * stream and currency, with GMV and JEIGER's net side by side exactly as the
 * finance console's revenue read does. Nothing about who paid leaves here.
 */

import type { RevenueBucket } from '@jeiger/contracts';

export const BRAND_REVENUE = Symbol.for('jeiger:commerce:brand-revenue');

export interface BrandRevenuePort {
  /** Every movement attributed to `brandId` created in `[from, to)`, by stream and currency. */
  revenueOf(
    brandId: string,
    window: { readonly from: Date; readonly to: Date },
  ): Promise<RevenueBucket[]>;
}
