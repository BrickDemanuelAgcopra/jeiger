/**
 * `webhook_endpoints`, `webhook_deliveries` and `webhook_delivery_attempts`
 * (P91c · `INT-1`; ADR-120). Plain SQL; nothing outside
 * `modules/notification/webhooks` reads these tables.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import type {
  WebhookDeliveryStatus,
  WebhookEndpointStatus,
  WebhookOwnerType,
  WebhookPayload,
  WebhookTopic,
} from '@jeiger/contracts';

export interface WebhookEndpointRow {
  readonly id: string;
  readonly ownerType: WebhookOwnerType;
  readonly businessId: string | null;
  /** P101b: an organization's feed. */
  readonly organizationId: string | null;
  readonly url: string;
  readonly description: string | null;
  readonly topics: WebhookTopic[];
  readonly status: WebhookEndpointStatus;
  readonly secretEncrypted: Buffer;
  readonly secretHint: string;
  readonly createdBy: string | null;
  readonly updatedBy: string | null;
  readonly lastDeliveredAt: Date | null;
  readonly lastFailedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface WebhookDeliveryRow {
  readonly id: string;
  readonly endpointId: string;
  readonly eventId: string;
  readonly topic: WebhookTopic;
  readonly payload: WebhookPayload;
  readonly status: WebhookDeliveryStatus;
  readonly attempts: number;
  readonly cycleAttempts: number;
  readonly nextAttemptAt: Date | null;
  readonly lastStatusCode: number | null;
  readonly lastErrorCode: string | null;
  readonly deliveredAt: Date | null;
  readonly finishedAt: Date | null;
  readonly createdAt: Date;
}

export interface WebhookAttemptRow {
  readonly deliveryId: string;
  readonly attempt: number;
  readonly attemptedAt: Date;
  readonly statusCode: number | null;
  readonly errorCode: string | null;
  readonly durationMs: number;
}

export interface NewWebhookEndpoint {
  readonly ownerType: WebhookOwnerType;
  readonly businessId: string | null;
  readonly organizationId: string | null;
  readonly url: string;
  readonly description: string | null;
  readonly topics: readonly WebhookTopic[];
  readonly secretEncrypted: Buffer;
  readonly secretHint: string;
  readonly actorId: string | null;
}

export interface WebhookEndpointPatch {
  readonly url?: string | undefined;
  readonly description?: string | null | undefined;
  readonly topics?: readonly WebhookTopic[] | undefined;
  readonly status?: WebhookEndpointStatus | undefined;
}

/** The outcome of one attempt, as the delivery row records it. */
export interface WebhookAttemptOutcome {
  readonly attemptedAt: Date;
  readonly statusCode: number | null;
  readonly errorCode: string | null;
  readonly durationMs: number;
  /** `delivered`, `failed`, or `pending` with the next instant. */
  readonly next:
    | { readonly status: 'delivered' }
    | { readonly status: 'failed' }
    | { readonly status: 'pending'; readonly at: Date };
}

type Raw = Record<string, unknown>;

/**
 * Whose endpoints a query is about. Each owner is matched on **its own
 * column** (P100h's rule), so a business and an organization whose uuids
 * happened to be equal still own nothing of each other.
 */
export type WebhookOwnerKey =
  | { readonly ownerType: 'platform' }
  | { readonly ownerType: 'business'; readonly businessId: string }
  | { readonly ownerType: 'organization'; readonly organizationId: string };

function ownerWhere(owner: WebhookOwnerKey): { sql: string; params: unknown[] } {
  switch (owner.ownerType) {
    case 'platform':
      return { sql: `owner_type = 'platform'`, params: [] };
    case 'business':
      return { sql: `owner_type = 'business' AND business_id = $1`, params: [owner.businessId] };
    case 'organization':
      return {
        sql: `owner_type = 'organization' AND organization_id = $1`,
        params: [owner.organizationId],
      };
  }
}

/** The advisory-lock key: the type always named for anything but a business (P91c's key). */
export function webhookOwnerLockKey(owner: WebhookOwnerKey): string {
  switch (owner.ownerType) {
    case 'platform':
      return 'platform';
    case 'business':
      return owner.businessId;
    case 'organization':
      return `organization:${owner.organizationId}`;
  }
}

const textOrNull = (value: unknown): string | null => (value === null ? null : String(value));
const numOrNull = (value: unknown): number | null => (value === null ? null : Number(value));
const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null => (value === null ? null : date(value));

function toEndpoint(row: Raw): WebhookEndpointRow {
  return {
    id: String(row['id']),
    ownerType: String(row['owner_type']) as WebhookOwnerType,
    businessId: textOrNull(row['business_id']),
    organizationId: textOrNull(row['organization_id'] ?? null),
    url: String(row['url']),
    description: textOrNull(row['description']),
    topics: (Array.isArray(row['topics']) ? row['topics'].map(String) : []) as WebhookTopic[],
    status: String(row['status']) as WebhookEndpointStatus,
    secretEncrypted: row['secret_encrypted'] as Buffer,
    secretHint: String(row['secret_hint']),
    createdBy: textOrNull(row['created_by']),
    updatedBy: textOrNull(row['updated_by']),
    lastDeliveredAt: dateOrNull(row['last_delivered_at']),
    lastFailedAt: dateOrNull(row['last_failed_at']),
    createdAt: date(row['created_at']),
    updatedAt: date(row['updated_at']),
  };
}

function toDelivery(row: Raw): WebhookDeliveryRow {
  return {
    id: String(row['id']),
    endpointId: String(row['endpoint_id']),
    eventId: String(row['event_id']),
    topic: String(row['topic']) as WebhookTopic,
    payload: row['payload'] as WebhookPayload,
    status: String(row['status']) as WebhookDeliveryStatus,
    attempts: Number(row['attempts']),
    cycleAttempts: Number(row['cycle_attempts']),
    nextAttemptAt: dateOrNull(row['next_attempt_at']),
    lastStatusCode: numOrNull(row['last_status_code']),
    lastErrorCode: textOrNull(row['last_error_code']),
    deliveredAt: dateOrNull(row['delivered_at']),
    finishedAt: dateOrNull(row['finished_at']),
    createdAt: date(row['created_at']),
  };
}

@Injectable()
export class WebhookStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ------------------------------------------------------------ endpoints */

  async endpointsOf(owner: WebhookOwnerKey): Promise<WebhookEndpointRow[]> {
    const where = ownerWhere(owner);
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM webhook_endpoints WHERE ${where.sql} ORDER BY created_at, id`,
      where.params,
    )) as Raw[];
    return rows.map(toEndpoint);
  }

  /** Every endpoint, for the console; optionally one owner type or business. */
  async allEndpoints(filter: {
    readonly ownerType?: WebhookOwnerType | undefined;
    readonly businessId?: string | undefined;
    readonly organizationId?: string | undefined;
  }): Promise<WebhookEndpointRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.ownerType !== undefined) {
      params.push(filter.ownerType);
      where.push(`owner_type = $${String(params.length)}`);
    }
    if (filter.businessId !== undefined) {
      params.push(filter.businessId);
      where.push(`business_id = $${String(params.length)}`);
    }
    if (filter.organizationId !== undefined) {
      params.push(filter.organizationId);
      where.push(`organization_id = $${String(params.length)}`);
    }
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM webhook_endpoints ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
        ORDER BY created_at, id LIMIT 500`,
      params,
    )) as Raw[];
    return rows.map(toEndpoint);
  }

  async endpoint(
    id: string,
    manager?: EntityManager,
    lock = false,
  ): Promise<WebhookEndpointRow | null> {
    const rows = (await (manager ?? this.dataSource.manager).query(
      `SELECT * FROM webhook_endpoints WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toEndpoint(row);
  }

  /** How many endpoints an owner has — counted under its advisory lock. */
  async countOf(owner: WebhookOwnerKey, manager: EntityManager): Promise<number> {
    const where = ownerWhere(owner);
    const rows = (await manager.query(
      `SELECT count(*)::int AS n FROM webhook_endpoints WHERE ${where.sql}`,
      where.params,
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0);
  }

  async lockOwner(owner: WebhookOwnerKey, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `webhooks:${webhookOwnerLockKey(owner)}`,
    ]);
  }

  async insertEndpoint(
    input: NewWebhookEndpoint,
    manager: EntityManager,
  ): Promise<WebhookEndpointRow> {
    const rows = (await manager.query(
      `INSERT INTO webhook_endpoints
         (owner_type, business_id, organization_id, url, description, topics, secret_encrypted,
          secret_hint, created_by, updated_by)
       VALUES ($1, $2, $9, $3, $4, $5::text[], $6, $7, $8, $8)
       RETURNING *`,
      [
        input.ownerType,
        input.businessId,
        input.url,
        input.description,
        input.topics,
        input.secretEncrypted,
        input.secretHint,
        input.actorId,
        input.organizationId,
      ],
    )) as Raw[];
    return toEndpoint(rows[0] as Raw);
  }

  async updateEndpoint(
    id: string,
    patch: WebhookEndpointPatch,
    actorId: string | null,
    manager: EntityManager,
  ): Promise<WebhookEndpointRow> {
    // A CTE, because TypeORM answers a bare `UPDATE … RETURNING` as `[rows, rowCount]` (P101h).
    const rows = (await manager.query(
      `WITH updated AS (
         UPDATE webhook_endpoints SET
           url = COALESCE($2, url),
           description = CASE WHEN $3::boolean THEN $4 ELSE description END,
           topics = COALESCE($5::text[], topics),
           status = COALESCE($6, status),
           updated_by = $7,
           updated_at = now()
         WHERE id = $1
         RETURNING *
       ) SELECT * FROM updated`,
      [
        id,
        patch.url ?? null,
        patch.description !== undefined,
        patch.description ?? null,
        patch.topics ?? null,
        patch.status ?? null,
        actorId,
      ],
    )) as Raw[];
    return toEndpoint(rows[0] as Raw);
  }

  async rotateSecret(
    id: string,
    sealed: Buffer,
    hint: string,
    actorId: string | null,
    manager: EntityManager,
  ): Promise<WebhookEndpointRow> {
    const rows = (await manager.query(
      `WITH rotated AS (
         UPDATE webhook_endpoints SET secret_encrypted = $2, secret_hint = $3, updated_by = $4,
           updated_at = now() WHERE id = $1 RETURNING *
       ) SELECT * FROM rotated`,
      [id, sealed, hint, actorId],
    )) as Raw[];
    return toEndpoint(rows[0] as Raw);
  }

  async deleteEndpoint(id: string, manager: EntityManager): Promise<void> {
    await manager.query(`DELETE FROM webhook_endpoints WHERE id = $1`, [id]);
  }

  /**
   * The active endpoints a topic about a business reaches: the business's
   * own, the platform's, and — P101b — the feeds of the organization the
   * listing is an active location of now (`organizationId`, resolved by the
   * caller; `null` for none).
   */
  async subscribers(
    topic: WebhookTopic,
    businessId: string,
    organizationId: string | null,
  ): Promise<WebhookEndpointRow[]> {
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM webhook_endpoints
        WHERE status = 'active' AND topics @> ARRAY[$1]::text[]
          AND (owner_type = 'platform'
            OR (owner_type = 'business' AND business_id = $2)
            OR (owner_type = 'organization' AND organization_id = $3::uuid))
        ORDER BY id`,
      [topic, businessId, organizationId],
    )) as Raw[];
    return rows.map(toEndpoint);
  }

  async markEndpointOutcome(id: string, delivered: boolean, at: Date): Promise<void> {
    await this.dataSource.manager.query(
      delivered
        ? `UPDATE webhook_endpoints SET last_delivered_at = $2 WHERE id = $1`
        : `UPDATE webhook_endpoints SET last_failed_at = $2 WHERE id = $1`,
      [id, at],
    );
  }

  /* ----------------------------------------------------------- deliveries */

  /**
   * One delivery per (endpoint, event): `ON CONFLICT DO NOTHING`, so a
   * redelivered domain event creates nothing. Answers the row only when it
   * was inserted.
   */
  async insertDelivery(input: {
    readonly id: string;
    readonly endpointId: string;
    readonly eventId: string;
    readonly topic: WebhookTopic;
    readonly payload: WebhookPayload;
    readonly nextAttemptAt: Date;
  }): Promise<WebhookDeliveryRow | null> {
    const rows = (await this.dataSource.manager.query(
      `INSERT INTO webhook_deliveries (id, endpoint_id, event_id, topic, payload, next_attempt_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT (endpoint_id, event_id) DO NOTHING
       RETURNING *`,
      [
        input.id,
        input.endpointId,
        input.eventId,
        input.topic,
        JSON.stringify(input.payload),
        input.nextAttemptAt,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toDelivery(row);
  }

  async delivery(
    id: string,
    manager?: EntityManager,
    lock = false,
  ): Promise<WebhookDeliveryRow | null> {
    const rows = (await (manager ?? this.dataSource.manager).query(
      `SELECT * FROM webhook_deliveries WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toDelivery(row);
  }

  /**
   * Claim the next attempt: bump both counters and push `next_attempt_at` out
   * by a lease, so the sweep does not start a second attempt while this one
   * is on the wire. Only when the row still says what the job was scheduled
   * for — one conditional update, so two workers reduce to one.
   */
  async claim(
    id: string,
    dueAt: Date,
    leaseUntil: Date,
    manager: EntityManager,
  ): Promise<WebhookDeliveryRow | null> {
    const rows = (await manager.query(
      `WITH claimed AS (
         UPDATE webhook_deliveries
            SET attempts = attempts + 1, cycle_attempts = cycle_attempts + 1,
                next_attempt_at = $3
          WHERE id = $1 AND status = 'pending' AND next_attempt_at = $2
          RETURNING *
       ) SELECT * FROM claimed`,
      [id, dueAt, leaseUntil],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toDelivery(row);
  }

  /** Record one attempt and move the delivery on, in one transaction. */
  async recordAttempt(delivery: WebhookDeliveryRow, outcome: WebhookAttemptOutcome): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `INSERT INTO webhook_delivery_attempts
           (delivery_id, attempt, attempted_at, status_code, error_code, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          delivery.id,
          delivery.attempts,
          outcome.attemptedAt,
          outcome.statusCode,
          outcome.errorCode,
          outcome.durationMs,
        ],
      );
      const next = outcome.next;
      await manager.query(
        `UPDATE webhook_deliveries SET
           status = $2,
           next_attempt_at = $3,
           delivered_at = $4,
           finished_at = $5,
           last_status_code = $6,
           last_error_code = $7
         WHERE id = $1`,
        [
          delivery.id,
          next.status,
          next.status === 'pending' ? next.at : null,
          next.status === 'delivered' ? outcome.attemptedAt : null,
          next.status === 'pending' ? null : outcome.attemptedAt,
          outcome.statusCode,
          outcome.errorCode,
        ],
      );
    });
  }

  /** End a pending delivery without an attempt (its endpoint is disabled or gone). */
  async abandon(id: string, code: string, at: Date, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE webhook_deliveries SET status = 'failed', next_attempt_at = NULL, finished_at = $3,
         last_error_code = $2 WHERE id = $1 AND status = 'pending'`,
      [id, code, at],
    );
  }

  /** Put a finished delivery back to `pending` for a fresh schedule (a manual redelivery). */
  async requeue(id: string, at: Date, manager: EntityManager): Promise<WebhookDeliveryRow | null> {
    const rows = (await manager.query(
      `WITH requeued AS (
         UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = $2, cycle_attempts = 0,
           delivered_at = NULL, finished_at = NULL
         WHERE id = $1 AND status <> 'pending'
         RETURNING *
       ) SELECT * FROM requeued`,
      [id, at],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : toDelivery(row);
  }

  async deliveriesOf(
    endpointId: string,
    filter: {
      readonly status?: WebhookDeliveryStatus | undefined;
      readonly before?: { readonly at: Date; readonly id: string } | undefined;
      readonly limit: number;
    },
  ): Promise<WebhookDeliveryRow[]> {
    const params: unknown[] = [endpointId];
    const where = ['endpoint_id = $1'];
    if (filter.status !== undefined) {
      params.push(filter.status);
      where.push(`status = $${String(params.length)}`);
    }
    if (filter.before !== undefined) {
      params.push(filter.before.at, filter.before.id);
      where.push(
        `(created_at, id) < ($${String(params.length - 1)}::timestamptz, $${String(params.length)}::uuid)`,
      );
    }
    params.push(filter.limit);
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM webhook_deliveries WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC, id DESC LIMIT $${String(params.length)}`,
      params,
    )) as Raw[];
    return rows.map(toDelivery);
  }

  async attemptsOf(deliveryId: string): Promise<WebhookAttemptRow[]> {
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM webhook_delivery_attempts WHERE delivery_id = $1 ORDER BY attempt`,
      [deliveryId],
    )) as Raw[];
    return rows.map((row) => ({
      deliveryId: String(row['delivery_id']),
      attempt: Number(row['attempt']),
      attemptedAt: date(row['attempted_at']),
      statusCode: numOrNull(row['status_code']),
      errorCode: textOrNull(row['error_code']),
      durationMs: Number(row['duration_ms']),
    }));
  }

  /** Pending deliveries whose attempt is overdue — the sweep's re-enqueue list. */
  async overdue(before: Date, limit: number): Promise<{ id: string; nextAttemptAt: Date }[]> {
    const rows = (await this.dataSource.manager.query(
      `SELECT id, next_attempt_at FROM webhook_deliveries
        WHERE status = 'pending' AND next_attempt_at <= $1
        ORDER BY next_attempt_at LIMIT $2`,
      [before, limit],
    )) as Raw[];
    return rows.map((row) => ({
      id: String(row['id']),
      nextAttemptAt: date(row['next_attempt_at']),
    }));
  }

  /** Delete up to `limit` finished deliveries older than `before` (attempts cascade). */
  async prune(before: Date, limit: number): Promise<number> {
    const rows = (await this.dataSource.manager.query(
      `WITH pruned AS (
         DELETE FROM webhook_deliveries WHERE id IN (
           SELECT id FROM webhook_deliveries WHERE finished_at < $1 ORDER BY finished_at LIMIT $2)
         RETURNING 1
       ) SELECT count(*)::int AS n FROM pruned`,
      [before, limit],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0);
  }

  /* ---------------------------------------------------------------- AUTH-6 */

  async detachActor(userId: string): Promise<number> {
    const rows = (await this.dataSource.manager.query(
      `WITH changed AS (
         UPDATE webhook_endpoints
            SET created_by = CASE WHEN created_by = $1 THEN NULL ELSE created_by END,
                updated_by = CASE WHEN updated_by = $1 THEN NULL ELSE updated_by END
          WHERE created_by = $1 OR updated_by = $1
          RETURNING 1
       ) SELECT count(*)::int AS n FROM changed`,
      [userId],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0);
  }

  async createdBy(userId: string): Promise<WebhookEndpointRow[]> {
    const rows = (await this.dataSource.manager.query(
      `SELECT * FROM webhook_endpoints WHERE created_by = $1 ORDER BY created_at`,
      [userId],
    )) as Raw[];
    return rows.map(toEndpoint);
  }
}
