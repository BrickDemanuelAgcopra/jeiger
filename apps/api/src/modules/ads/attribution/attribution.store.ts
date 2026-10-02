/**
 * Offline attribution's tables (P101d · `ADS-3`; ADR-144):
 * `ad_conversion_keys`, `ad_offline_conversions`, `ad_tracking_numbers` and
 * `ad_tracked_calls`. Parameterized SQL over a `DataSource`, the webhook
 * store's shape; nothing outside `modules/ads` reads them.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { AdConversionSource, AdPlacement } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

export interface ConversionKeyRow {
  readonly id: string;
  readonly organizationId: string;
  readonly secretEncrypted: Buffer;
  readonly secretHint: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
}

export interface NewOfflineConversion {
  readonly campaignId: string;
  readonly organizationId: string;
  readonly impressionId: string;
  readonly source: AdConversionSource;
  readonly placement: AdPlacement;
  readonly campaignDay: string;
  readonly locationId: string | null;
  readonly externalId: string | null;
  readonly occurredAt: Date;
}

export interface TrackingNumberRow {
  readonly id: string;
  readonly organizationId: string;
  readonly campaignId: string;
  readonly businessId: string;
  readonly number: string;
  readonly provider: string;
  readonly providerRef: string;
  readonly createdAt: Date;
  readonly releasedAt: Date | null;
}

export interface NewTrackedCall {
  readonly trackingNumberId: string;
  readonly campaignId: string;
  readonly organizationId: string;
  readonly businessId: string;
  readonly provider: string;
  readonly callRef: string;
  readonly campaignDay: string;
  readonly startedAt: Date;
}

/** One local day's offline figures. */
export interface AttributionDayRow {
  readonly day: string;
  readonly apiConversions: number;
  readonly storeVisits: number;
  readonly counterRedemptions: number;
  readonly calls: number;
}

/*
 * TypeORM answers a bare `UPDATE … RETURNING` with `[rows, count]`, not the
 * rows, so every "did it change?" update here is wrapped in a CTE and read as
 * a SELECT.
 */
const KEY_COLUMNS = `id, organization_id, secret_encrypted, secret_hint, created_at, last_used_at, revoked_at`;
const NUMBER_COLUMNS = `id, organization_id, campaign_id, business_id, number, provider, provider_ref,
  created_at, released_at`;

@Injectable()
export class AttributionStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /* --------------------------------------------------------- conversion keys */

  async insertKey(organizationId: string, sealed: Buffer, hint: string): Promise<ConversionKeyRow> {
    const rows = (await this.dataSource.query(
      `INSERT INTO ad_conversion_keys (organization_id, secret_encrypted, secret_hint)
       VALUES ($1, $2, $3) RETURNING ${KEY_COLUMNS}`,
      [organizationId, sealed, hint],
    )) as Record<string, unknown>[];
    return toKey(first(rows));
  }

  async keysOf(organizationId: string): Promise<ConversionKeyRow[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${KEY_COLUMNS} FROM ad_conversion_keys WHERE organization_id = $1
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [organizationId],
    )) as Record<string, unknown>[];
    return rows.map(toKey);
  }

  async activeKeyCount(organizationId: string): Promise<number> {
    const rows = (await this.dataSource.query(
      `SELECT count(*)::int AS n FROM ad_conversion_keys
       WHERE organization_id = $1 AND revoked_at IS NULL`,
      [organizationId],
    )) as { n: number }[];
    return rows[0]?.n ?? 0;
  }

  async findKey(id: string): Promise<ConversionKeyRow | null> {
    const rows = (await this.dataSource.query(
      `SELECT ${KEY_COLUMNS} FROM ad_conversion_keys WHERE id = $1`,
      [id],
    )) as Record<string, unknown>[];
    return rows[0] === undefined ? null : toKey(rows[0]);
  }

  /** `true` when a live key of this organization's was revoked now. */
  async revokeKey(organizationId: string, id: string): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `WITH revoked AS (
         UPDATE ad_conversion_keys SET revoked_at = now()
          WHERE id = $1 AND organization_id = $2 AND revoked_at IS NULL RETURNING id
       ) SELECT id FROM revoked`,
      [id, organizationId],
    )) as unknown[];
    return rows.length > 0;
  }

  async touchKey(id: string, at: Date): Promise<void> {
    await this.dataSource.query(`UPDATE ad_conversion_keys SET last_used_at = $2 WHERE id = $1`, [
      id,
      at,
    ]);
  }

  /* -------------------------------------------------------------- conversions */

  /**
   * Credit a unit's conversion. `false` when the unit has already converted or
   * the advertiser's id was already reported — the two unique keys, so two
   * reports racing for one unit cannot both count.
   */
  async insertConversion(conversion: NewOfflineConversion): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `INSERT INTO ad_offline_conversions
         (campaign_id, organization_id, impression_id, source, placement, campaign_day,
          location_id, external_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        conversion.campaignId,
        conversion.organizationId,
        conversion.impressionId,
        conversion.source,
        conversion.placement,
        conversion.campaignDay,
        conversion.locationId,
        conversion.externalId,
        conversion.occurredAt,
      ],
    )) as unknown[];
    return rows.length > 0;
  }

  /* ----------------------------------------------------------- tracking numbers */

  async insertNumber(
    number: Omit<TrackingNumberRow, 'id' | 'createdAt' | 'releasedAt'>,
  ): Promise<TrackingNumberRow | null> {
    const rows = (await this.dataSource.query(
      `INSERT INTO ad_tracking_numbers
         (organization_id, campaign_id, business_id, number, provider, provider_ref)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING RETURNING ${NUMBER_COLUMNS}`,
      [
        number.organizationId,
        number.campaignId,
        number.businessId,
        number.number,
        number.provider,
        number.providerRef,
      ],
    )) as Record<string, unknown>[];
    return rows[0] === undefined ? null : toNumber(rows[0]);
  }

  async liveNumberOf(campaignId: string, businessId: string): Promise<TrackingNumberRow | null> {
    const rows = (await this.dataSource.query(
      `SELECT ${NUMBER_COLUMNS} FROM ad_tracking_numbers
       WHERE campaign_id = $1 AND business_id = $2 AND released_at IS NULL`,
      [campaignId, businessId],
    )) as Record<string, unknown>[];
    return rows[0] === undefined ? null : toNumber(rows[0]);
  }

  async liveNumberByE164(number: string): Promise<TrackingNumberRow | null> {
    const rows = (await this.dataSource.query(
      `SELECT ${NUMBER_COLUMNS} FROM ad_tracking_numbers WHERE number = $1 AND released_at IS NULL`,
      [number],
    )) as Record<string, unknown>[];
    return rows[0] === undefined ? null : toNumber(rows[0]);
  }

  async findNumber(id: string): Promise<TrackingNumberRow | null> {
    const rows = (await this.dataSource.query(
      `SELECT ${NUMBER_COLUMNS} FROM ad_tracking_numbers WHERE id = $1`,
      [id],
    )) as Record<string, unknown>[];
    return rows[0] === undefined ? null : toNumber(rows[0]);
  }

  /** Every number, live or released, of one campaign or one organization. */
  async numbersOf(filter: {
    readonly organizationId?: string | undefined;
    readonly campaignId?: string | undefined;
    readonly liveOnly?: boolean | undefined;
  }): Promise<TrackingNumberRow[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${NUMBER_COLUMNS} FROM ad_tracking_numbers
       WHERE ($1::uuid IS NULL OR organization_id = $1)
         AND ($2::uuid IS NULL OR campaign_id = $2)
         AND (NOT $3::boolean OR released_at IS NULL)
       ORDER BY created_at DESC, id DESC LIMIT 500`,
      [filter.organizationId ?? null, filter.campaignId ?? null, filter.liveOnly === true],
    )) as Record<string, unknown>[];
    return rows.map(toNumber);
  }

  /** Live numbers of every campaign that may still serve — the candidate cache's read. */
  async liveNumbers(): Promise<TrackingNumberRow[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${NUMBER_COLUMNS} FROM ad_tracking_numbers WHERE released_at IS NULL`,
    )) as Record<string, unknown>[];
    return rows.map(toNumber);
  }

  /** Live numbers whose campaign has ended — what the daily sweep releases. */
  async numbersOfEndedCampaigns(limit: number): Promise<TrackingNumberRow[]> {
    const rows = (await this.dataSource.query(
      `SELECT n.id, n.organization_id, n.campaign_id, n.business_id, n.number, n.provider,
              n.provider_ref, n.created_at, n.released_at
         FROM ad_tracking_numbers n JOIN ad_campaigns c ON c.id = n.campaign_id
        WHERE n.released_at IS NULL AND c.status IN ('completed', 'cancelled', 'rejected')
        ORDER BY n.created_at LIMIT $1`,
      [limit],
    )) as Record<string, unknown>[];
    return rows.map(toNumber);
  }

  /**
   * Numbers given back here that the provider has not yet taken back (q1011):
   * the sweep asks it again, oldest first.
   */
  async numbersAwaitingProvider(limit: number): Promise<TrackingNumberRow[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${NUMBER_COLUMNS} FROM ad_tracking_numbers
        WHERE released_at IS NOT NULL AND provider_released_at IS NULL
        ORDER BY released_at LIMIT $1`,
      [limit],
    )) as Record<string, unknown>[];
    return rows.map(toNumber);
  }

  /** `true` only for the caller that flipped the row, so one caller asks the provider. */
  async markReleased(id: string): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `WITH released AS (
         UPDATE ad_tracking_numbers SET released_at = now()
          WHERE id = $1 AND released_at IS NULL RETURNING id
       ) SELECT id FROM released`,
      [id],
    )) as unknown[];
    return rows.length > 0;
  }

  async markProviderReleased(id: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE ad_tracking_numbers SET provider_released_at = now()
        WHERE id = $1 AND released_at IS NOT NULL AND provider_released_at IS NULL`,
      [id],
    );
  }

  /* -------------------------------------------------------------------- calls */

  /** `false` for a call already counted (a redelivered webhook). */
  async insertCall(call: NewTrackedCall): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `INSERT INTO ad_tracked_calls
         (tracking_number_id, campaign_id, organization_id, business_id, provider, call_ref,
          campaign_day, started_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        call.trackingNumberId,
        call.campaignId,
        call.organizationId,
        call.businessId,
        call.provider,
        call.callRef,
        call.campaignDay,
        call.startedAt,
      ],
    )) as unknown[];
    return rows.length > 0;
  }

  async setCallDuration(provider: string, callRef: string, seconds: number): Promise<void> {
    await this.dataSource.query(
      `UPDATE ad_tracked_calls SET duration_seconds = $3 WHERE provider = $1 AND call_ref = $2`,
      [provider, callRef, seconds],
    );
  }

  /* ------------------------------------------------------------------- report */

  async figuresBetween(campaignId: string, from: string, to: string): Promise<AttributionDayRow[]> {
    const rows = (await this.dataSource.query(
      `WITH conversions AS (
         SELECT campaign_day AS day,
                count(*) FILTER (WHERE source = 'api')::int         AS api,
                count(*) FILTER (WHERE source = 'store_visit')::int AS visits,
                count(*) FILTER (WHERE source = 'counter')::int     AS counter
           FROM ad_offline_conversions
          WHERE campaign_id = $1 AND campaign_day BETWEEN $2::date AND $3::date
          GROUP BY campaign_day
       ), calls AS (
         SELECT campaign_day AS day, count(*)::int AS calls
           FROM ad_tracked_calls
          WHERE campaign_id = $1 AND campaign_day BETWEEN $2::date AND $3::date
          GROUP BY campaign_day
       )
       SELECT to_char(coalesce(v.day, c.day), 'YYYY-MM-DD') AS day,
              coalesce(v.api, 0) AS api, coalesce(v.visits, 0) AS visits,
              coalesce(v.counter, 0) AS counter, coalesce(c.calls, 0) AS calls
         FROM conversions v FULL JOIN calls c ON c.day = v.day
        ORDER BY 1`,
      [campaignId, from, to],
    )) as { day: string; api: number; visits: number; counter: number; calls: number }[];
    return rows.map((row) => ({
      day: row.day,
      apiConversions: Number(row.api),
      storeVisits: Number(row.visits),
      counterRedemptions: Number(row.counter),
      calls: Number(row.calls),
    }));
  }
}

function first<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error('INSERT … RETURNING returned no row');
  return row;
}

function toKey(row: Record<string, unknown>): ConversionKeyRow {
  return {
    id: String(row['id']),
    organizationId: String(row['organization_id']),
    secretEncrypted: row['secret_encrypted'] as Buffer,
    secretHint: String(row['secret_hint']),
    createdAt: row['created_at'] as Date,
    lastUsedAt: (row['last_used_at'] as Date | null) ?? null,
    revokedAt: (row['revoked_at'] as Date | null) ?? null,
  };
}

function toNumber(row: Record<string, unknown>): TrackingNumberRow {
  return {
    id: String(row['id']),
    organizationId: String(row['organization_id']),
    campaignId: String(row['campaign_id']),
    businessId: String(row['business_id']),
    number: String(row['number']),
    provider: String(row['provider']),
    providerRef: String(row['provider_ref']),
    createdAt: row['created_at'] as Date,
    releasedAt: (row['released_at'] as Date | null) ?? null,
  };
}
