/**
 * `entitlements(plan_id, feature_key, value_json)` — PDD §5.2, PRD `PLAN-2`.
 *
 * One cell of the matrix. The composite primary key `(plan_id, feature_key)` is
 * what makes "this plan grants this capability" a fact that can be stated once:
 * a second row for the same pair is impossible, so the resolver never has to
 * decide which of two grants for one key on one plan wins.
 *
 * **The table ships empty**, and that is the P14 decision worth knowing about
 * before reading the resolver. Feature map §29 names the plans and lists every
 * capability the matrix must cover; it states no cell, no quota number and no
 * price. So the cells are administrator decisions written through the plan
 * builder — like `config` and `feature_flags` rows and unlike `roles`, which
 * are upserted from a catalogue on every deploy. On a freshly migrated database
 * every gated capability therefore denies with reason `plan`, which is the
 * reversible direction. See PRD §12 question 33 and
 * `docs/adr/ADR-021-entitlements-and-quotas.md`.
 *
 * `value_json` holds one of three shapes and which one is decided by the
 * feature key, not stored here: `true` for a `boolean` key, `{limit}` for a
 * `limit` key, `{limit, period}` for a `quota` key. The pairing is validated by
 * `entitlementValueSchemaFor` on write and re-validated on read, because a row
 * an older deployment wrote is a contract between two versions of this
 * codebase.
 */

import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { EntitlementValue } from '@jeiger/contracts';

import { Plan } from './plan.entity.js';

@Entity({ name: 'entitlements' })
@Index('entitlements_feature_key_idx', ['featureKey'])
export class PlanEntitlementRow {
  @PrimaryColumn({ name: 'plan_id', type: 'uuid' })
  planId!: string;

  /**
   * A `FeatureKey`. Deliberately `text` rather than a narrowed type, for the
   * reason `feature_flags.key` is: the column must be able to *hold* a row
   * whose key has since left the catalogue — after a rollback, say — so the
   * builder can show it and an administrator can remove it. Everything that
   * *resolves* a capability goes through the catalogue and ignores the rest.
   */
  @PrimaryColumn({ name: 'feature_key', type: 'text' })
  featureKey!: string;

  @Column({ name: 'value_json', type: 'jsonb' })
  valueJson!: EntitlementValue;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  /**
   * `ON DELETE CASCADE`, and it is the one cascade in this module.
   *
   * A plan is never deleted in normal operation — it is retired — so this is
   * the safety net for a plan created by mistake and removed before it was ever
   * sold. Leaving its cells behind would give the next plan that happened to
   * reuse the id somebody else's matrix.
   */
  @ManyToOne(() => Plan, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'plan_id' })
  plan?: Plan;
}
