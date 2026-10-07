/**
 * Every read and write of data licensing's five tables (TASK-106d · `MON-3`).
 * Nothing outside `data-licensing/` calls it.
 *
 * Parameterised SQL, the affiliates store's reasoning. Lists are newest first
 * by their own instant, the cursor being the last id read: an id is random, so
 * ordering by it alone would be no order at all. Every
 * `UPDATE … RETURNING` goes through a CTE, because `manager.query` answers
 * `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  DataLicenceBillingStatus,
  DataFeedCadence,
  DataLicenceDelivery,
  DataLicenceStatus,
  DataLicensingConsentBasis,
  DataReleaseCell,
  DataReleaseColumn,
  DataReleaseFormat,
  DatasetStatus,
} from '@jeiger/contracts';

export interface DatasetRow {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly description: string;
  readonly source: string;
  readonly dimensions: string[];
  readonly measures: string[];
  readonly k: number;
  readonly status: DatasetStatus;
  readonly createdBy: string | null;
  readonly publishedAt: Date | null;
  readonly retiredAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface LicenceRow {
  readonly id: string;
  readonly datasetId: string;
  readonly businessId: string;
  readonly status: DataLicenceStatus;
  readonly purpose: string;
  readonly delivery: DataLicenceDelivery;
  readonly cadence: DataFeedCadence | null;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly priceMinor: number | null;
  readonly currency: string | null;
  readonly terms: string | null;
  readonly decisionNote: string | null;
  readonly requestedBy: string | null;
  readonly offeredBy: string | null;
  readonly acceptedBy: string | null;
  readonly decidedBy: string | null;
  readonly requestedAt: Date;
  readonly offeredAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly endedAt: Date | null;
  /** TASK-106j: `past_due` while an invoice of it has failed. */
  readonly billingStatus: DataLicenceBillingStatus;
  /** TASK-106j: whose saved card the next invoice is charged to. */
  readonly payerUserId: string | null;
}

export interface ReleaseRow {
  readonly id: string;
  readonly licenceId: string;
  readonly datasetId: string;
  readonly period: string;
  readonly k: number;
  readonly basis: DataLicensingConsentBasis;
  readonly rowCount: number;
  readonly suppressedCells: number;
  readonly checksum: string;
  readonly createdBy: string | null;
  readonly createdAt: Date;
}

export interface ReleaseTable {
  readonly columns: DataReleaseColumn[];
  readonly rows: DataReleaseCell[][];
}

export interface DownloadRow {
  readonly id: string;
  readonly releaseId: string;
  readonly licenceId: string;
  readonly userId: string | null;
  readonly format: DataReleaseFormat;
  readonly downloadedAt: Date;
}

export interface ConsentRow {
  readonly userId: string;
  readonly granted: boolean;
  readonly decidedAt: Date;
}

/** A dataset key is unique. */
export const DATASET_KEY_CONSTRAINT = 'datasets_key_unique';
/** One open licence per business and dataset. */
export const ONE_OPEN_LICENCE = 'data_licences_one_open';

const DATASET_COLUMNS = `id, key, title, description, source, dimensions, measures, k, status,
  created_by, published_at, retired_at, created_at, updated_at`;
const LICENCE_COLUMNS = `id, dataset_id, business_id, status, purpose, delivery, cadence, starts_at,
  ends_at, price_minor, currency, terms, decision_note, requested_by, offered_by, accepted_by,
  decided_by, requested_at, offered_at, accepted_at, ended_at, billing_status, payer_user_id`;
const RELEASE_COLUMNS = `id, licence_id, dataset_id, period, k, basis, row_count, suppressed_cells,
  checksum, created_by, created_at`;
const DOWNLOAD_COLUMNS = `id, release_id, licence_id, user_id, format, downloaded_at`;

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : date(value);
const textOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function toDataset(raw: Raw): DatasetRow {
  return {
    id: String(raw.id),
    key: String(raw.key),
    title: String(raw.title),
    description: String(raw.description),
    source: String(raw.source),
    dimensions: (raw.dimensions as string[] | null) ?? [],
    measures: (raw.measures as string[] | null) ?? [],
    k: Number(raw.k),
    status: raw.status as DatasetStatus,
    createdBy: textOrNull(raw.created_by),
    publishedAt: dateOrNull(raw.published_at),
    retiredAt: dateOrNull(raw.retired_at),
    createdAt: date(raw.created_at),
    updatedAt: date(raw.updated_at),
  };
}

function toLicence(raw: Raw): LicenceRow {
  return {
    id: String(raw.id),
    datasetId: String(raw.dataset_id),
    businessId: String(raw.business_id),
    status: raw.status as DataLicenceStatus,
    purpose: String(raw.purpose),
    delivery: raw.delivery as DataLicenceDelivery,
    cadence: (raw.cadence ?? null) as DataFeedCadence | null,
    startsAt: dateOrNull(raw.starts_at),
    endsAt: dateOrNull(raw.ends_at),
    // `bigint` arrives as a string; a licence price is far below 2^53.
    priceMinor:
      raw.price_minor === null || raw.price_minor === undefined ? null : Number(raw.price_minor),
    currency: textOrNull(raw.currency),
    terms: textOrNull(raw.terms),
    decisionNote: textOrNull(raw.decision_note),
    requestedBy: textOrNull(raw.requested_by),
    offeredBy: textOrNull(raw.offered_by),
    acceptedBy: textOrNull(raw.accepted_by),
    decidedBy: textOrNull(raw.decided_by),
    requestedAt: date(raw.requested_at),
    offeredAt: dateOrNull(raw.offered_at),
    acceptedAt: dateOrNull(raw.accepted_at),
    endedAt: dateOrNull(raw.ended_at),
    billingStatus: (raw.billing_status ?? 'current') as DataLicenceBillingStatus,
    payerUserId: textOrNull(raw.payer_user_id),
  };
}

function toRelease(raw: Raw): ReleaseRow {
  return {
    id: String(raw.id),
    licenceId: String(raw.licence_id),
    datasetId: String(raw.dataset_id),
    period: String(raw.period),
    k: Number(raw.k),
    basis: raw.basis as DataLicensingConsentBasis,
    rowCount: Number(raw.row_count),
    suppressedCells: Number(raw.suppressed_cells),
    checksum: String(raw.checksum),
    createdBy: textOrNull(raw.created_by),
    createdAt: date(raw.created_at),
  };
}

function toDownload(raw: Raw): DownloadRow {
  return {
    id: String(raw.id),
    releaseId: String(raw.release_id),
    licenceId: String(raw.licence_id),
    userId: textOrNull(raw.user_id),
    format: raw.format as DataReleaseFormat,
    downloadedAt: date(raw.downloaded_at),
  };
}

/** The fields a licence's state change may write; anything left out is kept. */
export interface LicenceChange {
  readonly status: DataLicenceStatus;
  readonly delivery?: DataLicenceDelivery;
  readonly cadence?: DataFeedCadence | null;
  readonly startsAt?: Date;
  readonly endsAt?: Date;
  readonly priceMinor?: number;
  readonly currency?: string;
  readonly terms?: string;
  readonly decisionNote?: string | null;
  readonly offeredBy?: string;
  readonly offeredAt?: Date;
  readonly acceptedBy?: string;
  readonly acceptedAt?: Date;
  /** TASK-106j: set with `acceptedBy` — whoever accepts pays. */
  readonly payerUserId?: string;
  readonly decidedBy?: string | null;
  readonly endedAt?: Date;
}

@Injectable()
export class DataLicensingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* ---------------------------------------------------------------- datasets */

  async dataset(id: string, manager?: EntityManager, lock = false): Promise<DatasetRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${DATASET_COLUMNS} FROM datasets WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toDataset(rows[0]);
  }

  async datasetsByIds(ids: readonly string[]): Promise<DatasetRow[]> {
    if (ids.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${DATASET_COLUMNS} FROM datasets WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    return rows.map(toDataset);
  }

  async datasets(filter: {
    readonly status: DatasetStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<DatasetRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${DATASET_COLUMNS} FROM datasets
        WHERE ($1::text IS NULL OR status = $1)
          AND ($2::uuid IS NULL
               OR (created_at, id) < (SELECT created_at, id FROM datasets WHERE id = $2))
        ORDER BY created_at DESC, id DESC
        LIMIT $3`,
      [filter.status, filter.after, filter.limit],
    );
    return rows.map(toDataset);
  }

  async insertDataset(
    manager: EntityManager,
    input: {
      readonly key: string;
      readonly title: string;
      readonly description: string;
      readonly source: string;
      readonly dimensions: readonly string[];
      readonly measures: readonly string[];
      readonly k: number;
      readonly createdBy: string;
    },
  ): Promise<DatasetRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO datasets (key, title, description, source, dimensions, measures, k, created_by)
       VALUES ($1, $2, $3, $4, $5::text[], $6::text[], $7, $8)
       RETURNING ${DATASET_COLUMNS}`,
      [
        input.key,
        input.title,
        input.description,
        input.source,
        input.dimensions,
        input.measures,
        input.k,
        input.createdBy,
      ],
    );
    return toDataset(rows[0] as Raw);
  }

  async updateDataset(
    manager: EntityManager,
    id: string,
    input: {
      readonly key: string;
      readonly title: string;
      readonly description: string;
      readonly source: string;
      readonly dimensions: readonly string[];
      readonly measures: readonly string[];
      readonly k: number;
    },
  ): Promise<DatasetRow> {
    const rows: Raw[] = await manager.query(
      `WITH changed AS (
         UPDATE datasets
            SET key = $2, title = $3, description = $4, source = $5, dimensions = $6::text[],
                measures = $7::text[], k = $8, updated_at = now()
          WHERE id = $1
          RETURNING ${DATASET_COLUMNS})
       SELECT * FROM changed`,
      [
        id,
        input.key,
        input.title,
        input.description,
        input.source,
        input.dimensions,
        input.measures,
        input.k,
      ],
    );
    return toDataset(rows[0] as Raw);
  }

  async setDatasetStatus(
    manager: EntityManager,
    id: string,
    status: DatasetStatus,
  ): Promise<DatasetRow> {
    const rows: Raw[] = await manager.query(
      `WITH changed AS (
         UPDATE datasets
            SET status = $2,
                published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END,
                retired_at = CASE WHEN $2 = 'retired' THEN now() ELSE retired_at END,
                updated_at = now()
          WHERE id = $1
          RETURNING ${DATASET_COLUMNS})
       SELECT * FROM changed`,
      [id, status],
    );
    return toDataset(rows[0] as Raw);
  }

  /* ---------------------------------------------------------------- consent */

  async consent(userId: string): Promise<ConsentRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT user_id, granted, decided_at FROM data_licensing_consents WHERE user_id = $1`,
      [userId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          userId: String(row.user_id),
          granted: row.granted === true,
          decidedAt: date(row.decided_at),
        };
  }

  /** Every answer the given people gave; someone absent never answered. */
  async consentsOf(userIds: readonly string[]): Promise<Map<string, boolean>> {
    const answers = new Map<string, boolean>();
    if (userIds.length === 0) return answers;
    const rows: Raw[] = await this.dataSource.query(
      `SELECT user_id, granted FROM data_licensing_consents WHERE user_id = ANY($1::uuid[])`,
      [userIds],
    );
    for (const row of rows) answers.set(String(row.user_id), row.granted === true);
    return answers;
  }

  async setConsent(userId: string, granted: boolean): Promise<ConsentRow> {
    const rows: Raw[] = await this.dataSource.query(
      `INSERT INTO data_licensing_consents (user_id, granted, decided_at)
       VALUES ($1, $2, now())
       ON CONFLICT (user_id) DO UPDATE SET granted = EXCLUDED.granted, decided_at = now()
       RETURNING user_id, granted, decided_at`,
      [userId, granted],
    );
    const row = rows[0] as Raw;
    return {
      userId: String(row.user_id),
      granted: row.granted === true,
      decidedAt: date(row.decided_at),
    };
  }

  /* ---------------------------------------------------------------- licences */

  async licence(id: string, manager?: EntityManager, lock = false): Promise<LicenceRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${LICENCE_COLUMNS} FROM data_licences WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toLicence(rows[0]);
  }

  async licences(filter: {
    readonly businessId: string | null;
    readonly datasetId: string | null;
    readonly status: DataLicenceStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<LicenceRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${LICENCE_COLUMNS} FROM data_licences
        WHERE ($1::uuid IS NULL OR business_id = $1)
          AND ($2::uuid IS NULL OR dataset_id = $2)
          AND ($3::text IS NULL OR status = $3)
          AND ($4::uuid IS NULL
               OR (requested_at, id) < (SELECT requested_at, id FROM data_licences WHERE id = $4))
        ORDER BY requested_at DESC, id DESC
        LIMIT $5`,
      [filter.businessId, filter.datasetId, filter.status, filter.after, filter.limit],
    );
    return rows.map(toLicence);
  }

  async insertLicence(
    manager: EntityManager,
    input: {
      readonly datasetId: string;
      readonly businessId: string;
      readonly purpose: string;
      readonly delivery: DataLicenceDelivery;
      readonly cadence: DataFeedCadence | null;
      readonly requestedBy: string;
    },
  ): Promise<LicenceRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO data_licences (dataset_id, business_id, purpose, delivery, cadence, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${LICENCE_COLUMNS}`,
      [
        input.datasetId,
        input.businessId,
        input.purpose,
        input.delivery,
        input.cadence,
        input.requestedBy,
      ],
    );
    return toLicence(rows[0] as Raw);
  }

  /**
   * Write a licence's new status and whatever came with it, but only from the
   * status the caller read (`from`) — a race is `null`, never a lost write.
   */
  async changeLicence(
    manager: EntityManager,
    id: string,
    from: DataLicenceStatus,
    change: LicenceChange,
  ): Promise<LicenceRow | null> {
    const has = (field: keyof LicenceChange): boolean => field in change;
    const rows: Raw[] = await manager.query(
      `WITH changed AS (
         UPDATE data_licences
            SET status = $3,
                delivery = CASE WHEN $4 THEN $5 ELSE delivery END,
                cadence = CASE WHEN $6 THEN $7 ELSE cadence END,
                starts_at = CASE WHEN $8 THEN $9::timestamptz ELSE starts_at END,
                ends_at = CASE WHEN $10 THEN $11::timestamptz ELSE ends_at END,
                price_minor = CASE WHEN $12 THEN $13::bigint ELSE price_minor END,
                currency = CASE WHEN $14 THEN $15 ELSE currency END,
                terms = CASE WHEN $16 THEN $17 ELSE terms END,
                decision_note = CASE WHEN $18 THEN $19 ELSE decision_note END,
                offered_by = CASE WHEN $20 THEN $21::uuid ELSE offered_by END,
                offered_at = CASE WHEN $22 THEN $23::timestamptz ELSE offered_at END,
                accepted_by = CASE WHEN $24 THEN $25::uuid ELSE accepted_by END,
                accepted_at = CASE WHEN $26 THEN $27::timestamptz ELSE accepted_at END,
                decided_by = CASE WHEN $28 THEN $29::uuid ELSE decided_by END,
                ended_at = CASE WHEN $30 THEN $31::timestamptz ELSE ended_at END,
                payer_user_id = CASE WHEN $32 THEN $33::uuid ELSE payer_user_id END,
                updated_at = now()
          WHERE id = $1 AND status = $2
          RETURNING ${LICENCE_COLUMNS})
       SELECT * FROM changed`,
      [
        id,
        from,
        change.status,
        has('delivery'),
        change.delivery ?? null,
        has('cadence'),
        change.cadence ?? null,
        has('startsAt'),
        change.startsAt ?? null,
        has('endsAt'),
        change.endsAt ?? null,
        has('priceMinor'),
        change.priceMinor ?? null,
        has('currency'),
        change.currency ?? null,
        has('terms'),
        change.terms ?? null,
        has('decisionNote'),
        change.decisionNote ?? null,
        has('offeredBy'),
        change.offeredBy ?? null,
        has('offeredAt'),
        change.offeredAt ?? null,
        has('acceptedBy'),
        change.acceptedBy ?? null,
        has('acceptedAt'),
        change.acceptedAt ?? null,
        has('decidedBy'),
        change.decidedBy ?? null,
        has('endedAt'),
        change.endedAt ?? null,
        has('payerUserId'),
        change.payerUserId ?? null,
      ],
    );
    return rows[0] === undefined ? null : toLicence(rows[0]);
  }

  /* ---------------------------------------------------------------- releases */

  async release(id: string): Promise<ReleaseRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${RELEASE_COLUMNS} FROM data_releases WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toRelease(rows[0]);
  }

  async releaseFor(licenceId: string, period: string): Promise<ReleaseRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${RELEASE_COLUMNS} FROM data_releases WHERE licence_id = $1 AND period = $2`,
      [licenceId, period],
    );
    return rows[0] === undefined ? null : toRelease(rows[0]);
  }

  async releases(licenceId: string, after: string | null, limit: number): Promise<ReleaseRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${RELEASE_COLUMNS} FROM data_releases
        WHERE licence_id = $1
          AND ($2::uuid IS NULL
               OR (created_at, id) < (SELECT created_at, id FROM data_releases WHERE id = $2))
        ORDER BY created_at DESC, id DESC
        LIMIT $3`,
      [licenceId, after, limit],
    );
    return rows.map(toRelease);
  }

  async releaseTable(id: string): Promise<ReleaseTable | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT columns_json, rows_json FROM data_releases WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          columns: row.columns_json as DataReleaseColumn[],
          rows: row.rows_json as DataReleaseCell[][],
        };
  }

  /**
   * Record a release once per licence and period. A second maker loses
   * quietly (`null`) and reads the winner's — `UNIQUE (licence_id, period)` is
   * the last word.
   */
  async insertRelease(input: {
    readonly licenceId: string;
    readonly datasetId: string;
    readonly period: string;
    readonly k: number;
    readonly basis: DataLicensingConsentBasis;
    readonly table: ReleaseTable;
    readonly suppressedCells: number;
    readonly checksum: string;
    readonly createdBy: string | null;
  }): Promise<ReleaseRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `INSERT INTO data_releases (licence_id, dataset_id, period, k, basis, columns_json, rows_json,
                                  row_count, suppressed_cells, checksum, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)
       ON CONFLICT (licence_id, period) DO NOTHING
       RETURNING ${RELEASE_COLUMNS}`,
      [
        input.licenceId,
        input.datasetId,
        input.period,
        input.k,
        input.basis,
        JSON.stringify(input.table.columns),
        JSON.stringify(input.table.rows),
        input.table.rows.length,
        input.suppressedCells,
        input.checksum,
        input.createdBy,
      ],
    );
    return rows[0] === undefined ? null : toRelease(rows[0]);
  }

  /* --------------------------------------------------------------- downloads */

  async insertDownload(input: {
    readonly releaseId: string;
    readonly licenceId: string;
    readonly userId: string;
    readonly format: DataReleaseFormat;
  }): Promise<DownloadRow> {
    const rows: Raw[] = await this.dataSource.query(
      `INSERT INTO data_release_downloads (release_id, licence_id, user_id, format)
       VALUES ($1, $2, $3, $4)
       RETURNING ${DOWNLOAD_COLUMNS}`,
      [input.releaseId, input.licenceId, input.userId, input.format],
    );
    return toDownload(rows[0] as Raw);
  }

  async downloads(licenceId: string, after: string | null, limit: number): Promise<DownloadRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${DOWNLOAD_COLUMNS} FROM data_release_downloads
        WHERE licence_id = $1
          AND ($2::uuid IS NULL
               OR (downloaded_at, id) <
                  (SELECT downloaded_at, id FROM data_release_downloads WHERE id = $2))
        ORDER BY downloaded_at DESC, id DESC
        LIMIT $3`,
      [licenceId, after, limit],
    );
    return rows.map(toDownload);
  }

  /* ------------------------------------------------------------- data rights */

  async ofAccount(userId: string): Promise<{
    consent: ConsentRow | null;
    downloads: DownloadRow[];
    licences: LicenceRow[];
  }> {
    const [consent, downloads, licences] = await Promise.all([
      this.consent(userId),
      this.dataSource.query(
        `SELECT ${DOWNLOAD_COLUMNS} FROM data_release_downloads
          WHERE user_id = $1 ORDER BY downloaded_at`,
        [userId],
      ) as Promise<Raw[]>,
      this.dataSource.query(
        `SELECT ${LICENCE_COLUMNS} FROM data_licences
          WHERE $1 IN (requested_by, offered_by, accepted_by, decided_by)
          ORDER BY requested_at`,
        [userId],
      ) as Promise<Raw[]>,
    ]);
    return { consent, downloads: downloads.map(toDownload), licences: licences.map(toLicence) };
  }

  /**
   * Erasure: the answer goes, and every row that names the account forgets it.
   * The licences and downloads stay — they are the business's agreement and
   * the access audit — just not who did it.
   */
  async eraseAccount(userId: string): Promise<{
    consents: number;
    downloads: number;
    licences: number;
    datasets: number;
  }> {
    return this.transaction(async (manager) => {
      const counted = async (sql: string): Promise<number> => {
        const rows: Raw[] = await manager.query(
          `WITH changed AS (${sql} RETURNING 1) SELECT count(*)::int AS n FROM changed`,
          [userId],
        );
        return Number(rows[0]?.n ?? 0);
      };
      const consents = await counted(`DELETE FROM data_licensing_consents WHERE user_id = $1`);
      const downloads = await counted(
        `UPDATE data_release_downloads SET user_id = NULL WHERE user_id = $1`,
      );
      const licences = await counted(
        `UPDATE data_licences
            SET requested_by = NULLIF(requested_by, $1),
                offered_by = NULLIF(offered_by, $1),
                accepted_by = NULLIF(accepted_by, $1),
                decided_by = NULLIF(decided_by, $1)
          WHERE $1 IN (requested_by, offered_by, accepted_by, decided_by)`,
      );
      const datasets = await counted(`UPDATE datasets SET created_by = NULL WHERE created_by = $1`);
      return { consents, downloads, licences, datasets };
    });
  }
}
