/**
 * `geo_feature_rules` — the location half of PDD §6 step 2 (`GEO-1`, feature
 * map §4 "Country-specific feature availability").
 *
 * `eligibility_rules` (P13, `AUTH-7`) is the other half and states *countries
 * and ages*; this states a **node of the hierarchy**, so "not in California"
 * and "Manhattan only" are one row each rather than an enumeration. Both
 * register a hook into `GeoEligibilityRegistry`, both ship empty, and both fail
 * closed.
 *
 * One feature key per row, `UNIQUE (feature_key, location_id)` — the opposite
 * of `eligibility_rules.feature_keys`, and for a reason rather than by
 * oversight: an eligibility rule is one legal decision spanning several
 * capabilities, while this answers "is this key available here?", a question
 * that must have exactly one answer per place. See `GeoFeatureRuleSchema`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { FeatureKey } from '@jeiger/contracts';

@Entity({ name: 'geo_feature_rules' })
@Index('geo_feature_rules_feature_key_idx', ['featureKey'])
export class GeoFeatureRuleRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** A catalogued `FeatureKey`; validated at the boundary, not by a CHECK. */
  @Column({ name: 'feature_key', type: 'text' })
  featureKey!: FeatureKey;

  /**
   * Cascades from `locations`: a rule about a place that no longer exists is
   * not a rule, and leaving one behind would let a re-imported location
   * silently inherit a restriction nobody could see.
   */
  @Column({ name: 'location_id', type: 'uuid' })
  locationId!: string;

  /** `true` = available here, `false` = not. `evaluateGeoFeatureRules` decides. */
  @Column({ type: 'boolean' })
  allowed!: boolean;

  /** Why this row exists. Copied into the audit entry on every write. */
  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
