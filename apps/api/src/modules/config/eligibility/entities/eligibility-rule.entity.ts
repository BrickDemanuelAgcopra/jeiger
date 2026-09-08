/**
 * `eligibility_rules` — `AUTH-7`'s "country/age eligibility", feature map §1's
 * "age & eligibility rules engine".
 *
 * The table ships **empty**, and that is deliberate: with no rows the engine
 * answers eligible, so the migration that creates it changes nothing. A rule is
 * something an administrator writes when a market or a regulator asks for it,
 * and its `note` is the record of who asked.
 *
 * `feature_keys` is an array rather than one key per row because "none of the
 * dating capabilities below eighteen" is one decision, and eleven rows that can
 * fall out of step with one another is not a good way to store one decision.
 *
 * The evaluation semantics — deny wins, an unanswerable deny still denies, an
 * allow rule turns its keys into an allow-list — live in
 * `@jeiger/contracts`'s `evaluateEligibility`, so they are the same in the API,
 * in a console preview and in a unit test with no database.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { EligibilityEffect } from '@jeiger/contracts';

@Entity({ name: 'eligibility_rules' })
@Index('eligibility_rules_enabled_idx', ['enabled'])
export class EligibilityRuleRow {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** Every capability this rule governs. At least one; validated against `FEATURE_KEYS`. */
  @Column({ name: 'feature_keys', type: 'text', array: true })
  featureKeys!: string[];

  /** ISO-3166-1 alpha-2. Empty means every country. */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  countries!: string[];

  @Column({ name: 'min_age_years', type: 'smallint', nullable: true })
  minAgeYears!: number | null;

  @Column({ name: 'max_age_years', type: 'smallint', nullable: true })
  maxAgeYears!: number | null;

  /** `allow | deny`; a CHECK constraint mirrors the enum. */
  @Column({ type: 'text' })
  effect!: EligibilityEffect;

  /**
   * Off is a real state, not a delete.
   *
   * The note on a rule is why it existed, and an operator lifting a
   * restriction for a week should not have to destroy the record of it.
   */
  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  /** Why this rule exists. Copied into the audit row on every write. */
  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
