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
 *
 * TASK-106j: an account may also be a licence's **payer**, and an invoice's.
 * Erasure detaches both (the invoices are the business's bill); a licence left
 * without a payer fails its next invoice until a member takes it over. Export
 * lists the invoices the account was charged for.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { DataLicenceBillingStore } from './billing/data-licence-billing.store.js';
import { DataLicensingStore } from './data-licensing.store.js';

@Injectable()
export class DataLicensingDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: DataLicensingStore,
    private readonly billing: DataLicenceBillingStore,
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
    const detached = await this.billing.detachPayer(userId);
    return {
      removed: { data_licensing_consents: erased.consents },
      retained: {
        'data_release_downloads.user_id': erased.downloads,
        'data_licences.*_by': erased.licences,
        'datasets.created_by': erased.datasets,
        'data_licences.payer_user_id': detached.licences,
        'data_licence_invoices.payer_user_id': detached.invoices,
      },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [rows, invoices] = await Promise.all([
      this.store.ofAccount(userId),
      this.billing.paidBy(userId),
    ]);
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
      dataLicenceInvoicesCharged: invoices.map((row) => ({
        invoiceId: row.id,
        licenceId: row.licenceId,
        period: row.period,
        amountMinor: row.amountMinor,
        currency: row.currency,
        status: row.status,
      })),
    };
  }
}
