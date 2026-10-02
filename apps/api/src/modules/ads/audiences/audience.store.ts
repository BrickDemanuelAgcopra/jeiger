/**
 * `ad_audiences` and the campaigns that name one (P101g · `ADS-3`; ADR-145).
 * Parameterized SQL over a `DataSource`, the attribution store's shape;
 * nothing outside `modules/ads` reads them. No row here names a member of an
 * audience — only its author, and only until they are erased.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';

export interface AudienceRow {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  /** As stored; parsed with `AdAudienceRulesSchema` by whoever uses it. */
  readonly rules: unknown;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** Campaigns that are not completed or cancelled and name it. */
  readonly campaignsUsing: number;
}

interface RawAudience {
  id: string;
  organization_id: string;
  name: string;
  rules: unknown;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  campaigns_using: number | string;
}

/** The unique index a second audience of the same name trips over. */
export const AUDIENCE_NAME_KEY = 'ad_audiences_name_key';

const LIVE_CAMPAIGNS = `(SELECT count(*) FROM ad_campaigns c
   WHERE c.audience_id = a.id AND c.status NOT IN ('completed', 'cancelled'))::int`;
const COLUMNS = `a.id, a.organization_id, a.name, a.rules, a.created_by, a.created_at, a.updated_at,
  ${LIVE_CAMPAIGNS} AS campaigns_using`;

@Injectable()
export class AudienceStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  async listOf(organizationId: string): Promise<AudienceRow[]> {
    const rows: RawAudience[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_audiences a WHERE a.organization_id = $1 ORDER BY lower(a.name), a.id`,
      [organizationId],
    );
    return rows.map(toRow);
  }

  async find(id: string, manager?: EntityManager): Promise<AudienceRow | null> {
    const rows: RawAudience[] = await (manager ?? this.dataSource.manager).query(
      `SELECT ${COLUMNS} FROM ad_audiences a WHERE a.id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toRow(rows[0]);
  }

  /** The audiences these campaigns name, for the candidate cache. */
  async byIds(ids: readonly string[]): Promise<Map<string, AudienceRow>> {
    if (ids.length === 0) return new Map();
    const rows: RawAudience[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_audiences a WHERE a.id = ANY($1::uuid[])`,
      [[...ids]],
    );
    return new Map(rows.map((row) => [row.id, toRow(row)]));
  }

  /**
   * Lock the organization's audiences against a concurrent create, so the
   * count a cap is checked against is the count that is written to.
   */
  async lockOrganization(manager: EntityManager, organizationId: string): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext('ad_audiences:' || $1))`, [
      organizationId,
    ]);
  }

  /**
   * Lock one audience row. `share` while a campaign is made to name it,
   * `update` while it is deleted — so a delete cannot slip between a
   * campaign's check and its write.
   */
  async lock(
    manager: EntityManager,
    id: string,
    mode: 'share' | 'update',
  ): Promise<{ readonly organizationId: string } | null> {
    const rows: { organization_id: string }[] = await manager.query(
      `SELECT organization_id FROM ad_audiences WHERE id = $1 FOR ${mode === 'share' ? 'SHARE' : 'UPDATE'}`,
      [id],
    );
    return rows[0] === undefined ? null : { organizationId: rows[0].organization_id };
  }

  async countOf(manager: EntityManager, organizationId: string): Promise<number> {
    const rows: { n: number }[] = await manager.query(
      `SELECT count(*)::int AS n FROM ad_audiences WHERE organization_id = $1`,
      [organizationId],
    );
    return rows[0]?.n ?? 0;
  }

  async insert(
    manager: EntityManager,
    audience: {
      readonly organizationId: string;
      readonly name: string;
      readonly rules: unknown;
      readonly createdBy: string;
    },
  ): Promise<string> {
    const rows: { id: string }[] = await manager.query(
      `INSERT INTO ad_audiences (organization_id, name, rules, created_by)
       VALUES ($1, $2, $3::jsonb, $4) RETURNING id`,
      [audience.organizationId, audience.name, JSON.stringify(audience.rules), audience.createdBy],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('ad_audiences insert returned no id');
    return id;
  }

  /** `true` when the organization's audience existed and was changed. */
  async update(
    manager: EntityManager,
    organizationId: string,
    id: string,
    write: { readonly name: string; readonly rules: unknown },
  ): Promise<boolean> {
    const rows: { id: string }[] = await manager.query(
      `WITH changed AS (
         UPDATE ad_audiences SET name = $3, rules = $4::jsonb, updated_at = now()
          WHERE id = $1 AND organization_id = $2 RETURNING id)
       SELECT id FROM changed`,
      [id, organizationId, write.name, JSON.stringify(write.rules)],
    );
    return rows.length > 0;
  }

  /** Campaigns not yet completed or cancelled that name it — what a delete would strand. */
  async liveCampaignsNaming(manager: EntityManager, id: string): Promise<number> {
    const rows: { n: number }[] = await manager.query(
      `SELECT count(*)::int AS n FROM ad_campaigns
        WHERE audience_id = $1 AND status NOT IN ('completed', 'cancelled')`,
      [id],
    );
    return rows[0]?.n ?? 0;
  }

  async delete(manager: EntityManager, organizationId: string, id: string): Promise<boolean> {
    const rows: { id: string }[] = await manager.query(
      `WITH gone AS (DELETE FROM ad_audiences WHERE id = $1 AND organization_id = $2 RETURNING id)
       SELECT id FROM gone`,
      [id, organizationId],
    );
    return rows.length > 0;
  }

  /** `GET /admin/ads/audiences` — newest first, optionally one organization's. */
  async page(filter: {
    readonly organizationId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: AudienceRow[]; readonly total: number }> {
    const where = filter.organizationId === undefined ? '' : 'WHERE a.organization_id = $3';
    const params: unknown[] = [filter.limit, filter.offset];
    if (filter.organizationId !== undefined) params.push(filter.organizationId);
    const rows: RawAudience[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_audiences a ${where}
        ORDER BY a.created_at DESC, a.id LIMIT $1 OFFSET $2`,
      params,
    );
    const counted: { n: number }[] = await this.dataSource.query(
      `SELECT count(*)::int AS n FROM ad_audiences a ${where.replace('$3', '$1')}`,
      filter.organizationId === undefined ? [] : [filter.organizationId],
    );
    return { items: rows.map(toRow), total: counted[0]?.n ?? 0 };
  }

  /** `AUTH-6` · the audiences an account wrote, for its export. */
  async writtenBy(userId: string): Promise<AudienceRow[]> {
    const rows: RawAudience[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_audiences a WHERE a.created_by = $1 ORDER BY a.created_at`,
      [userId],
    );
    return rows.map(toRow);
  }

  /** `AUTH-6` · erasure keeps the organization's audience and forgets who wrote it. */
  async forgetAuthor(userId: string): Promise<number> {
    const rows: { id: string }[] = await this.dataSource.query(
      `WITH changed AS (UPDATE ad_audiences SET created_by = NULL WHERE created_by = $1 RETURNING id)
       SELECT id FROM changed`,
      [userId],
    );
    return rows.length;
  }
}

function toRow(raw: RawAudience): AudienceRow {
  return {
    id: raw.id,
    organizationId: raw.organization_id,
    name: raw.name,
    rules: raw.rules,
    createdBy: raw.created_by,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    campaignsUsing: Number(raw.campaigns_using),
  };
}
