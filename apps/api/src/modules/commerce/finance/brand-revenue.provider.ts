/** `BRAND_REVENUE`, answered by the finance read model's revenue query. See the port. */

import { Injectable } from '@nestjs/common';
import type { RevenueBucket } from '@jeiger/contracts';

import type { BrandRevenuePort } from './brand-revenue.port.js';
import { FinanceReadModelService } from './finance-read-model.service.js';

@Injectable()
export class BrandRevenueProvider implements BrandRevenuePort {
  constructor(private readonly finance: FinanceReadModelService) {}

  revenueOf(
    brandId: string,
    window: { readonly from: Date; readonly to: Date },
  ): Promise<RevenueBucket[]> {
    return this.finance.revenue('stream', window, { brandId });
  }
}
