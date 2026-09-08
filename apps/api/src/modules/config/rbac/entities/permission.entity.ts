/**
 * `permissions(key)` — the P13 prompt's shape, plus what a console has to
 * render and what the Read-only Auditor is derived from.
 *
 * **`key` is the primary key.** A permission's identity *is* its name — the
 * catalogue in `@jeiger/contracts` is keyed by it, `role_permissions` references
 * it, and `@RequiresPermission('permission.config.edit')` writes it in a
 * decorator. A surrogate id would add a join to every one of those and let two
 * rows claim one name.
 *
 * **`mutating` is stored, not only catalogued.** The column is what makes
 * "which permissions let somebody change something" answerable in SQL — the
 * question an auditor asks about a production database, where the catalogue is
 * a TypeScript file they cannot run. It is seeded from the catalogue and the
 * seeder is the only writer, so the two cannot disagree.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'permissions' })
export class Permission {
  /** `permission.<domain>.<verb>`. */
  @PrimaryColumn({ type: 'text' })
  key!: string;

  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /** False for a permission that only ever reads. See the header. */
  @Column({ type: 'boolean' })
  mutating!: boolean;

  /** Which role scopes may hold it — `{internal}`, `{group,network}`, `{business}`. */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  scopes!: string[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
