/**
 * The syndication tables (P106e · `MON-3`; ADR-166): `ad_networks`,
 * `ad_syndication_optins`, `ad_syndications` and `ad_syndication_daily`.
 * Parameterized SQL over a `DataSource`, the audience store's shape; nothing
 * outside `modules/ads` reads them.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { AdNetworkStatus, AdSyndicationStatus, ReferralFeeTerms } from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

export interface NetworkRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly adapter: string;
  readonly status: AdNetworkStatus;
  readonly createdBy: string | null;
  readonly activatedAt: Date | null;
  readonly retiredAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface OptInRow {
  readonly campaignId: string;
  readonly businessId: string;
  readonly optedInBy: string | null;
  readonly optedInAt: Date;
  readonly withdrawnBy: string | null;
  readonly withdrawnAt: Date | null;
}

export interface SyndicationRow {
  readonly id: string;
  readonly campaignId: string;
  readonly networkId: string;
  readonly status: AdSyndicationStatus;
  readonly externalRef: string | null;
  readonly syncedAt: Date | null;
  readonly withdrawnAt: Date | null;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly updatedAt: Date;
}

/** One pair the sweep may have to act on. */
export interface SweepPair {
  readonly campaignId: string;
  readonly networkId: string;
  readonly adapter: string;
  readonly networkStatus: AdNetworkStatus;
  readonly optedIn: boolean;
  readonly current: AdSyndicationStatus | null;
  readonly externalRef: string | null;
}

export interface DailyRow {
  readonly id: string;
  readonly networkId: string;
  readonly campaignId: string;
  readonly day: string;
  readonly impressions: number;
  readonly clicks: number;
  readonly currency: string;
  readonly grossMinor: number;
  readonly feeScheduleId: string | null;
  readonly feeTerms: ReferralFeeTerms | null;
  readonly networkShareMinor: number;
  readonly netMinor: number;
}

export interface DailyFigures {
  readonly impressions: number;
  readonly clicks: number;
  readonly grossMinor: number;
  readonly networkShareMinor: number;
  readonly netMinor: number;
}

export interface ReportRow {
  readonly day: string;
  readonly networkId: string;
  readonly networkName: string;
  readonly currency: string;
  readonly campaigns: number;
  readonly impressions: number;
  readonly clicks: number;
  readonly grossMinor: number;
  readonly networkShareMinor: number;
  readonly netMinor: number;
  readonly unpriced: number;
}

/** The unique index a second network with the same key trips over. */
export const NETWORK_KEY_UNIQUE = 'ad_networks_key_unique';

const NETWORK_COLUMNS = `id, key, name, adapter, status, created_by, activated_at, retired_at,
  created_at, updated_at`;
const DAILY_COLUMNS = `id, network_id, campaign_id, to_char(day, 'YYYY-MM-DD') AS day, impressions,
  clicks, currency, gross_minor, fee_schedule_id, fee_terms_json, network_share_minor, net_minor`;

type Raw = Record<string, unknown>;

@Injectable()
export class SyndicationStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* --------------------------------------------------------------- networks */

  async networks(): Promise<NetworkRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${NETWORK_COLUMNS} FROM ad_networks ORDER BY created_at, id`,
    );
    return rows.map(toNetwork);
  }

  async network(id: string, manager?: EntityManager): Promise<NetworkRow | null> {
    const rows: Raw[] = await (manager ?? this.dataSource.manager).query(
      `SELECT ${NETWORK_COLUMNS} FROM ad_networks WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toNetwork(rows[0]);
  }

  async lockNetwork(manager: EntityManager, id: string): Promise<NetworkRow | null> {
    const rows: Raw[] = await manager.query(
      `SELECT ${NETWORK_COLUMNS} FROM ad_networks WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] === undefined ? null : toNetwork(rows[0]);
  }

  async insertNetwork(
    manager: EntityManager,
    network: {
      readonly key: string;
      readonly name: string;
      readonly adapter: string;
      readonly createdBy: string;
    },
  ): Promise<NetworkRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO ad_networks (key, name, adapter, created_by) VALUES ($1, $2, $3, $4)
       RETURNING ${NETWORK_COLUMNS}`,
      [network.key, network.name, network.adapter, network.createdBy],
    );
    return toNetwork(only(rows, 'ad_networks insert'));
  }

  async patchNetwork(
    manager: EntityManager,
    id: string,
    patch: {
      readonly name?: string | undefined;
      readonly adapter?: string | undefined;
      readonly status?: AdNetworkStatus | undefined;
      readonly now: Date;
    },
  ): Promise<NetworkRow> {
    const rows: Raw[] = await manager.query(
      `WITH u AS (
         UPDATE ad_networks SET
         name = COALESCE($2, name),
         adapter = COALESCE($3, adapter),
         status = COALESCE($4, status),
         activated_at = CASE WHEN $4 = 'active' THEN $5 ELSE activated_at END,
         retired_at = CASE WHEN $4 = 'retired' THEN $5 ELSE retired_at END,
         updated_at = $5
       WHERE id = $1
       RETURNING ${NETWORK_COLUMNS}
       )
       SELECT * FROM u`,
      [id, patch.name ?? null, patch.adapter ?? null, patch.status ?? null, patch.now],
    );
    return toNetwork(only(rows, 'ad_networks update'));
  }

  /* ---------------------------------------------------------------- opt-ins */

  async optIn(campaignId: string): Promise<OptInRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT campaign_id, business_id, opted_in_by, opted_in_at, withdrawn_by, withdrawn_at
       FROM ad_syndication_optins WHERE campaign_id = $1`,
      [campaignId],
    );
    return rows[0] === undefined ? null : toOptIn(rows[0]);
  }

  /** Opt in, or opt in again after a withdrawal. Answers the row. */
  async optInTo(
    manager: EntityManager,
    campaignId: string,
    businessId: string,
    by: string,
    now: Date,
  ): Promise<OptInRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO ad_syndication_optins (campaign_id, business_id, opted_in_by, opted_in_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (campaign_id) DO UPDATE SET
         opted_in_by = CASE WHEN ad_syndication_optins.withdrawn_at IS NULL
                            THEN ad_syndication_optins.opted_in_by ELSE EXCLUDED.opted_in_by END,
         opted_in_at = CASE WHEN ad_syndication_optins.withdrawn_at IS NULL
                            THEN ad_syndication_optins.opted_in_at ELSE EXCLUDED.opted_in_at END,
         withdrawn_by = NULL,
         withdrawn_at = NULL
       RETURNING campaign_id, business_id, opted_in_by, opted_in_at, withdrawn_by, withdrawn_at`,
      [campaignId, businessId, by, now],
    );
    return toOptIn(only(rows, 'ad_syndication_optins upsert'));
  }

  /** `null` when the campaign was never opted in. Withdrawing twice keeps the first instant. */
  async withdraw(campaignId: string, by: string, now: Date): Promise<OptInRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `WITH u AS (
         UPDATE ad_syndication_optins SET
         withdrawn_by = COALESCE(withdrawn_by, $2),
         withdrawn_at = COALESCE(withdrawn_at, $3)
       WHERE campaign_id = $1
       RETURNING campaign_id, business_id, opted_in_by, opted_in_at, withdrawn_by, withdrawn_at
       )
       SELECT * FROM u`,
      [campaignId, by, now],
    );
    return rows[0] === undefined ? null : toOptIn(rows[0]);
  }

  /* ----------------------------------------------------------- syndications */

  async syndicationsOf(campaignId: string): Promise<(SyndicationRow & { networkName: string })[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT s.id, s.campaign_id, s.network_id, s.status, s.external_ref, s.synced_at,
              s.withdrawn_at, s.attempts, s.last_error, s.updated_at, n.name AS network_name
       FROM ad_syndications s JOIN ad_networks n ON n.id = s.network_id
       WHERE s.campaign_id = $1 ORDER BY n.name, n.id`,
      [campaignId],
    );
    return rows.map((row) =>
      Object.assign(toSyndication(row), { networkName: String(row['network_name']) }),
    );
  }

  /** Opted-in, not withdrawn campaigns with their country — what the switch is asked for. */
  async optedInCampaigns(
    limit: number,
  ): Promise<{ readonly campaignId: string; readonly region: string | null }[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT o.campaign_id, c.region FROM ad_syndication_optins o
       JOIN ad_campaigns c ON c.id = o.campaign_id
       WHERE o.withdrawn_at IS NULL ORDER BY o.opted_in_at, o.campaign_id LIMIT $1`,
      [limit],
    );
    return rows.map((row) => ({
      campaignId: String(row['campaign_id']),
      region: (row['region'] as string | null) ?? null,
    }));
  }

  /**
   * The pairs that may need the sweep: `wanted` campaigns (opted in, live,
   * switched on) not synced to an active network — a `failed` one only after
   * the retry gap — and synced pairs whose campaign, opt-in or network no
   * longer wants them. The pure `syndicationActionFor` still decides each one.
   */
  async sweepPairs(filter: {
    readonly wanted: readonly string[];
    readonly retryBefore: Date;
    readonly limit: number;
  }): Promise<SweepPair[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT o.campaign_id, n.id AS network_id, n.adapter, n.status AS network_status,
              (o.withdrawn_at IS NULL) AS opted_in, s.status AS current, s.external_ref
       FROM ad_syndication_optins o
       CROSS JOIN ad_networks n
       LEFT JOIN ad_syndications s ON s.campaign_id = o.campaign_id AND s.network_id = n.id
       WHERE (n.status = 'active' AND o.withdrawn_at IS NULL
              AND o.campaign_id = ANY($1::uuid[])
              AND (s.status IS NULL OR s.status IN ('pending', 'withdrawn')
                   OR (s.status = 'failed' AND s.updated_at < $2)))
          OR (s.status = 'synced'
              AND (n.status <> 'active' OR o.withdrawn_at IS NOT NULL
                   OR NOT (o.campaign_id = ANY($1::uuid[]))))
       ORDER BY s.updated_at NULLS FIRST, o.campaign_id, n.id
       LIMIT $3`,
      [[...filter.wanted], filter.retryBefore, filter.limit],
    );
    return rows.map((row) => ({
      campaignId: String(row['campaign_id']),
      networkId: String(row['network_id']),
      adapter: String(row['adapter']),
      networkStatus: row['network_status'] as AdNetworkStatus,
      optedIn: row['opted_in'] === true,
      current: (row['current'] as AdSyndicationStatus | null) ?? null,
      externalRef: (row['external_ref'] as string | null) ?? null,
    }));
  }

  async markSynced(
    campaignId: string,
    networkId: string,
    externalRef: string,
    now: Date,
  ): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO ad_syndications (campaign_id, network_id, status, external_ref, synced_at, updated_at)
       VALUES ($1, $2, 'synced', $3, $4, $4)
       ON CONFLICT (campaign_id, network_id) DO UPDATE SET
         status = 'synced', external_ref = EXCLUDED.external_ref, synced_at = EXCLUDED.synced_at,
         withdrawn_at = NULL, attempts = 0, last_error = NULL, updated_at = EXCLUDED.updated_at`,
      [campaignId, networkId, externalRef, now],
    );
  }

  async markWithdrawn(campaignId: string, networkId: string, now: Date): Promise<void> {
    await this.dataSource.query(
      `UPDATE ad_syndications SET status = 'withdrawn', withdrawn_at = $3, attempts = 0,
         last_error = NULL, updated_at = $3
       WHERE campaign_id = $1 AND network_id = $2`,
      [campaignId, networkId, now],
    );
  }

  /**
   * A call that failed. A sync that never reached the network is `failed`; a
   * withdrawal that failed stays `synced` (the money may still be spending)
   * and is retried by the next sweep.
   */
  async markFailed(
    campaignId: string,
    networkId: string,
    action: 'sync' | 'withdraw',
    error: string,
    now: Date,
  ): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO ad_syndications (campaign_id, network_id, status, attempts, last_error, updated_at)
       VALUES ($1, $2, 'failed', 1, $3, $4)
       ON CONFLICT (campaign_id, network_id) DO UPDATE SET
         status = CASE WHEN $5 = 'withdraw' THEN ad_syndications.status ELSE 'failed' END,
         attempts = ad_syndications.attempts + 1, last_error = EXCLUDED.last_error,
         updated_at = EXCLUDED.updated_at`,
      [campaignId, networkId, error.slice(0, 500), now, action],
    );
  }

  /** Every reference a network held at some point of `[from, until)`, with its campaign. */
  async referencesDuring(
    networkId: string,
    from: Date,
    until: Date,
  ): Promise<{ readonly externalRef: string; readonly campaignId: string }[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT external_ref, campaign_id FROM ad_syndications
       WHERE network_id = $1 AND external_ref IS NOT NULL AND synced_at IS NOT NULL
         AND synced_at < $3 AND (withdrawn_at IS NULL OR withdrawn_at >= $2)`,
      [networkId, from, until],
    );
    return rows.map((row) => ({
      externalRef: String(row['external_ref']),
      campaignId: String(row['campaign_id']),
    }));
  }

  /* ------------------------------------------------------------------ daily */

  async daily(networkId: string, campaignId: string, day: string): Promise<DailyRow | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${DAILY_COLUMNS} FROM ad_syndication_daily
       WHERE network_id = $1 AND campaign_id = $2 AND day = $3`,
      [networkId, campaignId, day],
    );
    return rows[0] === undefined ? null : toDaily(rows[0]);
  }

  /** `false` when the day was already reported (a race): the caller updates instead. */
  async insertDaily(row: {
    readonly networkId: string;
    readonly campaignId: string;
    readonly day: string;
    readonly currency: string;
    readonly feeScheduleId: string | null;
    readonly feeTerms: ReferralFeeTerms | null;
    readonly figures: DailyFigures;
    readonly now: Date;
  }): Promise<boolean> {
    const rows: Raw[] = await this.dataSource.query(
      `INSERT INTO ad_syndication_daily (network_id, campaign_id, day, impressions, clicks, currency,
         gross_minor, fee_schedule_id, fee_terms_json, network_share_minor, net_minor, reported_at,
         updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $12)
       ON CONFLICT (network_id, campaign_id, day) DO NOTHING
       RETURNING id`,
      [
        row.networkId,
        row.campaignId,
        row.day,
        row.figures.impressions,
        row.figures.clicks,
        row.currency,
        row.figures.grossMinor,
        row.feeScheduleId,
        row.feeTerms === null ? null : JSON.stringify(row.feeTerms),
        row.figures.networkShareMinor,
        row.figures.netMinor,
        row.now,
      ],
    );
    return rows.length > 0;
  }

  /** A restated day: the figures move, the terms do not (the trigger holds that). */
  async restateDaily(id: string, figures: DailyFigures, now: Date): Promise<void> {
    await this.dataSource.query(
      `UPDATE ad_syndication_daily SET impressions = $2, clicks = $3, gross_minor = $4,
         network_share_minor = $5, net_minor = $6, updated_at = $7
       WHERE id = $1`,
      [
        id,
        figures.impressions,
        figures.clicks,
        figures.grossMinor,
        figures.networkShareMinor,
        figures.netMinor,
        now,
      ],
    );
  }

  /** A campaign's reported days, newest first, for its business. */
  async daysOf(campaignId: string, limit: number): Promise<DailyRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${DAILY_COLUMNS} FROM ad_syndication_daily
       WHERE campaign_id = $1 ORDER BY day DESC, network_id LIMIT $2`,
      [campaignId, limit],
    );
    return rows.map(toDaily);
  }

  /** Each network's days in `[from, to]`, one row per currency. */
  async report(from: string, to: string, networkId: string | null): Promise<ReportRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, d.network_id, n.name AS network_name, d.currency,
              count(*)::int AS campaigns, sum(d.impressions)::bigint AS impressions,
              sum(d.clicks)::bigint AS clicks, sum(d.gross_minor)::bigint AS gross_minor,
              sum(d.network_share_minor)::bigint AS network_share_minor,
              sum(d.net_minor)::bigint AS net_minor,
              count(*) FILTER (WHERE d.fee_terms_json IS NULL)::int AS unpriced
       FROM ad_syndication_daily d JOIN ad_networks n ON n.id = d.network_id
       WHERE d.day BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR d.network_id = $3)
       GROUP BY d.day, d.network_id, n.name, d.currency
       ORDER BY d.day DESC, n.name, d.network_id, d.currency`,
      [from, to, networkId],
    );
    return rows.map((row) => ({
      day: String(row['day']),
      networkId: String(row['network_id']),
      networkName: String(row['network_name']),
      currency: String(row['currency']),
      campaigns: Number(row['campaigns']),
      impressions: Number(row['impressions']),
      clicks: Number(row['clicks']),
      grossMinor: Number(row['gross_minor']),
      networkShareMinor: Number(row['network_share_minor']),
      netMinor: Number(row['net_minor']),
      unpriced: Number(row['unpriced']),
    }));
  }

  /* ---------------------------------------------------------------- erasure */

  /** `AUTH-6`: the rows keep what happened and forget who did it. */
  async forgetPerson(userId: string): Promise<number> {
    const rows: { n: number }[] = await this.dataSource.query(
      `WITH a AS (
         UPDATE ad_networks SET created_by = NULL WHERE created_by = $1 RETURNING 1
       ), b AS (
         UPDATE ad_syndication_optins SET opted_in_by = NULL WHERE opted_in_by = $1 RETURNING 1
       ), c AS (
         UPDATE ad_syndication_optins SET withdrawn_by = NULL WHERE withdrawn_by = $1 RETURNING 1
       )
       SELECT ((SELECT count(*) FROM a) + (SELECT count(*) FROM b) + (SELECT count(*) FROM c))::int AS n`,
      [userId],
    );
    return rows[0]?.n ?? 0;
  }

  /** `AUTH-8`: the campaigns this account opted in to network reach. */
  async optInsBy(userId: string): Promise<OptInRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT campaign_id, business_id, opted_in_by, opted_in_at, withdrawn_by, withdrawn_at
       FROM ad_syndication_optins WHERE opted_in_by = $1 OR withdrawn_by = $1
       ORDER BY opted_in_at DESC LIMIT 500`,
      [userId],
    );
    return rows.map(toOptIn);
  }
}

function only(rows: readonly Raw[], what: string): Raw {
  const row = rows[0];
  if (row === undefined) throw new Error(`${what} returned no row`);
  return row;
}

function dateOrNull(value: unknown): Date | null {
  return value === null || value === undefined ? null : new Date(value as string | Date);
}

function toNetwork(row: Raw): NetworkRow {
  return {
    id: String(row['id']),
    key: String(row['key']),
    name: String(row['name']),
    adapter: String(row['adapter']),
    status: row['status'] as AdNetworkStatus,
    createdBy: (row['created_by'] as string | null) ?? null,
    activatedAt: dateOrNull(row['activated_at']),
    retiredAt: dateOrNull(row['retired_at']),
    createdAt: new Date(row['created_at'] as string | Date),
    updatedAt: new Date(row['updated_at'] as string | Date),
  };
}

function toOptIn(row: Raw): OptInRow {
  return {
    campaignId: String(row['campaign_id']),
    businessId: String(row['business_id']),
    optedInBy: (row['opted_in_by'] as string | null) ?? null,
    optedInAt: new Date(row['opted_in_at'] as string | Date),
    withdrawnBy: (row['withdrawn_by'] as string | null) ?? null,
    withdrawnAt: dateOrNull(row['withdrawn_at']),
  };
}

function toSyndication(row: Raw): SyndicationRow {
  return {
    id: String(row['id']),
    campaignId: String(row['campaign_id']),
    networkId: String(row['network_id']),
    status: row['status'] as AdSyndicationStatus,
    externalRef: (row['external_ref'] as string | null) ?? null,
    syncedAt: dateOrNull(row['synced_at']),
    withdrawnAt: dateOrNull(row['withdrawn_at']),
    attempts: Number(row['attempts']),
    lastError: (row['last_error'] as string | null) ?? null,
    updatedAt: new Date(row['updated_at'] as string | Date),
  };
}

function toDaily(row: Raw): DailyRow {
  return {
    id: String(row['id']),
    networkId: String(row['network_id']),
    campaignId: String(row['campaign_id']),
    day: String(row['day']),
    impressions: Number(row['impressions']),
    clicks: Number(row['clicks']),
    currency: String(row['currency']).trim(),
    grossMinor: Number(row['gross_minor']),
    feeScheduleId: (row['fee_schedule_id'] as string | null) ?? null,
    feeTerms: (row['fee_terms_json'] as ReferralFeeTerms | null) ?? null,
    networkShareMinor: Number(row['network_share_minor']),
    netMinor: Number(row['net_minor']),
  };
}
