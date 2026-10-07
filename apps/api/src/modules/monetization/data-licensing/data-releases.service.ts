/**
 * Making and delivering a licensed table (TASK-106d · `MON-3`; feature map §39
 * "anonymization & consent rules, delivery (feed/export)"; ADR-165 §3–§4).
 *
 * ## How a table is made
 *
 * 1. `k` is the dataset's, never below `data_licensing.k_min` — which has no
 *    default, so an install where nobody has decided the floor releases
 *    nothing (`not_configured`, PRD §12 q1116).
 * 2. The source is read page by page through its owner's contributor. For
 *    each page, the people in it are looked up in `data_licensing_consents`
 *    and **only those {@link dataLicensingIncludes} admits reach the
 *    accumulator** — under `opt_in` a person who never answered is not there
 *    at all, not merely uncounted.
 * 3. {@link DatasetAccumulator} groups by the selected dimensions, counts
 *    distinct people per cell and withholds every cell below `k`; the subject
 *    id is read to count and to ask, and is in no column it writes.
 *
 * ## How it is delivered
 *
 * A licensee asks for the release of the **current period** (an export has
 * one period, a feed one per week or month): the first ask in a period makes
 * it, every later ask answers the same row (`UNIQUE (licence_id, period)`), so
 * two people pressing the button at once get one table. There is no queue —
 * a period nobody asks for is a release nobody needed (q1119). Each read of a
 * table's rows writes `data_release_downloads`: who, which release, which
 * format, when — the access half of §39's "audit".
 *
 * **A period is delivered only once it is paid for** (TASK-106j, ADR-168 §2):
 * before the table is made, the period's invoice is raised and charged if
 * the billing run has not yet, and a licence that is `past_due`, or whose
 * charge is still in flight, is refused. A release already made is answered
 * as it was — it was paid for when it was made.
 */

import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
  dataLicenceInForce,
  dataLicensingIncludes,
  dataReleaseCanonical,
  dataReleasePeriodOf,
  datasetSelectionProblems,
  effectiveK,
  DatasetAccumulator,
  type AnonymisedTable,
  type DataLicensingConsentBasis,
  type DataRelease,
  type DataReleaseContent,
  type DataReleaseDownload,
  type DataReleaseFormat,
  type DatasetPreview,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { FlagsService } from '../../flags/flags.service.js';
import { DATA_RELEASE_MAX_ROWS, DATASET_FACT_PAGE } from './data-licensing.constants.js';
import {
  DataLicensingStore,
  type DatasetRow,
  type DownloadRow,
  type ReleaseRow,
  type ReleaseTable,
} from './data-licensing.store.js';
import { DataLicensingRejectedError } from './data-licensing.types.js';
import { DataLicencesService } from './data-licences.service.js';
import { DataLicenceInvoicesService } from './billing/data-licence-invoices.service.js';
import { DatasetSourceRegistry } from './dataset-sources.registry.js';

/** A table made now, and the rules it was made under. */
export interface MadeTable {
  readonly table: AnonymisedTable;
  readonly k: number;
  readonly basis: DataLicensingConsentBasis;
}

@Injectable()
export class DataReleasesService {
  constructor(
    private readonly store: DataLicensingStore,
    private readonly registry: DatasetSourceRegistry,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly licences: DataLicencesService,
    private readonly invoices: DataLicenceInvoicesService,
  ) {}

  /* -------------------------------------------------------------- the table */

  /** The anonymised table a release of this dataset would hold now. */
  async make(dataset: DatasetRow): Promise<MadeTable> {
    let kMin: number;
    try {
      kMin = await this.config.get('data_licensing.k_min');
    } catch (error) {
      if (!(error instanceof ConfigValueUnavailableError)) throw error;
      throw new DataLicensingRejectedError(
        'not_configured',
        'No minimum cell size has been set, so nothing can be released.',
      );
    }
    const basis = await this.config.get('data_licensing.consent_basis');
    const k = effectiveK(dataset.k, kMin);

    const contributor = this.registry.get(dataset.source);
    if (
      contributor === undefined ||
      datasetSelectionProblems(contributor.source, dataset).length > 0
    ) {
      throw new DataLicensingRejectedError(
        'source_unavailable',
        'This dataset’s source is not available, or no longer has the columns it selects.',
      );
    }

    const accumulator = new DatasetAccumulator({
      dimensions: dataset.dimensions,
      measures: dataset.measures,
    });
    let after: string | null = null;
    do {
      // oxlint-disable-next-line no-await-in-loop -- a cursor: each page names the next.
      const page = await contributor.page(after, DATASET_FACT_PAGE);
      const people = [...new Set(page.facts.map((fact) => fact.subjectId))];
      // oxlint-disable-next-line no-await-in-loop -- the page's people, once.
      const answers = await this.store.consentsOf(people);
      for (const fact of page.facts) {
        if (dataLicensingIncludes(basis, answers.get(fact.subjectId) ?? null)) {
          accumulator.add(fact);
        }
      }
      after = page.next;
    } while (after !== null);

    const table = accumulator.finish(k);
    if (table.rows.length > DATA_RELEASE_MAX_ROWS) {
      throw new DataLicensingRejectedError(
        'too_large',
        `A release may hold at most ${DATA_RELEASE_MAX_ROWS} rows; select fewer dimensions.`,
      );
    }
    return { table, k, basis };
  }

  /** The console's check before publishing: the counts, never the rows. */
  async preview(dataset: DatasetRow): Promise<DatasetPreview> {
    const made = await this.make(dataset);
    return {
      k: made.k,
      basis: made.basis,
      rowCount: made.table.rows.length,
      suppressedCells: made.table.suppressedCells,
    };
  }

  /* -------------------------------------------------------------- delivery */

  /** The current period's release, made by the first ask in the period. */
  async deliver(
    businessId: string,
    licenceId: string,
    actorId: string,
    now = new Date(),
  ): Promise<DataRelease> {
    const licence = await this.licences.ownedSettled(businessId, licenceId, now);
    if (!dataLicenceInForce(licence, now)) {
      throw new DataLicensingRejectedError(
        'not_in_force',
        'This licence is not in force, so nothing can be delivered under it.',
      );
    }
    if (!(await this.flags.isOn('data_licensing', { userId: actorId }))) {
      throw new DataLicensingRejectedError('switched_off', 'Data licensing is switched off.');
    }
    const period = dataReleasePeriodOf(licence.delivery, licence.cadence, now);
    const existing = await this.store.releaseFor(licence.id, period);
    if (existing !== null) return releaseView(existing);
    // Paid for first: refuses `past_due` or `payment_pending` (ADR-168 §2).
    await this.invoices.settleFor(licence, period, now);

    const dataset = await this.store.dataset(licence.datasetId);
    if (dataset === null) throw new DataLicensingRejectedError('not_found', 'No such dataset.');
    const made = await this.make(dataset);
    const table: ReleaseTable = { columns: made.table.columns, rows: made.table.rows };
    const inserted = await this.store.insertRelease({
      licenceId: licence.id,
      datasetId: dataset.id,
      period,
      k: made.k,
      basis: made.basis,
      table,
      suppressedCells: made.table.suppressedCells,
      checksum: checksumOf(table),
      createdBy: actorId,
    });
    // A second ask that raced this one made the same period's table first.
    const row = inserted ?? (await this.store.releaseFor(licence.id, period));
    if (row === null) throw new Error('data_releases: the period’s release vanished');
    return releaseView(row);
  }

  async listForBusiness(
    businessId: string,
    licenceId: string,
    page: { after: string | null; limit: number },
  ): Promise<{ items: DataRelease[]; nextAfter: string | null }> {
    await this.licences.ownedSettled(businessId, licenceId, new Date());
    return this.list(licenceId, page);
  }

  async list(
    licenceId: string,
    page: { after: string | null; limit: number },
  ): Promise<{ items: DataRelease[]; nextAfter: string | null }> {
    const rows = await this.store.releases(licenceId, page.after, page.limit + 1);
    const items = rows.slice(0, page.limit);
    return {
      items: items.map(releaseView),
      nextAfter: rows.length > page.limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  /**
   * A release's table, for one of the licensee's people, and the audit row
   * that says they read it. Never gated by the flag or the licence's dates:
   * what was delivered stays delivered.
   */
  async content(
    businessId: string,
    licenceId: string,
    releaseId: string,
    userId: string,
    format: DataReleaseFormat,
  ): Promise<DataReleaseContent> {
    await this.licences.ownedSettled(businessId, licenceId, new Date());
    const release = await this.store.release(releaseId);
    if (release?.licenceId !== licenceId) {
      throw new DataLicensingRejectedError('not_found', 'No such release.');
    }
    const table = await this.store.releaseTable(releaseId);
    if (table === null) throw new DataLicensingRejectedError('not_found', 'No such release.');
    await this.store.insertDownload({ releaseId, licenceId, userId, format });
    return { release: releaseView(release), columns: table.columns, rows: table.rows };
  }

  async downloads(
    licenceId: string,
    page: { after: string | null; limit: number },
  ): Promise<{ items: DataReleaseDownload[]; nextAfter: string | null }> {
    const rows = await this.store.downloads(licenceId, page.after, page.limit + 1);
    const items = rows.slice(0, page.limit);
    return {
      items: items.map(downloadView),
      nextAfter: rows.length > page.limit ? (items.at(-1)?.id ?? null) : null,
    };
  }
}

/** SHA-256 of the table's canonical text, hex. */
export function checksumOf(table: ReleaseTable): string {
  return createHash('sha256').update(dataReleaseCanonical(table)).digest('hex');
}

export function releaseView(row: ReleaseRow): DataRelease {
  return {
    id: row.id,
    licenceId: row.licenceId,
    datasetId: row.datasetId,
    period: row.period,
    k: row.k,
    basis: row.basis,
    rowCount: row.rowCount,
    suppressedCells: row.suppressedCells,
    checksum: row.checksum,
    createdAt: row.createdAt.toISOString(),
  };
}

function downloadView(row: DownloadRow): DataReleaseDownload {
  return {
    id: row.id,
    releaseId: row.releaseId,
    licenceId: row.licenceId,
    userId: row.userId,
    format: row.format,
    downloadedAt: row.downloadedAt.toISOString(),
  };
}
