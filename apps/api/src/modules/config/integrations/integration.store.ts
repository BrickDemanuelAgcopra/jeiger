/**
 * `integration_providers` and `integration_errors` (P91c · `INT-1`; ADR-120).
 * Plain SQL, for `public-api.store.ts`'s reason: the primary key is a
 * catalogue key, and nothing here needs an entity. Nothing outside
 * `modules/config/integrations` reads these tables.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import type { IntegrationProviderKey, IntegrationProviderSettings } from '@jeiger/contracts';

export interface IntegrationProviderRow {
  readonly providerKey: IntegrationProviderKey;
  readonly enabled: boolean;
  readonly priority: number | null;
  readonly rateLimitPerMinute: number | null;
  readonly settings: IntegrationProviderSettings;
  readonly credentialEncrypted: Buffer | null;
  readonly updatedBy: string | null;
  readonly updatedAt: Date;
}

export interface IntegrationErrorRow {
  readonly id: string;
  readonly providerKey: IntegrationProviderKey;
  readonly operation: string;
  readonly code: string;
  readonly occurredAt: Date;
}

/** The editable columns, as one upsert writes them. */
export interface IntegrationProviderPatch {
  readonly enabled: boolean;
  readonly priority: number | null;
  readonly rateLimitPerMinute: number | null;
  readonly settings: IntegrationProviderSettings;
}

type Raw = Record<string, unknown>;

const numOrNull = (value: unknown): number | null => (value === null ? null : Number(value));
const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));

function toRow(row: Raw): IntegrationProviderRow {
  return {
    providerKey: String(row['provider_key']) as IntegrationProviderKey,
    enabled: row['enabled'] === true,
    priority: numOrNull(row['priority']),
    rateLimitPerMinute: numOrNull(row['rate_limit_per_minute']),
    settings: (row['settings'] ?? {}) as IntegrationProviderSettings,
    credentialEncrypted:
      row['credential_encrypted'] instanceof Buffer ? row['credential_encrypted'] : null,
    updatedBy: row['updated_by'] === null ? null : String(row['updated_by']),
    updatedAt: date(row['updated_at']),
  };
}

@Injectable()
export class IntegrationStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Every stored row. A catalogued provider with no row is enabled with no priority. */
  async rows(manager?: EntityManager): Promise<IntegrationProviderRow[]> {
    const rows = (await (manager ?? this.dataSource.manager).query(
      `SELECT * FROM integration_providers ORDER BY provider_key`,
    )) as Raw[];
    return rows.map(toRow);
  }

  async rowFor(
    key: IntegrationProviderKey,
    manager: EntityManager,
    lock = false,
  ): Promise<IntegrationProviderRow | null> {
    const rows = (await manager.query(
      `SELECT * FROM integration_providers WHERE provider_key = $1${lock ? ' FOR UPDATE' : ''}`,
      [key],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toRow(row);
  }

  /** Create the row (the first edit) or change it. */
  async upsert(
    key: IntegrationProviderKey,
    patch: IntegrationProviderPatch,
    actorId: string | null,
    manager: EntityManager,
  ): Promise<IntegrationProviderRow> {
    const rows = (await manager.query(
      `INSERT INTO integration_providers
         (provider_key, enabled, priority, rate_limit_per_minute, settings, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, now())
       ON CONFLICT (provider_key) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         priority = EXCLUDED.priority,
         rate_limit_per_minute = EXCLUDED.rate_limit_per_minute,
         settings = EXCLUDED.settings,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING *`,
      [
        key,
        patch.enabled,
        patch.priority,
        patch.rateLimitPerMinute,
        JSON.stringify(patch.settings),
        actorId,
      ],
    )) as Raw[];
    return toRow(rows[0] as Raw);
  }

  /** Store (or, with `null`, clear) the sealed credential, creating the row if needed. */
  async setCredential(
    key: IntegrationProviderKey,
    sealed: Buffer | null,
    actorId: string | null,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO integration_providers (provider_key, credential_encrypted, updated_by, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (provider_key) DO UPDATE SET
         credential_encrypted = EXCLUDED.credential_encrypted,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [key, sealed, actorId],
    );
  }

  /**
   * One failure, then prune up to a hundred rows past the retention. Pruning
   * on write keeps the log bounded without a job: a quiet provider writes
   * nothing and its log does not grow either.
   */
  async insertError(
    key: IntegrationProviderKey,
    operation: string,
    code: string,
    now: Date,
    retentionDays: number,
  ): Promise<void> {
    await this.dataSource.manager.query(
      `INSERT INTO integration_errors (provider_key, operation, code, occurred_at)
       VALUES ($1, $2, $3, $4)`,
      [key, operation, code, now],
    );
    await this.dataSource.manager.query(
      `DELETE FROM integration_errors WHERE id IN (
         SELECT id FROM integration_errors
          WHERE occurred_at < $1::timestamptz - make_interval(days => $2)
          ORDER BY occurred_at LIMIT 100)`,
      [now, retentionDays],
    );
  }

  /** Newest first, keyset on `(occurred_at, id)`. */
  async errors(filter: {
    readonly providerKeys?: readonly string[] | undefined;
    readonly before?: { readonly at: Date; readonly id: string } | undefined;
    readonly limit: number;
  }): Promise<IntegrationErrorRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.providerKeys !== undefined) {
      params.push(filter.providerKeys);
      where.push(`provider_key = ANY($${String(params.length)}::text[])`);
    }
    if (filter.before !== undefined) {
      params.push(filter.before.at, filter.before.id);
      where.push(
        `(occurred_at, id) < ($${String(params.length - 1)}::timestamptz, $${String(params.length)}::bigint)`,
      );
    }
    params.push(filter.limit);
    const rows = (await this.dataSource.manager.query(
      `SELECT id, provider_key, operation, code, occurred_at FROM integration_errors
        ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
        ORDER BY occurred_at DESC, id DESC
        LIMIT $${String(params.length)}`,
      params,
    )) as Raw[];
    return rows.map((row) => ({
      id: String(row['id']),
      providerKey: String(row['provider_key']) as IntegrationProviderKey,
      operation: String(row['operation']),
      code: String(row['code']),
      occurredAt: date(row['occurred_at']),
    }));
  }

  /** `AUTH-6`: forget who last edited a row. The row is the platform's. */
  async detachEditor(userId: string): Promise<number> {
    const rows = (await this.dataSource.manager.query(
      `WITH changed AS (
         UPDATE integration_providers SET updated_by = NULL WHERE updated_by = $1 RETURNING 1
       ) SELECT count(*)::int AS n FROM changed`,
      [userId],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0);
  }

  async editedBy(userId: string): Promise<IntegrationProviderKey[]> {
    const rows = (await this.dataSource.manager.query(
      `SELECT provider_key FROM integration_providers WHERE updated_by = $1 ORDER BY provider_key`,
      [userId],
    )) as Raw[];
    return rows.map((row) => String(row['provider_key']) as IntegrationProviderKey);
  }
}
