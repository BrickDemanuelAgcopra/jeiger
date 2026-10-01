/**
 * The public API's six tables (migration `1789008200000-CreatePublicApi`).
 *
 * Plain parameterised SQL through `manager.query` and explicit row mappers,
 * with no TypeORM entities: every table here has a composite or natural key a
 * `@PrimaryColumn` would have to guess at, and an identity map that silently
 * merges two rows of one key is the q681 bug. `bigint` columns are read as text
 * and converted at this edge, so no service does arithmetic on a string.
 *
 * Nothing outside `modules/monetization/public-api` reads these tables.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import type {
  ApiApplicationStatus,
  ApiBillingStatus,
  ApiPlanFields,
  ApiPlanInput,
  ApiPlanStatus,
  ApiUsageMonthStatus,
  CurrencyCode,
  PublicApiResource,
  PublicApiScope,
} from '@jeiger/contracts';

import { ownerIds } from './public-api.owner.js';
import type {
  ApiApplicationRow,
  ApiKeyRow,
  ApiOauthClientRow,
  ApiOwner,
  ApiPlanRow,
  ApiUsageDailyRow,
  ApiUsageMonthlyRow,
} from './public-api.types.js';

type Raw = Record<string, unknown>;

const text = (value: unknown): string => String(value);
const textOrNull = (value: unknown): string | null => (value === null ? null : String(value));
const num = (value: unknown): number => Number(value);
const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null => (value === null ? null : date(value));
const day = (value: unknown): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

function toPlan(row: Raw): ApiPlanRow {
  return {
    id: text(row['id']),
    slug: text(row['slug']),
    name: text(row['name']),
    description: textOrNull(row['description']),
    status: text(row['status']) as ApiPlanStatus,
    includedCallsPerMonth: num(row['included_calls_per_month']),
    rateLimitPerMinute: num(row['rate_limit_per_minute']),
    scopes: strings(row['scopes']) as PublicApiScope[],
    fields: (row['fields_json'] ?? {}) as ApiPlanFields,
    priceMinor: num(row['price_minor']),
    currency: text(row['currency']) as CurrencyCode,
    createdAt: date(row['created_at']),
    updatedAt: date(row['updated_at']),
  };
}

function toApplication(row: Raw, prefix = ''): ApiApplicationRow {
  return {
    id: text(row[`${prefix}id`]),
    businessId: textOrNull(row[`${prefix}business_id`]),
    networkId: textOrNull(row[`${prefix}network_id`] ?? null),
    apiPlanId: text(row[`${prefix}api_plan_id`]),
    name: text(row[`${prefix}name`]),
    description: textOrNull(row[`${prefix}description`]),
    status: text(row[`${prefix}status`]) as ApiApplicationStatus,
    suspendedReason: textOrNull(row[`${prefix}suspended_reason`]),
    suspendedAt: dateOrNull(row[`${prefix}suspended_at`]),
    billingStatus: text(row[`${prefix}billing_status`]) as ApiBillingStatus,
    apiVersion: text(row[`${prefix}api_version`]),
    createdBy: textOrNull(row[`${prefix}created_by`]),
    createdAt: date(row[`${prefix}created_at`]),
    updatedAt: date(row[`${prefix}updated_at`]),
  };
}

function toKey(row: Raw): ApiKeyRow {
  return {
    id: text(row['id']),
    applicationId: text(row['application_id']),
    name: text(row['name']),
    prefix: text(row['prefix']),
    scopes: strings(row['scopes']) as PublicApiScope[],
    allowedCidrs: strings(row['allowed_cidrs']),
    status: text(row['status']) as ApiKeyRow['status'],
    lastUsedAt: dateOrNull(row['last_used_at']),
    createdBy: textOrNull(row['created_by']),
    createdAt: date(row['created_at']),
    revokedAt: dateOrNull(row['revoked_at']),
  };
}

function toClient(row: Raw): ApiOauthClientRow {
  return {
    id: text(row['id']),
    applicationId: text(row['application_id']),
    name: text(row['name']),
    clientId: text(row['client_id']),
    secretHash: text(row['secret_hash']),
    scopes: strings(row['scopes']) as PublicApiScope[],
    status: text(row['status']) as ApiOauthClientRow['status'],
    createdBy: textOrNull(row['created_by']),
    createdAt: date(row['created_at']),
    revokedAt: dateOrNull(row['revoked_at']),
  };
}

function toMonth(row: Raw): ApiUsageMonthlyRow {
  return {
    applicationId: text(row['application_id']),
    month: text(row['month']),
    apiPlanId: text(row['api_plan_id']),
    includedCalls: num(row['included_calls']),
    calls: num(row['calls']),
    overageCalls: num(row['overage_calls']),
    overageAmountMinor: num(row['overage_amount_minor']),
    currency: text(row['currency']) as CurrencyCode,
    feeScheduleId: textOrNull(row['fee_schedule_id']),
    status: text(row['status']) as ApiUsageMonthStatus,
    computedAt: date(row['computed_at']),
    closedAt: dateOrNull(row['closed_at']),
  };
}

/** The columns of `api_applications`, aliased so a join can read them beside another table's. */
const APPLICATION_COLUMNS = [
  'id',
  'business_id',
  'network_id',
  'api_plan_id',
  'name',
  'description',
  'status',
  'suspended_reason',
  'suspended_at',
  'billing_status',
  'api_version',
  'created_by',
  'created_at',
  'updated_at',
]
  .map((column) => `a.${column} AS app_${column}`)
  .join(', ');

/** A credential row with its application and tier — the gateway's one read. */
export interface CredentialJoin<T> {
  readonly credential: T;
  readonly application: ApiApplicationRow;
  readonly plan: ApiPlanRow;
}

@Injectable()
export class PublicApiStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private m(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** `pg_advisory_xact_lock` on a scope — the P44 rule for a count across rows. */
  async lockScope(scope: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [scope]);
  }

  /* ------------------------------------------------------------------ plans */

  async listPlans(status?: ApiPlanStatus): Promise<ApiPlanRow[]> {
    const rows = await this.m().query<Raw[]>(
      `SELECT * FROM api_plans WHERE ($1::text IS NULL OR status = $1)
        ORDER BY price_minor ASC, slug ASC`,
      [status ?? null],
    );
    return rows.map(toPlan);
  }

  async findPlan(id: string, manager?: EntityManager): Promise<ApiPlanRow | null> {
    const [row] = await this.m(manager).query<Raw[]>(`SELECT * FROM api_plans WHERE id = $1`, [id]);
    return row === undefined ? null : toPlan(row);
  }

  async findPlanBySlug(slug: string): Promise<ApiPlanRow | null> {
    const [row] = await this.m().query<Raw[]>(`SELECT * FROM api_plans WHERE slug = $1`, [slug]);
    return row === undefined ? null : toPlan(row);
  }

  async lockPlan(id: string, manager: EntityManager): Promise<ApiPlanRow | null> {
    const [row] = await manager.query<Raw[]>(`SELECT * FROM api_plans WHERE id = $1 FOR UPDATE`, [
      id,
    ]);
    return row === undefined ? null : toPlan(row);
  }

  async insertPlan(
    input: ApiPlanInput,
    actorId: string,
    manager: EntityManager,
  ): Promise<ApiPlanRow> {
    const [row] = await manager.query<Raw[]>(
      `INSERT INTO api_plans
         (slug, name, description, included_calls_per_month, rate_limit_per_minute, scopes,
          fields_json, price_minor, currency, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6::text[], $7::jsonb, $8, $9, $10)
       RETURNING *`,
      [
        input.slug,
        input.name,
        input.description,
        input.includedCallsPerMonth,
        input.rateLimitPerMinute,
        [...input.scopes],
        JSON.stringify(input.fields),
        input.priceMinor,
        input.currency,
        actorId,
      ],
    );
    return toPlan(row as Raw);
  }

  async updatePlan(
    id: string,
    input: ApiPlanInput,
    actorId: string,
    manager: EntityManager,
  ): Promise<ApiPlanRow> {
    const [row] = await manager.query<Raw[]>(
      `WITH changed AS (
         UPDATE api_plans
            SET slug = $2, name = $3, description = $4, included_calls_per_month = $5,
                rate_limit_per_minute = $6, scopes = $7::text[], fields_json = $8::jsonb,
                price_minor = $9, currency = $10, updated_by = $11, updated_at = now()
          WHERE id = $1
          RETURNING *)
       SELECT * FROM changed`,
      [
        id,
        input.slug,
        input.name,
        input.description,
        input.includedCallsPerMonth,
        input.rateLimitPerMinute,
        [...input.scopes],
        JSON.stringify(input.fields),
        input.priceMinor,
        input.currency,
        actorId,
      ],
    );
    return toPlan(row as Raw);
  }

  async setPlanStatus(
    id: string,
    status: ApiPlanStatus,
    actorId: string,
    manager: EntityManager,
  ): Promise<ApiPlanRow> {
    const [row] = await manager.query<Raw[]>(
      `WITH changed AS (
         UPDATE api_plans SET status = $2, updated_by = $3, updated_at = now()
          WHERE id = $1 RETURNING *)
       SELECT * FROM changed`,
      [id, status, actorId],
    );
    return toPlan(row as Raw);
  }

  /* ----------------------------------------------------------- applications */

  /** P100h · an owner is matched as `business_id = $1 OR network_id = $2`, one of the two null. */
  async applicationsOf(owner: ApiOwner): Promise<ApiApplicationRow[]> {
    const ids = ownerIds(owner);
    const rows = await this.m().query<Raw[]>(
      `SELECT * FROM api_applications WHERE business_id = $1 OR network_id = $2
        ORDER BY created_at ASC, id ASC`,
      [ids.businessId, ids.networkId],
    );
    return rows.map((row) => toApplication(row));
  }

  async adminApplications(filter: {
    readonly businessId?: string | undefined;
    readonly networkId?: string | undefined;
    readonly status?: ApiApplicationStatus | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: ApiApplicationRow[]; total: number }> {
    const params = [filter.businessId ?? null, filter.status ?? null, filter.networkId ?? null];
    const where =
      `($1::uuid IS NULL OR business_id = $1) AND ($2::text IS NULL OR status = $2)` +
      ` AND ($3::uuid IS NULL OR network_id = $3)`;
    const [rows, [count]] = await Promise.all([
      this.m().query<Raw[]>(
        `SELECT * FROM api_applications WHERE ${where}
          ORDER BY created_at DESC, id ASC LIMIT $4 OFFSET $5`,
        [...params, filter.limit, filter.offset],
      ),
      this.m().query<{ total: string }[]>(
        `SELECT count(*) AS total FROM api_applications WHERE ${where}`,
        params,
      ),
    ]);
    return { items: rows.map((row) => toApplication(row)), total: Number(count?.total ?? 0) };
  }

  async findApplication(id: string, manager?: EntityManager): Promise<ApiApplicationRow | null> {
    const [row] = await this.m(manager).query<Raw[]>(
      `SELECT * FROM api_applications WHERE id = $1`,
      [id],
    );
    return row === undefined ? null : toApplication(row);
  }

  async lockApplication(id: string, manager: EntityManager): Promise<ApiApplicationRow | null> {
    const [row] = await manager.query<Raw[]>(
      `SELECT * FROM api_applications WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return row === undefined ? null : toApplication(row);
  }

  async countApplications(owner: ApiOwner, manager: EntityManager): Promise<number> {
    const ids = ownerIds(owner);
    const [row] = await manager.query<{ total: string }[]>(
      `SELECT count(*) AS total FROM api_applications WHERE business_id = $1 OR network_id = $2`,
      [ids.businessId, ids.networkId],
    );
    return Number(row?.total ?? 0);
  }

  async insertApplication(
    values: {
      readonly owner: ApiOwner;
      readonly apiPlanId: string;
      readonly name: string;
      readonly description: string | null;
      readonly apiVersion: string;
      readonly createdBy: string;
    },
    manager: EntityManager,
  ): Promise<ApiApplicationRow> {
    const [row] = await manager.query<Raw[]>(
      `INSERT INTO api_applications
         (business_id, network_id, api_plan_id, name, description, api_version, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        ownerIds(values.owner).businessId,
        ownerIds(values.owner).networkId,
        values.apiPlanId,
        values.name,
        values.description,
        values.apiVersion,
        values.createdBy,
      ],
    );
    return toApplication(row as Raw);
  }

  async updateApplication(
    id: string,
    values: {
      readonly apiPlanId: string;
      readonly name: string;
      readonly description: string | null;
      readonly apiVersion: string;
    },
    manager: EntityManager,
  ): Promise<ApiApplicationRow> {
    const [row] = await manager.query<Raw[]>(
      `WITH changed AS (
         UPDATE api_applications
            SET api_plan_id = $2, name = $3, description = $4, api_version = $5, updated_at = now()
          WHERE id = $1 RETURNING *)
       SELECT * FROM changed`,
      [id, values.apiPlanId, values.name, values.description, values.apiVersion],
    );
    return toApplication(row as Raw);
  }

  async setApplicationStatus(
    id: string,
    suspension: { readonly reason: string; readonly at: Date } | null,
    manager: EntityManager,
  ): Promise<ApiApplicationRow> {
    const [row] = await manager.query<Raw[]>(
      `WITH changed AS (
         UPDATE api_applications
            SET status = CASE WHEN $2::text IS NULL THEN 'active' ELSE 'suspended' END,
                suspended_reason = $2, suspended_at = $3, updated_at = now()
          WHERE id = $1 RETURNING *)
       SELECT * FROM changed`,
      [id, suspension?.reason ?? null, suspension?.at ?? null],
    );
    return toApplication(row as Raw);
  }

  /* ------------------------------------------------------------ credentials */

  async keysOf(applicationId: string): Promise<ApiKeyRow[]> {
    const rows = await this.m().query<Raw[]>(
      `SELECT * FROM api_keys WHERE application_id = $1 ORDER BY created_at ASC, id ASC`,
      [applicationId],
    );
    return rows.map(toKey);
  }

  async clientsOf(applicationId: string): Promise<ApiOauthClientRow[]> {
    const rows = await this.m().query<Raw[]>(
      `SELECT * FROM api_oauth_clients WHERE application_id = $1 ORDER BY created_at ASC, id ASC`,
      [applicationId],
    );
    return rows.map(toClient);
  }

  async countLiveCredentials(applicationId: string, manager: EntityManager): Promise<number> {
    const [row] = await manager.query<{ total: string }[]>(
      `SELECT (SELECT count(*) FROM api_keys WHERE application_id = $1 AND status = 'active')
            + (SELECT count(*) FROM api_oauth_clients WHERE application_id = $1 AND status = 'active')
              AS total`,
      [applicationId],
    );
    return Number(row?.total ?? 0);
  }

  async insertKey(
    values: {
      readonly applicationId: string;
      readonly name: string;
      readonly keyHash: string;
      readonly prefix: string;
      readonly scopes: readonly PublicApiScope[];
      readonly allowedCidrs: readonly string[];
      readonly createdBy: string;
    },
    manager: EntityManager,
  ): Promise<ApiKeyRow> {
    const [row] = await manager.query<Raw[]>(
      `INSERT INTO api_keys (application_id, name, key_hash, prefix, scopes, allowed_cidrs, created_by)
       VALUES ($1, $2, $3, $4, $5::text[], $6::text[], $7) RETURNING *`,
      [
        values.applicationId,
        values.name,
        values.keyHash,
        values.prefix,
        [...values.scopes],
        [...values.allowedCidrs],
        values.createdBy,
      ],
    );
    return toKey(row as Raw);
  }

  async insertClient(
    values: {
      readonly applicationId: string;
      readonly name: string;
      readonly clientId: string;
      readonly secretHash: string;
      readonly scopes: readonly PublicApiScope[];
      readonly createdBy: string;
    },
    manager: EntityManager,
  ): Promise<ApiOauthClientRow> {
    const [row] = await manager.query<Raw[]>(
      `INSERT INTO api_oauth_clients (application_id, name, client_id, secret_hash, scopes, created_by)
       VALUES ($1, $2, $3, $4, $5::text[], $6) RETURNING *`,
      [
        values.applicationId,
        values.name,
        values.clientId,
        values.secretHash,
        [...values.scopes],
        values.createdBy,
      ],
    );
    return toClient(row as Raw);
  }

  async findKey(id: string, manager?: EntityManager): Promise<ApiKeyRow | null> {
    const [row] = await this.m(manager).query<Raw[]>(`SELECT * FROM api_keys WHERE id = $1`, [id]);
    return row === undefined ? null : toKey(row);
  }

  async findClient(id: string, manager?: EntityManager): Promise<ApiOauthClientRow | null> {
    const [row] = await this.m(manager).query<Raw[]>(
      `SELECT * FROM api_oauth_clients WHERE id = $1`,
      [id],
    );
    return row === undefined ? null : toClient(row);
  }

  /** Revoke once. `null` when the credential was already revoked (or does not exist). */
  async revoke(
    table: 'api_keys' | 'api_oauth_clients',
    id: string,
    actorId: string,
    at: Date,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH revoked AS (
         UPDATE ${table} SET status = 'revoked', revoked_at = $2, revoked_by = $3
          WHERE id = $1 AND status = 'active' RETURNING id)
       SELECT id FROM revoked`,
      [id, at, actorId],
    );
    return rows.length === 1;
  }

  /** A key by the hash of its secret, with its application and tier. */
  async keyByHash(hash: string): Promise<CredentialJoin<ApiKeyRow> | null> {
    const [row] = await this.m().query<Raw[]>(
      `SELECT k.*, ${APPLICATION_COLUMNS}, row_to_json(p.*) AS plan_json
         FROM api_keys k
         JOIN api_applications a ON a.id = k.application_id
         JOIN api_plans p ON p.id = a.api_plan_id
        WHERE k.key_hash = $1`,
      [hash],
    );
    return row === undefined ? null : this.joined(row, toKey(row));
  }

  /** An OAuth client by its public id, with its application and tier. */
  async clientByClientId(clientId: string): Promise<CredentialJoin<ApiOauthClientRow> | null> {
    const [row] = await this.m().query<Raw[]>(
      `SELECT c.*, ${APPLICATION_COLUMNS}, row_to_json(p.*) AS plan_json
         FROM api_oauth_clients c
         JOIN api_applications a ON a.id = c.application_id
         JOIN api_plans p ON p.id = a.api_plan_id
        WHERE c.client_id = $1`,
      [clientId],
    );
    return row === undefined ? null : this.joined(row, toClient(row));
  }

  /** An OAuth client by its row id — the token's re-check that it is still live. */
  async clientById(id: string): Promise<CredentialJoin<ApiOauthClientRow> | null> {
    const [row] = await this.m().query<Raw[]>(
      `SELECT c.*, ${APPLICATION_COLUMNS}, row_to_json(p.*) AS plan_json
         FROM api_oauth_clients c
         JOIN api_applications a ON a.id = c.application_id
         JOIN api_plans p ON p.id = a.api_plan_id
        WHERE c.id = $1`,
      [id],
    );
    return row === undefined ? null : this.joined(row, toClient(row));
  }

  private joined<T>(row: Raw, credential: T): CredentialJoin<T> {
    return {
      credential,
      application: toApplication(row, 'app_'),
      plan: toPlan(row['plan_json'] as Raw),
    };
  }

  /** `last_used_at`, written only when it is older than `before` — one write per interval, not per call. */
  async touchKey(id: string, at: Date, before: Date): Promise<void> {
    await this.m().query(
      `UPDATE api_keys SET last_used_at = $2
        WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < $3)`,
      [id, at, before],
    );
  }

  /* ------------------------------------------------------------------ usage */

  /**
   * Copy counters from Redis. `GREATEST`, because Redis only ever counts up for
   * a day: a replayed or out-of-order flush can never lower a count, and a
   * second copy of one value changes nothing (the ads flush's rule).
   */
  async upsertDaily(rows: readonly ApiUsageDailyRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.m().query(
      `INSERT INTO api_usage_daily (application_id, day, resource, calls)
       SELECT * FROM unnest($1::uuid[], $2::date[], $3::text[], $4::bigint[])
       ON CONFLICT (application_id, day, resource)
       DO UPDATE SET calls = GREATEST(api_usage_daily.calls, EXCLUDED.calls), updated_at = now()`,
      [
        rows.map((row) => row.applicationId),
        rows.map((row) => row.day),
        rows.map((row) => row.resource),
        rows.map((row) => row.calls),
      ],
    );
  }

  async dailyBetween(
    applicationId: string,
    from: string,
    until: string,
  ): Promise<ApiUsageDailyRow[]> {
    const rows = await this.m().query<Raw[]>(
      `SELECT application_id, day, resource, calls FROM api_usage_daily
        WHERE application_id = $1 AND day >= $2::date AND day < $3::date
        ORDER BY day ASC, resource ASC`,
      [applicationId, from, until],
    );
    return rows.map((row) => ({
      applicationId: text(row['application_id']),
      day: day(row['day']),
      resource: text(row['resource']) as PublicApiResource,
      calls: num(row['calls']),
    }));
  }

  /** Applications with usage in a month, or an open month row for it — the rollup's population. */
  async applicationsToRoll(month: string, from: string, until: string): Promise<string[]> {
    const rows = await this.m().query<{ id: string }[]>(
      `SELECT DISTINCT application_id AS id FROM api_usage_daily
        WHERE day >= $2::date AND day < $3::date
       UNION
       SELECT application_id AS id FROM api_usage_monthly WHERE month = $1 AND status = 'open'
       ORDER BY id`,
      [month, from, until],
    );
    return rows.map((row) => row.id);
  }

  /** Months still open before `month` — ended, and not yet frozen. */
  async openMonthsBefore(month: string): Promise<string[]> {
    const rows = await this.m().query<{ month: string }[]>(
      `SELECT DISTINCT month FROM api_usage_monthly WHERE status = 'open' AND month < $1 ORDER BY month`,
      [month],
    );
    return rows.map((row) => row.month);
  }

  async lockMonth(
    applicationId: string,
    month: string,
    manager: EntityManager,
  ): Promise<ApiUsageMonthlyRow | null> {
    const [row] = await manager.query<Raw[]>(
      `SELECT * FROM api_usage_monthly WHERE application_id = $1 AND month = $2 FOR UPDATE`,
      [applicationId, month],
    );
    return row === undefined ? null : toMonth(row);
  }

  /**
   * Write a month's figures — **replacing** them, never adding to them (the
   * rollup is recomputed from every daily row). A `closed` month is never
   * written again: `WHERE status = 'open'` on the conflict is the freeze.
   */
  async writeMonth(
    row: Omit<ApiUsageMonthlyRow, 'closedAt'>,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO api_usage_monthly
         (application_id, month, api_plan_id, included_calls, calls, overage_calls,
          overage_amount_minor, currency, fee_schedule_id, status, computed_at, closed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
               CASE WHEN $10 = 'closed' THEN $11::timestamptz ELSE NULL END)
       ON CONFLICT (application_id, month) DO UPDATE
          SET api_plan_id = EXCLUDED.api_plan_id, included_calls = EXCLUDED.included_calls,
              calls = EXCLUDED.calls, overage_calls = EXCLUDED.overage_calls,
              overage_amount_minor = EXCLUDED.overage_amount_minor, currency = EXCLUDED.currency,
              fee_schedule_id = EXCLUDED.fee_schedule_id, status = EXCLUDED.status,
              computed_at = EXCLUDED.computed_at, closed_at = EXCLUDED.closed_at
        WHERE api_usage_monthly.status = 'open'`,
      [
        row.applicationId,
        row.month,
        row.apiPlanId,
        row.includedCalls,
        row.calls,
        row.overageCalls,
        row.overageAmountMinor,
        row.currency,
        row.feeScheduleId,
        row.status,
        row.computedAt,
      ],
    );
  }

  async monthsOf(applicationId: string, limit: number): Promise<ApiUsageMonthlyRow[]> {
    const rows = await this.m().query<Raw[]>(
      `SELECT * FROM api_usage_monthly WHERE application_id = $1 ORDER BY month DESC LIMIT $2`,
      [applicationId, limit],
    );
    return rows.map(toMonth);
  }

  /* ------------------------------------------------------------ data rights */

  /** Rows that name the person as the actor — never as the subject: nothing here is about them. */
  async actorRowsOf(userId: string): Promise<{
    applications: ApiApplicationRow[];
    keys: ApiKeyRow[];
    clients: ApiOauthClientRow[];
  }> {
    const [applications, keys, clients] = await Promise.all([
      this.m().query<Raw[]>(`SELECT * FROM api_applications WHERE created_by = $1`, [userId]),
      this.m().query<Raw[]>(`SELECT * FROM api_keys WHERE created_by = $1 OR revoked_by = $1`, [
        userId,
      ]),
      this.m().query<Raw[]>(
        `SELECT * FROM api_oauth_clients WHERE created_by = $1 OR revoked_by = $1`,
        [userId],
      ),
    ]);
    return {
      applications: applications.map((row) => toApplication(row)),
      keys: keys.map(toKey),
      clients: clients.map(toClient),
    };
  }

  /**
   * Erasure detaches the person and keeps the rows: an application belongs to
   * the business (or the network), and its credentials go on working for the colleagues who
   * still run it (ADR-026's "released, not deleted").
   */
  async detachActor(userId: string): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const counts = await Promise.all([
        manager.query<{ n: string }[]>(
          `WITH x AS (UPDATE api_applications SET created_by = NULL WHERE created_by = $1 RETURNING 1)
           SELECT count(*) AS n FROM x`,
          [userId],
        ),
        manager.query<{ n: string }[]>(
          `WITH x AS (UPDATE api_plans SET updated_by = NULL WHERE updated_by = $1 RETURNING 1)
           SELECT count(*) AS n FROM x`,
          [userId],
        ),
        ...(['api_keys', 'api_oauth_clients'] as const).flatMap((table) => [
          manager.query<{ n: string }[]>(
            `WITH x AS (UPDATE ${table} SET created_by = NULL WHERE created_by = $1 RETURNING 1)
             SELECT count(*) AS n FROM x`,
            [userId],
          ),
          manager.query<{ n: string }[]>(
            `WITH x AS (UPDATE ${table} SET revoked_by = NULL WHERE revoked_by = $1 RETURNING 1)
             SELECT count(*) AS n FROM x`,
            [userId],
          ),
        ]),
      ]);
      return counts.reduce((total, [row]) => total + Number(row?.n ?? 0), 0);
    });
  }
}
