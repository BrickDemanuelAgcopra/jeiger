/**
 * `organization_lead_routing` and `organization_lead_routes` (P101b · `ADS-3`;
 * ADR-142 §1). Plain SQL; nothing outside `modules/business/organizations`
 * reads these tables.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { LeadRoutingAction, LeadRoutingRule, LeadRoutingSource } from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface LeadRoutingRow {
  readonly organizationId: string;
  readonly rules: LeadRoutingRule[];
  readonly fallback: LeadRoutingAction;
  /** Round-robin positions: `leadRoutingCursorKey(ruleIndex)` → next position. */
  readonly cursors: Record<string, number>;
  readonly updatedBy: string | null;
  readonly updatedAt: Date;
}

export interface LeadRouteRow {
  readonly id: string;
  readonly organizationId: string;
  readonly source: LeadRoutingSource;
  readonly sourceId: string;
  readonly businessId: string;
  readonly ruleIndex: number | null;
  readonly ruleName: string | null;
  readonly assigneeUserId: string | null;
  readonly routedAt: Date;
}

type Raw = Record<string, unknown>;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const textOrNull = (value: unknown): string | null => (value === null ? null : String(value));

function toRouting(row: Raw): LeadRoutingRow {
  return {
    organizationId: String(row['organization_id']),
    rules: row['rules'] as LeadRoutingRule[],
    fallback: row['fallback'] as LeadRoutingAction,
    cursors: (row['cursors'] ?? {}) as Record<string, number>,
    updatedBy: textOrNull(row['updated_by']),
    updatedAt: date(row['updated_at']),
  };
}

function toRoute(row: Raw): LeadRouteRow {
  return {
    id: String(row['id']),
    organizationId: String(row['organization_id']),
    source: String(row['source']) as LeadRoutingSource,
    sourceId: String(row['source_id']),
    businessId: String(row['business_id']),
    ruleIndex: row['rule_index'] === null ? null : Number(row['rule_index']),
    ruleName: textOrNull(row['rule_name']),
    assigneeUserId: textOrNull(row['assignee_user_id']),
    routedAt: date(row['routed_at']),
  };
}

@Injectable()
export class LeadRoutingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** The rule set, optionally locked for the rest of `manager`'s transaction. */
  async routingOf(
    organizationId: string,
    manager?: EntityManager,
    lock = false,
  ): Promise<LeadRoutingRow | null> {
    const rows = (await (manager ?? this.dataSource.manager).query(
      `SELECT * FROM organization_lead_routing WHERE organization_id = $1${lock ? ' FOR UPDATE' : ''}`,
      [organizationId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toRouting(row);
  }

  /** Replace the rule set; every round-robin starts again. */
  async saveRouting(
    organizationId: string,
    rules: readonly LeadRoutingRule[],
    fallback: LeadRoutingAction,
    actorId: string,
    manager: EntityManager,
  ): Promise<LeadRoutingRow> {
    const rows = (await manager.query(
      `INSERT INTO organization_lead_routing
         (organization_id, rules, fallback, cursors, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3::jsonb, '{}'::jsonb, $4, now())
       ON CONFLICT (organization_id) DO UPDATE SET
         rules = EXCLUDED.rules, fallback = EXCLUDED.fallback, cursors = '{}'::jsonb,
         updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING *`,
      [organizationId, JSON.stringify(rules), JSON.stringify(fallback), actorId],
    )) as Raw[];
    return toRouting(rows[0] as Raw);
  }

  async setCursors(
    organizationId: string,
    cursors: Readonly<Record<string, number>>,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE organization_lead_routing SET cursors = $2::jsonb WHERE organization_id = $1`,
      [organizationId, JSON.stringify(cursors)],
    );
  }

  /**
   * Record one routed lead. `UNIQUE (source, source_id)` is the "routed once"
   * rule: a redelivered event inserts nothing and answers `null`.
   */
  async insertRoute(
    input: Omit<LeadRouteRow, 'id' | 'routedAt'> & { readonly routedAt: Date },
    manager: EntityManager,
  ): Promise<LeadRouteRow | null> {
    const rows = (await manager.query(
      `INSERT INTO organization_lead_routes
         (organization_id, source, source_id, business_id, rule_index, rule_name,
          assignee_user_id, routed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (source, source_id) DO NOTHING
       RETURNING *`,
      [
        input.organizationId,
        input.source,
        input.sourceId,
        input.businessId,
        input.ruleIndex,
        input.ruleName,
        input.assigneeUserId,
        input.routedAt,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toRoute(row);
  }

  async routeOf(source: LeadRoutingSource, sourceId: string): Promise<LeadRouteRow | null> {
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM organization_lead_routes WHERE source = $1 AND source_id = $2`,
      [source, sourceId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toRoute(row);
  }

  /** Newest first, keyset on `(routed_at, id)`. */
  async routesOf(
    organizationId: string,
    before: { readonly at: Date; readonly id: string } | null,
    limit: number,
  ): Promise<LeadRouteRow[]> {
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM organization_lead_routes
        WHERE organization_id = $1
          AND ($2::timestamptz IS NULL OR (routed_at, id) < ($2::timestamptz, $3::uuid))
        ORDER BY routed_at DESC, id DESC
        LIMIT $4`,
      [organizationId, before?.at ?? null, before?.id ?? null, limit],
    )) as Raw[];
    return rows.map(toRoute);
  }

  /* ---------------------------------------------------------------- AUTH-6 */

  /** The leads routed to an account, for its export. */
  async routesAssignedTo(userId: string): Promise<LeadRouteRow[]> {
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM organization_lead_routes WHERE assignee_user_id = $1 ORDER BY routed_at`,
      [userId],
    )) as Raw[];
    return rows.map(toRoute);
  }

  /**
   * Erasure: the account leaves both tables and the rows stay (they are the
   * organization's record of its leads). A rule set naming the account keeps
   * naming an id nobody holds, which routing then skips as ineligible.
   */
  async forget(userId: string, manager: EntityManager): Promise<number> {
    const routes = (await manager.query(
      `WITH changed AS (
         UPDATE organization_lead_routes SET assignee_user_id = NULL
          WHERE assignee_user_id = $1 RETURNING 1
       ) SELECT count(*)::int AS n FROM changed`,
      [userId],
    )) as Raw[];
    await manager.query(
      `UPDATE organization_lead_routing SET updated_by = NULL WHERE updated_by = $1`,
      [userId],
    );
    return Number(routes[0]?.['n'] ?? 0);
  }
}
