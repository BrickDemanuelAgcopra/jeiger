/**
 * The business module's answer to `BUSINESS_BRANDING` (TASK-101o): the
 * listing's row, then `PageUpgradesService.upgradesFor` — the same decision
 * the public listing read makes before it sends `logoMediaId`.
 */

import { Injectable } from '@nestjs/common';

import { BusinessStore } from '../business.store.js';
import type { BusinessBrandingPort } from './business-branding.port.js';
import { PageUpgradesService } from './page-upgrades.service.js';

@Injectable()
export class BusinessBrandingSource implements BusinessBrandingPort {
  constructor(
    private readonly store: BusinessStore,
    private readonly upgrades: PageUpgradesService,
  ) {}

  async logoOf(businessId: string): Promise<string | null> {
    const row = await this.store.findById(businessId);
    if (row?.status !== 'published' || row.logoMediaId === null) return null;
    const upgrades = await this.upgrades.upgradesFor(row);
    return upgrades.branding ? row.logoMediaId : null;
  }

  async keepsCompetitorsOut(businessId: string): Promise<boolean> {
    const row = await this.store.findById(businessId);
    return row === undefined ? false : this.upgrades.keepsCompetitorsOut(row);
  }
}
