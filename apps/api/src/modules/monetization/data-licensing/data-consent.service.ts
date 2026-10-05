/**
 * One person's answer to "may my activity be counted in licensed datasets?"
 * (TASK-106d · `MON-3`; feature map §39 "consent rules"; ADR-165 §3).
 *
 * The answer is the person's; the **basis** — whether silence counts as yes
 * (`opt_out`) or as no (`opt_in`) — is `data_licensing.consent_basis`, which
 * ships `opt_in` (q1117). The read says which, and whether a release made now
 * would count them, so a screen never has to work it out.
 *
 * Changing the answer changes every release made after it; a release already
 * delivered holds no row that is anybody's, so there is nothing in it to
 * withdraw (q1118).
 */

import { Injectable } from '@nestjs/common';
import { dataLicensingIncludes, type DataLicensingConsent } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { DataLicensingStore } from './data-licensing.store.js';

@Injectable()
export class DataConsentService {
  constructor(
    private readonly store: DataLicensingStore,
    private readonly config: ConfigStore,
  ) {}

  async of(userId: string): Promise<DataLicensingConsent> {
    const [row, basis] = await Promise.all([
      this.store.consent(userId),
      this.config.get('data_licensing.consent_basis'),
    ]);
    const granted = row?.granted ?? null;
    return {
      granted,
      decidedAt: row?.decidedAt.toISOString() ?? null,
      basis,
      included: dataLicensingIncludes(basis, granted),
    };
  }

  async set(userId: string, granted: boolean): Promise<DataLicensingConsent> {
    await this.store.setConsent(userId, granted);
    return this.of(userId);
  }
}
