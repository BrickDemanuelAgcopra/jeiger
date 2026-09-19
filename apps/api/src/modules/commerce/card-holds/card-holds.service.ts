/** `CARD_HOLDS`'s implementation over the saved methods commerce already keeps. */

import { Injectable } from '@nestjs/common';

import { BillingService } from '../billing/billing.service.js';
import type { CardHoldsPort, HeldCard } from './card-holds.port.js';

@Injectable()
export class CardHoldsService implements CardHoldsPort {
  constructor(private readonly billing: BillingService) {}

  async describe(userId: string, paymentMethodId: string): Promise<HeldCard | null> {
    const methods = await this.billing.listMethods(userId);
    const method = methods.find((candidate) => candidate.id === paymentMethodId);
    return method === undefined
      ? null
      : { paymentMethodId: method.id, brand: method.brand, last4: method.last4 };
  }
}
