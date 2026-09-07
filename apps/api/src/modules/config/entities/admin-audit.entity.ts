/**
 * `admin_audit(id, actor_id, action, entity_type, entity_id, before_json,
 * after_json, at)` — PDD §5.2, PRD `CFG-2`, PRD §8 Auditability.
 *
 * **Append-only, enforced by the database.** The migration installs a trigger
 * that raises on `UPDATE`, `DELETE` *and* `TRUNCATE`, so the guarantee holds
 * for anything that can reach the table — a later prompt's repository call, a
 * `psql` session, a well-meaning cleanup script. An application-side rule would
 * only bind the code that remembers it, which is exactly the code an attacker
 * or a mistake goes around.
 *
 * There are deliberately no update or delete methods on this entity's callers
 * either (`AuditService` exposes `record` alone). The trigger is the guarantee;
 * the missing methods are so nobody writes code that discovers it at runtime.
 *
 * `before_json` / `after_json` are the diff. `before` is null on a create,
 * `after` is null on a delete, and both are present on an update — so "what did
 * this admin change" is answerable from one row without joining anything.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'admin_audit' })
@Index('admin_audit_entity_idx', ['entityType', 'entityId', 'at'])
@Index('admin_audit_actor_idx', ['actorId', 'at'])
export class AdminAudit {
  /**
   * `@PrimaryColumn` with an explicit database default rather than
   * `@PrimaryGeneratedColumn('uuid')`.
   *
   * TypeORM's uuid generation strategy makes the driver run
   * `CREATE EXTENSION IF NOT EXISTS "uuid-ossp"` on every connect, and warn on
   * every boot when the application role cannot. `gen_random_uuid()` has been
   * core PostgreSQL since 13, so the extension is unnecessary — and an
   * application that attempts DDL at boot is exactly what ADR-001's
   * migrations-only rule exists to prevent. The default is created by the
   * migration; an insert that omits `id` gets it from the column.
   */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /**
   * The admin who acted. Nullable so a system-originated mutation (a scheduled
   * job, a migration) is recorded as such rather than attributed to whichever
   * user id was convenient — the same reason `EventActor` has a `system` kind.
   */
  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  /** Verb, dotted and past-participle-free: `config.set`, `flag.update`. */
  @Column({ type: 'text' })
  action!: string;

  /** What kind of thing was acted on: `config`, `feature_flag`, `user`. */
  @Column({ name: 'entity_type', type: 'text' })
  entityType!: string;

  /**
   * Which one. Text rather than uuid: not every auditable entity has a
   * surrogate key — a `config` row is identified by `<key>@<scope>` — and an
   * audit log that cannot record an action because the id is the wrong shape
   * is worse than one holding a string.
   */
  @Column({ name: 'entity_id', type: 'text' })
  entityId!: string;

  @Column({ name: 'before_json', type: 'jsonb', nullable: true })
  beforeJson!: unknown;

  @Column({ name: 'after_json', type: 'jsonb', nullable: true })
  afterJson!: unknown;

  /** PDD §5.2 names the column `at`, not `created_at`. */
  @CreateDateColumn({ name: 'at', type: 'timestamptz' })
  at!: Date;
}
