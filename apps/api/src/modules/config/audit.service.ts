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
 *  - **There is no other method.** No update, no delete, no bulk write. The
 *    database trigger installed with the table is the actual guarantee; the
 *    absent methods are so nobody writes code that discovers it at runtime.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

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
}
