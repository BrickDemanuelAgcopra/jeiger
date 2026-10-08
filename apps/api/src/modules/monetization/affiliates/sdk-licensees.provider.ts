/** `SDK_LICENSEES` over the registry's store (TASK-107c). */

import { Injectable } from '@nestjs/common';

import { AffiliatesStore, type PartnerRow } from './affiliates.store.js';
import type { SdkLicensee, SdkLicenseesPort } from './sdk-licensees.port.js';

function toLicensee(row: PartnerRow): SdkLicensee {
  return {
    partnerId: row.id,
    kind: row.kind,
    state: row.state,
    name: row.name,
    businessId: row.businessId,
  };
}

@Injectable()
export class SdkLicenseesProvider implements SdkLicenseesPort {
  constructor(private readonly store: AffiliatesStore) {}

  async partner(partnerId: string): Promise<SdkLicensee | null> {
    const row = await this.store.partner(partnerId);
    return row === null ? null : toLicensee(row);
  }

  async partnerOfBusiness(businessId: string): Promise<SdkLicensee | null> {
    const row = await this.store.livePartnerOfBusiness(businessId);
    return row === null ? null : toLicensee(row);
  }
}
