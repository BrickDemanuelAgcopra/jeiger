/**
 * Every read and write of `sdk_licences`, `sdk_keys`, `sdk_usage_daily` and
 * `sdk_usage_monthly` (TASK-107c · `MON-4`; ADR-172). Nothing outside `sdk/`
 * calls it, and nothing here reads another module's table — the licensee
 * partner arrives through `SDK_LICENSEES`.
 *
 * Parameterised SQL, the public API store's reasoning: small rows, natural keys
 * on the usage tables, and the writes that matter are single statements whose
 * guards are the rules. Every `UPDATE … RETURNING` goes through a CTE, because
 * `manager.query` answers `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  SdkBillingStatus,
  SdkEngine,
  SdkKeyStatus,
  SdkLicenceState,
  SdkUsageMonthStatus,
} from '@jeiger/contracts';

import type {
  SdkCaller,
  SdkKeyRow,
  SdkLicenceRow,
  SdkUsageDailyRow,
  SdkUsageMonthlyRow,
} from './sdk.types.js';

type Raw = Record<string, unknown>;

const LICENCE_COLUMNS = `id, partner_id, name, engines, rate_limit_per_minute,
  to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on,
  state, state_reason, billing_status, payer_user_id, activated_at, ended_at, created_by,
  updated_by, created_at, updated_at`;
const KEY_COLUMNS = `id, licence_id, name, prefix, allowed_cidrs, status, last_used_at, created_by,
  revoked_by, created_at, revoked_at`;

function date(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function dateOrNull(value: unknown): Date | null {
  return value === null || value === undefined ? null : date(value);
}

function textOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function texts(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

/** A `date` column, as `YYYY-MM-DD`, whatever the driver handed back. */
function calendarDay(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function toLicence(raw: Raw, prefix = ''): SdkLicenceRow {
  const at = (column: string): unknown => raw[`${prefix}${column}`];
  return {
    id: String(at('id')),
    partnerId: String(at('partner_id')),
    name: String(at('name')),
    engines: texts(at('engines')) as SdkEngine[],
    rateLimitPerMinute: Number(at('rate_limit_per_minute')),
    startsOn: String(at('starts_on')),
    endsOn: textOrNull(at('ends_on')),
    state: String(at('state')) as SdkLicenceState,
    stateReason: textOrNull(at('state_reason')),
    billingStatus: String(at('billing_status')) as SdkBillingStatus,
    payerUserId: textOrNull(at('payer_user_id')),
    activatedAt: dateOrNull(at('activated_at')),
    endedAt: dateOrNull(at('ended_at')),
    createdBy: textOrNull(at('created_by')),
    updatedBy: textOrNull(at('updated_by')),
    createdAt: date(at('created_at')),
    updatedAt: date(at('updated_at')),
  };
}

function toKey(raw: Raw): SdkKeyRow {
  return {
    id: String(raw['id']),
    licenceId: String(raw['licence_id']),
    name: String(raw['name']),
    prefix: String(raw['prefix']),
    allowedCidrs: texts(raw['allowed_cidrs']),
    status: String(raw['status']) as SdkKeyStatus,
    lastUsedAt: dateOrNull(raw['last_used_at']),
    createdBy: textOrNull(raw['created_by']),
    revokedBy: textOrNull(raw['revoked_by']),
    createdAt: date(raw['created_at']),
    revokedAt: dateOrNull(raw['revoked_at']),
  };
}

function toMonth(raw: Raw): SdkUsageMonthlyRow {
  return {
    licenceId: String(raw['licence_id']),
    month: String(raw['month']),
    engine: String(raw['engine']) as SdkEngine,
    calls: Number(raw['calls']),
    status: String(raw['status']) as SdkUsageMonthStatus,
    computedAt: date(raw['computed_at']),
    closedAt: dateOrNull(raw['closed_at']),
  };
}

export interface SdkLicenceTerms {
  readonly name: string;
  readonly engines: readonly SdkEngine[];
  readonly rateLimitPerMinute: number;
  readonly startsOn: string;
  readonly endsOn: string | null;
}

@Injectable()
export class SdkStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* ---------------------------------------------------------------- licences */

  async licence(id: string, manager?: EntityManager, lock = false): Promise<SdkLicenceRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${LICENCE_COLUMNS} FROM sdk_licences WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toLicence(rows[0]);
  }

  /** Newest first, keyset-paged on `(created_at, id)`. */
  async licences(filter: {
    readonly state: SdkLicenceState | null;
    readonly partnerId: string | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<SdkLicenceRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${LICENCE_COLUMNS} FROM sdk_licences
        WHERE ($1::text IS NULL OR state = $1)
          AND ($2::uuid IS NULL OR partner_id = $2)
          AND ($3::uuid IS NULL
               OR (created_at, id) < (SELECT created_at, id FROM sdk_licences WHERE id = $3))
        ORDER BY created_at DESC, id DESC
        LIMIT $4`,
      [filter.state, filter.partnerId, filter.after, filter.limit],
    );
    return rows.map((row) => toLicence(row));
  }

  async insertLicence(
    manager: EntityManager,
    input: SdkLicenceTerms & { readonly partnerId: string },
    actorId: string,
  ): Promise<SdkLicenceRow> {
    const rows: Raw[] = await manager.query(
      `WITH inserted AS (
         INSERT INTO sdk_licences
           (partner_id, name, engines, rate_limit_per_minute, starts_on, ends_on, created_by,
            updated_by)
         VALUES ($1, $2, $3::text[], $4, $5::date, $6::date, $7, $7)
         RETURNING *)
       SELECT ${LICENCE_COLUMNS} FROM inserted`,
      [
        input.partnerId,
        input.name,
        input.engines,
        input.rateLimitPerMinute,
        input.startsOn,
        input.endsOn,
        actorId,
      ],
    );
    return toLicence(rows[0] as Raw);
  }

  async updateTerms(
    manager: EntityManager,
    id: string,
    terms: SdkLicenceTerms,
    actorId: string,
  ): Promise<SdkLicenceRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE sdk_licences
            SET name = $2, engines = $3::text[], rate_limit_per_minute = $4, starts_on = $5::date,
                ends_on = $6::date, updated_by = $7, updated_at = now()
          WHERE id = $1
         RETURNING *)
       SELECT ${LICENCE_COLUMNS} FROM updated`,
      [
        id,
        terms.name,
        terms.engines,
        terms.rateLimitPerMinute,
        terms.startsOn,
        terms.endsOn,
        actorId,
      ],
    );
    return toLicence(rows[0] as Raw);
  }

  async setState(
    manager: EntityManager,
    id: string,
    state: SdkLicenceState,
    reason: string | null,
    actorId: string,
  ): Promise<SdkLicenceRow> {
    const rows: Raw[] = await manager.query(
      `WITH updated AS (
         UPDATE sdk_licences
            SET state = $2, state_reason = $3, updated_by = $4, updated_at = now(),
                -- TASK-107d: the first activation starts what is billed, and the
                -- end stops it (ADR-173 §2); a reinstatement moves neither.
                activated_at = CASE WHEN $2 = 'active' THEN COALESCE(activated_at, now())
                                    ELSE activated_at END,
                ended_at = CASE WHEN $2 = 'ended' THEN now() ELSE ended_at END
          WHERE id = $1
         RETURNING *)
       SELECT ${LICENCE_COLUMNS} FROM updated`,
      [id, state, reason, actorId],
    );
    return toLicence(rows[0] as Raw);
  }

  /* -------------------------------------------------------------------- keys */

  async keysOf(licenceId: string): Promise<SdkKeyRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${KEY_COLUMNS} FROM sdk_keys WHERE licence_id = $1 ORDER BY created_at ASC, id ASC`,
      [licenceId],
    );
    return rows.map(toKey);
  }

  async key(id: string, manager?: EntityManager): Promise<SdkKeyRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${KEY_COLUMNS} FROM sdk_keys WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toKey(rows[0]);
  }

  async countLiveKeys(licenceId: string, manager: EntityManager): Promise<number> {
    const rows: { n: string }[] = await manager.query(
      `SELECT count(*) AS n FROM sdk_keys WHERE licence_id = $1 AND status = 'active'`,
      [licenceId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async insertKey(
    manager: EntityManager,
    input: {
      readonly licenceId: string;
      readonly name: string;
      readonly keyHash: string;
      readonly prefix: string;
      readonly allowedCidrs: readonly string[];
      readonly createdBy: string;
    },
  ): Promise<SdkKeyRow> {
    const rows: Raw[] = await manager.query(
      `WITH inserted AS (
         INSERT INTO sdk_keys (licence_id, name, key_hash, prefix, allowed_cidrs, created_by)
         VALUES ($1, $2, $3, $4, $5::text[], $6)
         RETURNING *)
       SELECT ${KEY_COLUMNS} FROM inserted`,
      [
        input.licenceId,
        input.name,
        input.keyHash,
        input.prefix,
        input.allowedCidrs,
        input.createdBy,
      ],
    );
    return toKey(rows[0] as Raw);
  }

  /** Revoke once. `false` when the key was already revoked. */
  async revokeKey(manager: EntityManager, id: string, actorId: string, at: Date): Promise<boolean> {
    const rows: Raw[] = await manager.query(
      `WITH revoked AS (
         UPDATE sdk_keys SET status = 'revoked', revoked_at = $2, revoked_by = $3
          WHERE id = $1 AND status = 'active'
         RETURNING id)
       SELECT id FROM revoked`,
      [id, at, actorId],
    );
    return rows.length === 1;
  }

  /** The gateway's one read: a key by the hash of its secret, with its licence. */
  async callerByHash(hash: string): Promise<SdkCaller | null> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT k.id, k.licence_id, k.name, k.prefix, k.allowed_cidrs, k.status, k.last_used_at,
              k.created_by, k.revoked_by, k.created_at, k.revoked_at,
              l.id AS l_id, l.partner_id AS l_partner_id, l.name AS l_name, l.engines AS l_engines,
              l.rate_limit_per_minute AS l_rate_limit_per_minute,
              to_char(l.starts_on, 'YYYY-MM-DD') AS l_starts_on,
              to_char(l.ends_on, 'YYYY-MM-DD') AS l_ends_on, l.state AS l_state,
              l.state_reason AS l_state_reason, l.billing_status AS l_billing_status,
              l.payer_user_id AS l_payer_user_id, l.activated_at AS l_activated_at,
              l.ended_at AS l_ended_at, l.created_by AS l_created_by,
              l.updated_by AS l_updated_by, l.created_at AS l_created_at,
              l.updated_at AS l_updated_at
         FROM sdk_keys k JOIN sdk_licences l ON l.id = k.licence_id
        WHERE k.key_hash = $1`,
      [hash],
    );
    const row = rows[0];
    return row === undefined ? null : { key: toKey(row), licence: toLicence(row, 'l_') };
  }

  /** `last_used_at`, written only when older than `before` — one write per interval, not per call. */
  async touchKey(id: string, at: Date, before: Date): Promise<void> {
    await this.dataSource.query(
      `UPDATE sdk_keys SET last_used_at = $2
        WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < $3)`,
      [id, at, before],
    );
  }

  /* ------------------------------------------------------------------- usage */

  /**
   * Copy counters from Redis. `GREATEST`, because Redis only ever counts up for
   * a day: a replayed or out-of-order flush can never lower a count, and a
   * second copy of one value changes nothing.
   */
  async upsertDaily(rows: readonly SdkUsageDailyRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.dataSource.query(
      `INSERT INTO sdk_usage_daily (licence_id, day, engine, calls)
       SELECT * FROM unnest($1::uuid[], $2::date[], $3::text[], $4::bigint[])
       ON CONFLICT (licence_id, day, engine)
       DO UPDATE SET calls = GREATEST(sdk_usage_daily.calls, EXCLUDED.calls), updated_at = now()`,
      [
        rows.map((row) => row.licenceId),
        rows.map((row) => row.day),
        rows.map((row) => row.engine),
        rows.map((row) => row.calls),
      ],
    );
  }

  async dailyBetween(licenceId: string, from: string, until: string): Promise<SdkUsageDailyRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT licence_id, day, engine, calls FROM sdk_usage_daily
        WHERE licence_id = $1 AND day >= $2::date AND day < $3::date
        ORDER BY day ASC, engine ASC`,
      [licenceId, from, until],
    );
    return rows.map((row) => ({
      licenceId: String(row['licence_id']),
      day: calendarDay(row['day']),
      engine: String(row['engine']) as SdkEngine,
      calls: Number(row['calls']),
    }));
  }

  /** Licences with usage in a month, or an open month row for it — the rollup's population. */
  async licencesToRoll(month: string, from: string, until: string): Promise<string[]> {
    const rows: { id: string }[] = await this.dataSource.query(
      `SELECT DISTINCT licence_id AS id FROM sdk_usage_daily
        WHERE day >= $2::date AND day < $3::date
       UNION
       SELECT licence_id AS id FROM sdk_usage_monthly WHERE month = $1 AND status = 'open'
       ORDER BY id`,
      [month, from, until],
    );
    return rows.map((row) => row.id);
  }

  /** Months still open before `month` — ended, and not yet frozen. */
  async openMonthsBefore(month: string): Promise<string[]> {
    const rows: { month: string }[] = await this.dataSource.query(
      `SELECT DISTINCT month FROM sdk_usage_monthly WHERE status = 'open' AND month < $1
        ORDER BY month`,
      [month],
    );
    return rows.map((row) => row.month);
  }

  /** Every row of the licence's month, locked: the rollup writes them under this lock. */
  async lockMonth(
    manager: EntityManager,
    licenceId: string,
    month: string,
  ): Promise<SdkUsageMonthlyRow[]> {
    // An advisory lock per licence-month: a month with no row yet has nothing else to hold,
    // and the licence row stays free for the console.
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `sdk-usage:${licenceId}:${month}`,
    ]);
    const rows: Raw[] = await manager.query(
      `SELECT * FROM sdk_usage_monthly WHERE licence_id = $1 AND month = $2 FOR UPDATE`,
      [licenceId, month],
    );
    return rows.map(toMonth);
  }

  /**
   * Write one engine's month — **replacing** the figure, never adding to it
   * (the rollup is recomputed from every daily row). A `closed` row is never
   * written again: `WHERE status = 'open'` on the conflict is the freeze.
   */
  async writeMonth(
    manager: EntityManager,
    row: {
      readonly licenceId: string;
      readonly month: string;
      readonly engine: SdkEngine;
      readonly calls: number;
      readonly status: SdkUsageMonthStatus;
      readonly computedAt: Date;
    },
  ): Promise<void> {
    await manager.query(
      `INSERT INTO sdk_usage_monthly (licence_id, month, engine, calls, status, computed_at, closed_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $5 = 'closed' THEN $6::timestamptz ELSE NULL END)
       ON CONFLICT (licence_id, month, engine) DO UPDATE
          SET calls = EXCLUDED.calls, status = EXCLUDED.status,
              computed_at = EXCLUDED.computed_at, closed_at = EXCLUDED.closed_at
        WHERE sdk_usage_monthly.status = 'open'`,
      [row.licenceId, row.month, row.engine, row.calls, row.status, row.computedAt],
    );
  }

  async monthOf(licenceId: string, month: string): Promise<SdkUsageMonthlyRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT * FROM sdk_usage_monthly WHERE licence_id = $1 AND month = $2 ORDER BY engine ASC`,
      [licenceId, month],
    );
    return rows.map(toMonth);
  }

  /* ------------------------------------------------------------ data rights */

  /** Rows naming the person as the actor — never as the subject: nothing here is about them. */
  async actorRowsOf(userId: string): Promise<{ licences: SdkLicenceRow[]; keys: SdkKeyRow[] }> {
    const [licences, keys] = await Promise.all([
      this.dataSource.query<Raw[]>(
        `SELECT ${LICENCE_COLUMNS} FROM sdk_licences WHERE created_by = $1 OR updated_by = $1`,
        [userId],
      ),
      this.dataSource.query<Raw[]>(
        `SELECT ${KEY_COLUMNS} FROM sdk_keys WHERE created_by = $1 OR revoked_by = $1`,
        [userId],
      ),
    ]);
    return { licences: licences.map((row) => toLicence(row)), keys: keys.map(toKey) };
  }

  /**
   * Erasure detaches the person and keeps the rows: a licence is JEIGER's
   * contract with a partner, and its keys go on working for the licensee's
   * colleagues (ADR-026's "released, not deleted").
   */
  async detachActor(userId: string): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      let total = 0;
      for (const [table, column] of [
        ['sdk_licences', 'created_by'],
        ['sdk_licences', 'updated_by'],
        ['sdk_keys', 'created_by'],
        ['sdk_keys', 'revoked_by'],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- four statements, one transaction.
        const rows: { n: string }[] = await manager.query(
          `WITH x AS (UPDATE ${table} SET ${column} = NULL WHERE ${column} = $1 RETURNING 1)
           SELECT count(*) AS n FROM x`,
          [userId],
        );
        total += Number(rows[0]?.n ?? 0);
      }
      return total;
    });
  }
}
