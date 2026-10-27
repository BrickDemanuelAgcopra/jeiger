/**
 * TASK-193 (PRD §12 q1302, q1304) — whether a shop can be paid for a gift,
 * asked before the gift is attempted rather than refused at checkout.
 *
 * Its own service rather than a method on `GiftCheckoutService`, because the
 * answer needs only two things — the `gift_payable_shops` flag and the Connect
 * accounts — and the checkout's fourteen dependencies are not among them.
 *
 * `null` is "unknown" (the flag is off), never "nobody": q1304's rule is that
 * unknown leaves Gift this exactly as it was, enabled, with the checkout's
 * worded 409 `business_not_payable` still the refusal of record.
 */

import { Injectable } from '@nestjs/common';
import type { FlagContext } from '@jeiger/contracts';

import { FlagsService } from '../../flags/flags.service.js';
import { ConnectService } from '../connect/connect.service.js';

@Injectable()
export class GiftPayabilityService {
  constructor(
    private readonly flags: FlagsService,
    private readonly connect: ConnectService,
  ) {}

  async payableBusinesses(
    businessIds: readonly string[],
    flagContext: FlagContext,
  ): Promise<string[] | null> {
    if (!(await this.flags.isOn('gift_payable_shops', flagContext))) return null;
    const ids = [...new Set(businessIds)];
    const payable = await this.connect.payableOwners('business', ids);
    return ids.filter((id) => payable.has(id)).toSorted();
  }
}
