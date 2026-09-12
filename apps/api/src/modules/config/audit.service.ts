/**
 * `AuditService.record()` — the one way an admin action reaches `admin_audit`.
 *
 * PRD §8 (Auditability) and `CFG-2` require an immutable log of *every* admin
 * action, so every later admin mutation (P08 flags, P13 roles and
 * impersonation, P31/P32 consoles, P25 moderation) calls this rather than
 * writing the table itself.
 *
 * Two properties make the log trustworthy rather than decorative:
 *
 *  - **It commits with the change.** `record` takes the caller's
 *    `EntityManager`, so the mutation and its audit row are one transaction. A
 *    separate write would leave the two able to disagree, and the case where
 *    they disagree is exactly the case anyone is auditing.
 *  - **There is no other *write* method.** No update, no delete, no bulk write.
 *    The database trigger installed with the table is the actual guarantee; the
 *    absent methods are so nobody writes code that discovers it at runtime.
 *
 * `page()` (P31) is the read half, and the only one: feature map §38 asks for
 * an "immutable audit log of every admin action" and §40 puts an "Audit Logs"
 * console in the System section, which needs the rows back. It adds no way to
 * change them.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { AuditEntry, AuditPage } from '@jeiger/contracts';

import { AdminAudit } from './entities/admin-audit.entity.js';

export interface AuditRecord {
  /** The admin who acted; `null` for a system-originated mutation. */
  readonly actorId: string | null;
  /** Dotted verb: `config.set`, `flag.update`, `user.impersonate`. */
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  /** State before the change; `null` on a create. */
  readonly before?: unknown;
  /** State after the change; `null` on a delete. */
  readonly after?: unknown;
}

@Injectable()
export class AuditService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * @param manager Pass the transaction's manager so the audit row and the
   * change it describes commit or roll back together. Omitted only for an
   * action that changes nothing else (an impersonation start, a data export
   * download), which has no transaction to join.
   */
  async record(record: AuditRecord, manager?: EntityManager): Promise<void> {
    const entityManager = manager ?? this.dataSource.manager;

    const row = new AdminAudit();
    row.actorId = record.actorId;
    row.action = record.action;
    row.entityType = record.entityType;
    row.entityId = record.entityId;
    // `?? null` rather than leaving them undefined: an omitted column would be
    // a database default, and "no before state" is a fact worth storing.
    row.beforeJson = record.before ?? null;
    row.afterJson = record.after ?? null;

    // `save` rather than `insert` because the two JSON columns are typed
    // `unknown` — they hold whatever the audited entity looked like — and
    // TypeORM's `QueryDeepPartialEntity` cannot express that. An entity
    // instance with an unset generated id is inserted, never updated, which is
    // the only operation the append-only trigger allows anyway.
    await entityManager.save(AdminAudit, row);
  }

  /**
   * A page of the log, newest first — feature map §40's "Audit Logs" console.
   *
   * ## Keyset, not offset
   *
   * The cursor is the last row's `(at, id)`. An offset into a table that only
   * grows at the head skips rows as new ones arrive, and an audit log that
   * quietly omits a row while somebody pages through it is the one kind of log
   * that must not. The tuple comparison `(at, id) < ($1, $2)` is also exactly
   * what `admin_audit_entity_idx` and `admin_audit_actor_idx` are ordered for.
   *
   * ## The filters are the two indexes, and nothing else
   *
   * `(entity_type, entity_id, at)` and `(actor_id, at)` are the indexes the
   * table ships with, so those are the questions this answers cheaply: what
   * happened to this thing, and what has this administrator been doing. A free
   * text search over `before_json` would be a sequential scan over the one
   * table nobody may ever truncate.
   *
   * `entityId` without `entityType` is refused by the caller's DTO rather than
   * silently scanned: the index is a prefix, so the id alone does not use it.
   */
  async page(query: AuditQuery): Promise<AuditPage> {
    // One more than asked for, so "is there another page" is answered by the
    // read rather than by a second count query.
    const limit = Math.min(Math.max(query.limit ?? DEFAULT_AUDIT_PAGE, 1), MAX_AUDIT_PAGE);

    const builder = this.dataSource
      .getRepository(AdminAudit)
      .createQueryBuilder('audit')
      .orderBy('audit.at', 'DESC')
      .addOrderBy('audit.id', 'DESC')
      .take(limit + 1);

    if (query.entityType !== undefined) {
      builder.andWhere('audit.entity_type = :entityType', { entityType: query.entityType });
    }
    if (query.entityId !== undefined) {
      builder.andWhere('audit.entity_id = :entityId', { entityId: query.entityId });
    }
    if (query.entityRefs !== undefined) {
      /*
       * A row-value `IN`, which is what makes this use `(entity_type,
       * entity_id, at)` rather than scan: the tuple is the index's own prefix.
       *
       * An empty list is `1 = 0` rather than an omitted clause. "These things,
       * and there are none of them" must answer nothing; dropping the filter
       * would answer *every* row in the table, which for a business-scoped read
       * is the whole platform's audit log handed to a shop owner.
       */
      if (query.entityRefs.length === 0) {
        builder.andWhere('1 = 0');
      } else {
        builder.andWhere(
          `(audit.entity_type, audit.entity_id) IN (${query.entityRefs
            .map((_, index) => `(:refType${index}, :refId${index})`)
            .join(', ')})`,
          Object.fromEntries(
            query.entityRefs.flatMap((ref, index) => [
              [`refType${index}`, ref.entityType],
              [`refId${index}`, ref.entityId],
            ]),
          ),
        );
      }
    }
    if (query.actorId !== undefined) {
      builder.andWhere('audit.actor_id = :actorId', { actorId: query.actorId });
    }
    if (query.action !== undefined) {
      builder.andWhere('audit.action = :action', { action: query.action });
    }

    const cursor = decodeAuditCursor(query.cursor);
    if (cursor !== undefined) {
      // Row-value comparison, so the two columns are one ordering rather than
      // two `OR`-ed conditions the planner has to unpick.
      builder.andWhere('(audit.at, audit.id) < (:cursorAt, :cursorId)', {
        cursorAt: cursor.at,
        cursorId: cursor.id,
      });
    }

    const rows = await builder.getMany();
    const items = rows.slice(0, limit).map((row) => toAuditEntry(row));
    const last = rows.length > limit ? items.at(-1) : undefined;

    return {
      items,
      nextCursor: last === undefined ? null : encodeAuditCursor({ at: last.at, id: last.id }),
    };
  }
}

/** One `(entity_type, entity_id)` pair — the composite index's own key. */
export interface AuditEntityRef {
  readonly entityType: string;
  readonly entityId: string;
}

/** What the console may ask for. Every field optional; every filter indexed. */
export interface AuditQuery {
  readonly entityType?: string | undefined;
  readonly entityId?: string | undefined;
  /**
   * Several entities at once, as `(type, id)` pairs.
   *
   * The business dashboard's activity log (`TASK-033`) is the caller: "what has
   * happened to this listing" spans the `businesses` row *and* the products,
   * submissions, verifications, closures and role grants hanging off it, which
   * is six entity types and not one. `entityType` + `entityId` stays for the
   * single-entity case the admin console uses; the two compose with `AND`, so
   * passing both narrows rather than widens.
   */
  readonly entityRefs?: readonly AuditEntityRef[] | undefined;
  readonly actorId?: string | undefined;
  readonly action?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

/** Rows per page when the caller does not say. */
export const DEFAULT_AUDIT_PAGE = 50;

/**
 * The ceiling.
 *
 * Not a config row: this is a bound on one query's cost, like the throttle
 * buckets, rather than a product rule anybody would want to tune per region.
 */
export const MAX_AUDIT_PAGE = 200;

function toAuditEntry(row: AdminAudit): AuditEntry {
  return {
    id: row.id,
    actorId: row.actorId,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    before: row.beforeJson,
    after: row.afterJson,
    at: row.at.toISOString(),
  };
}

/**
 * The cursor: an instant and an id, base64url.
 *
 * Opaque on the wire so its shape stays this module's business, and validated
 * on the way back in — a malformed one is ignored rather than thrown, because
 * the worst a bad cursor should do is start the list again.
 */
export function encodeAuditCursor(cursor: { at: string; id: string }): string {
  return Buffer.from(`${cursor.at}|${cursor.id}`, 'utf8').toString('base64url');
}

export function decodeAuditCursor(raw: string | undefined): { at: Date; id: string } | undefined {
  if (raw === undefined || raw.length === 0) return undefined;

  const decoded = Buffer.from(raw, 'base64url').toString('utf8');
  const separator = decoded.lastIndexOf('|');
  if (separator <= 0) return undefined;

  const at = new Date(decoded.slice(0, separator));
  const id = decoded.slice(separator + 1);
  if (Number.isNaN(at.getTime()) || id.length === 0) return undefined;

  return { at, id };
}
