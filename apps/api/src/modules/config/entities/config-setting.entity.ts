/**
 * `config(key, value_json, scope, updated_by, updated_at)` — PDD §5.2, `CFG-1`.
 *
 * The primary key is the pair **(key, scope)**. PDD §5.2 lists no surrogate id
 * and the pair *is* the identity of a row: "one value for this key at this
 * scope". Making it the key means "two rows fighting over `rps.best_of` for
 * `region:US`" is impossible rather than merely unlikely, and the upsert in
 * `ConfigStore.set` is a plain `ON CONFLICT` instead of a read-then-write race.
 *
 * `value_json` is `jsonb` and holds the value *itself*, not an object wrapping
 * it: `3`, `true`, `[10,20]` and `{"brand":"#ff5a1f"}` are all valid JSON
 * documents, and wrapping them would mean every reader unwrapping. Values are
 * re-validated against the key's zod schema on read as well as on write — the
 * rows are administrator-supplied, so the boundary is checked in both
 * directions (CLAUDE.md: "Validate every boundary").
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'config' })
export class ConfigSetting {
  /** A `ConfigKey` from `@jeiger/contracts`. Not typed as one here: the column
   * must be able to *hold* a row whose key has since left the catalogue, so
   * that `/admin/config` can show it and an administrator can delete it. */
  @PrimaryColumn({ type: 'text' })
  key!: string;

  /** A `ConfigScopeToken`: `global`, `region:US`, `plan:<uuid>`, `brand:<slug>`. */
  @PrimaryColumn({ type: 'text' })
  scope!: string;

  @Column({ name: 'value_json', type: 'jsonb' })
  valueJson!: unknown;

  /**
   * The admin who last wrote this row. Nullable because the seed migration and
   * `db:seed` write the catalogue defaults, and no human did that — recording a
   * system user id that does not exist in `users` would be a lie the audit log
   * would then repeat.
   */
  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
