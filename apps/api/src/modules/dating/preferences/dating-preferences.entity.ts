/**
 * `dating_preferences` — feature map §15's filters, one row per account
 * (P65 · `DATE-2`; ADR-073 §5).
 *
 * The basic filters are columns; the advanced ones are one `jsonb` keyed by
 * profile-field key, because *which* fields are advanced filters is the
 * catalogue's `premium` flag and an administrator can change it without a
 * migration. Gender is deliberately not here: it is the profile's own
 * `who_i_want_to_date` answer (PRD §12 q369).
 *
 * No literal age in a CHECK: the adult gate is `eligibility_rules`, and a
 * column that said eighteen would be the branch CLAUDE.md forbids.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { DatingAdvancedFilters } from '@jeiger/contracts';

@Entity({ name: 'dating_preferences' })
export class DatingPreferencesRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'age_min', type: 'int', nullable: true })
  ageMin!: number | null;

  @Column({ name: 'age_max', type: 'int', nullable: true })
  ageMax!: number | null;

  /** `null` means the region's `search.default_radius_km`. */
  @Column({ name: 'distance_km', type: 'int', nullable: true })
  distanceKm!: number | null;

  @Column({ name: 'verified_only', type: 'boolean', default: false })
  verifiedOnly!: boolean;

  /** Option keys of the `languages` field. */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  languages!: string[];

  @Column({ name: 'similar_interests', type: 'boolean', default: false })
  similarInterests!: boolean;

  /** Feature map §15: "show others if I run out". */
  @Column({ name: 'show_others_when_exhausted', type: 'boolean', default: false })
  showOthersWhenExhausted!: boolean;

  /** Advanced (premium) and ethnicity filters, keyed by profile-field key. */
  @Column({ name: 'advanced_json', type: 'jsonb', default: () => `'{}'::jsonb` })
  advanced!: DatingAdvancedFilters;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
