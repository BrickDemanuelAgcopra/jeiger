/** `BRAND_PARTNERS` over the registry's store (TASK-107a). */

import { Injectable } from '@nestjs/common';

import { AffiliatesStore, type PartnerRow } from './affiliates.store.js';
import type { BrandPartner, BrandPartnersPort } from './brand-partners.port.js';

function toBrandPartner(row: PartnerRow): BrandPartner {
  return { partnerId: row.id, kind: row.kind, state: row.state, businessId: row.businessId };
}

@Injectable()
export class BrandPartnersProvider implements BrandPartnersPort {
  constructor(private readonly store: AffiliatesStore) {}

  async partner(partnerId: string): Promise<BrandPartner | null> {
    const row = await this.store.partner(partnerId);
    return row === null ? null : toBrandPartner(row);
  }

  async partnerOfBusiness(businessId: string): Promise<BrandPartner | null> {
    const row = await this.store.livePartnerOfBusiness(businessId);
    return row === null ? null : toBrandPartner(row);
  }
}
