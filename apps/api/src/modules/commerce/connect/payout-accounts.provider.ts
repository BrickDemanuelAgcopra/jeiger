/**
 * `PAYOUT_ACCOUNTS`, answered from `ConnectService`. See the port for why these
 * two facts and no others leave the module.
 */

import { Injectable } from '@nestjs/common';
import type { PayoutAccountOwner } from '@jeiger/contracts';

import { ConnectService } from './connect.service.js';
import type { PayableAccount, PayoutAccountsPort } from './payout-accounts.port.js';

@Injectable()
export class PayoutAccountsProvider implements PayoutAccountsPort {
  constructor(private readonly connect: ConnectService) {}

  payableOwners(
    ownerType: PayoutAccountOwner,
    ownerIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    return this.connect.payableOwners(ownerType, ownerIds);
  }

  async payableAccount(
    ownerType: PayoutAccountOwner,
    ownerId: string,
  ): Promise<PayableAccount | null> {
    const account = await this.connect.accountFor(ownerType, ownerId);
    if (account === null || !account.payoutsEnabled) return null;
    return {
      ownerType: account.ownerType,
      ownerId: account.ownerId,
      stripeAccountId: account.stripeAccountId,
      country: account.country,
      defaultCurrency: account.defaultCurrency,
    };
  }
}
