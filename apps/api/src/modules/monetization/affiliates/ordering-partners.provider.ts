/** `ORDERING_PARTNERS` over the registry (TASK-106i). See the port. */

import { Injectable } from '@nestjs/common';

import { AffiliatesStore } from './affiliates.store.js';
import type { OrderingPartner, OrderingPartnersPort } from './ordering-partners.port.js';

@Injectable()
export class OrderingPartnersProvider implements OrderingPartnersPort {
  constructor(private readonly store: AffiliatesStore) {}

  async partnerFor(provider: string): Promise<OrderingPartner | null> {
    const row = await this.store.livePartnerOfOrderingProvider(provider);
    return row === null ? null : { partnerId: row.id, state: row.state };
  }
}
