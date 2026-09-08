/**
 * `category_feature_eligibility` — `TAX-4`, and PDD §6 step 3's second example.
 *
 * The shape is `geo_feature_rules`': one answer per capability per node,
 * cascading from the thing it is about, evaluated by a pure function with the
 * same three semantics. The dimension is the difference — those rows name a
 * place and answer "has the product launched here?", these name a category and
 * answer "is this the kind of business that takes reservations?".
 *
 * It ships **empty**, which is what makes the migration that created it a no-op
 * for `can()`: with no rows, no category restricts any capability.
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

@Entity({ name: 'category_feature_eligibility' })
@Index('category_feature_eligibility_feature_key_idx', ['featureKey'])
export class CategoryFeatureEligibilityRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Cascades from `categories`: a rule about a category that is gone is not a rule. */
  @Column({ name: 'category_id', type: 'uuid' })
  categoryId!: string;

  /** One of `CATEGORY_ELIGIBILITY_KEYS`; validated at the boundary, not by a CHECK. */
  @Column({ name: 'feature_key', type: 'text' })
  featureKey!: FeatureKey;

  @Column({ type: 'boolean' })
  enabled!: boolean;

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
