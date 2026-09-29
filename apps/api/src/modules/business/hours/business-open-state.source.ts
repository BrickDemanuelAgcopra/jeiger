/**
 * The business module's answer to `BUSINESS_OPEN_STATE` (P99a): the listing's
 * row, then `HoursService.openState` — the same evaluation the listing page's
 * "Open now" badge draws.
 */

import { Injectable } from '@nestjs/common';

import { BusinessStore } from '../business.store.js';
import type { BusinessOpenStatePort } from './business-open-state.port.js';
import { HoursService } from './hours.service.js';

@Injectable()
export class BusinessOpenStateSource implements BusinessOpenStatePort {
  constructor(
    private readonly store: BusinessStore,
    private readonly hours: HoursService,
  ) {}

  async isOpenAt(businessId: string, at: Date): Promise<boolean | null> {
    const row = await this.store.findById(businessId);
    if (row === undefined) return null;
    const state = await this.hours.openState(row, at);
    return state === null ? null : state.state === 'open';
  }
}
