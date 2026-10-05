/**
 * Data licensing's part of erasure and export (TASK-106d · `AUTH-6`,
 * `AUTH-8`).
 *
 * An account appears as **its own consent answer**, as the person who
 * **downloaded** a release, as one who **requested, was offered, accepted or
 * decided** a licence, or as the administrator who **created** a dataset.
 * Erasure deletes the answer — under `opt_in` that is the same as never having
 * said yes, so the person is in no later release — and detaches every other
 * row, which it keeps (`retained`): a licence is the business's agreement and
 * a download is the access audit, just no longer by whom.
 *
 * Releases name nobody, so there is nothing in one to erase.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { DataLicensingStore } from './data-licensing.store.js';

@Injectable()
export class DataLicensingDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: DataLicensingStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'data_licensing',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const erased = await this.store.eraseAccount(userId);
    return {
      removed: { data_licensing_consents: erased.consents },
      retained: {
        'data_release_downloads.user_id': erased.downloads,
        'data_licences.*_by': erased.licences,
        'datasets.created_by': erased.datasets,
      },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.ofAccount(userId);
    return {
      dataLicensingConsent:
        rows.consent === null
          ? null
          : { granted: rows.consent.granted, decidedAt: rows.consent.decidedAt.toISOString() },
      dataReleasesDownloaded: rows.downloads.map((row) => ({
        releaseId: row.releaseId,
        format: row.format,
        downloadedAt: row.downloadedAt.toISOString(),
      })),
      dataLicencesActedOn: rows.licences.map((row) => ({
        licenceId: row.id,
        businessId: row.businessId,
        status: row.status,
        requestedAt: row.requestedAt.toISOString(),
      })),
    };
  }
}
