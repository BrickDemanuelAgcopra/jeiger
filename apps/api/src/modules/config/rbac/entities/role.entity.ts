/**
 * `roles(id, scope internal|business|group|network, key, label)` — the P13
 * prompt's own shape, plus the two columns a console needs (`description`,
 * `updated_at`).
 *
 * **The rows are the catalogue, not an editor's creation.** `ROLES` in
 * `@jeiger/contracts` is the closed set and the seeder writes it; `/admin/roles`
 * offers no create and no delete. That is the same arrangement `config` and
 * `feature_flags` have and for the same reason: a role exists because code and
 * a design document say it does, and a role somebody invented in a console
 * grants nothing, because nothing checks it.
 *
 * `key` is UNIQUE across every scope rather than unique within one. Internal
 * keys are bare (`super_admin`) because `AdminGuard` and
 * `maintenance.allowed_roles` have compared against that exact string since
 * P07; every other scope prefixes its own (`business.owner`,
 * `group.event_host`), so the flat namespace cannot collide and a role key read
 * out of an audit row says which kind of role it was without a join.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { RoleScope } from '@jeiger/contracts';

@Entity({ name: 'roles' })
export class Role {
  /**
   * `@PrimaryColumn` with a database default rather than
   * `@PrimaryGeneratedColumn('uuid')`, for the reason `AdminAudit` gives:
   * TypeORM's uuid strategy runs `CREATE EXTENSION "uuid-ossp"` on connect, and
   * DDL at boot is what ADR-001's migrations-only rule exists to prevent.
   */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** `internal | business | group | network`; a CHECK constraint mirrors the enum. */
  @Column({ type: 'text' })
  scope!: RoleScope;

  @Index('roles_key_key', { unique: true })
  @Column({ type: 'text' })
  key!: string;

  /** What a console calls it — feature map §38's own wording. */
  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
