/**
 * `feature_flags(key, state, rollout_pct, targeting_json, updated_by)` —
 * PDD §5.2, PRD `FLAG-1`.
 *
 * The primary key is the flag key itself. PDD §5.2 lists no surrogate id, and
 * unlike `config` a flag has no scope column: a flag is one global switch whose
 * audience is expressed *inside* `targeting_json`. That is the right split —
 * "on in the US at 10%" is one decision an administrator makes and one row they
 * can see, not a set of rows they have to reconcile in their head.
 *
 * `updated_at` is not in PDD §5.2's column list and is added here anyway: the
 * flag manager's first question about an incident is "when did this change",
 * and `admin_audit` answers it only for changes an admin made — a seed or a
 * migration has no audit row. One timestamp column is cheaper than that gap.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { FlagState, FlagTargeting } from '@jeiger/contracts';

@Entity({ name: 'feature_flags' })
export class FeatureFlag {
  /**
   * A `FlagKey` from `@jeiger/contracts`. Not typed as one: the column must be
   * able to *hold* a row whose key has since left the catalogue — after a
   * rollback, say — so that `/admin/flags` can show it and an administrator can
   * delete it. Everything that *resolves* a flag goes through the catalogue.
   */
  @PrimaryColumn({ type: 'text' })
  key!: string;

  /** `enabled | disabled | beta | rollout`; a CHECK constraint mirrors the enum. */
  @Column({ type: 'text' })
  state!: FlagState;

  /**
   * Whole percent, 0–100, meaningful only in state `rollout`. `smallint`
   * because the range is fixed and a CHECK constraint enforces it — the column
   * cannot hold 250 even if a future caller skips the DTO.
   */
  @Column({ name: 'rollout_pct', type: 'smallint', default: 0 })
  rolloutPct!: number;

  /**
   * The targeting rule. `{}` means "everyone", which is why it is `NOT NULL`
   * with a default rather than nullable: a null and an empty object would mean
   * the same thing, and two spellings of one state is a bug waiting for the
   * reader who checks only one of them.
   */
  @Column({ name: 'targeting_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  targetingJson!: FlagTargeting;

  /**
   * The admin who last wrote this row. Nullable because the seed migration and
   * `db:seed` write the twenty defaults and no human did that — recording a
   * system user id that does not exist in `users` would be a lie the audit log
   * would then repeat.
   */
  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
