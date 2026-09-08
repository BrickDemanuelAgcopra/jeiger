/**
 * `profile_fields` — `PROF-3`'s catalogue, PDD §5.2.
 *
 * The dating profile is thirty rows here, not thirty columns anywhere: adding
 * "star sign" to the product is an administrator writing a row. P18's
 * `profile_field_values` stores an answer against one of them, which is why the
 * table lives in this module — PDD §4 gives the `profile` row "field catalog"
 * in words, and a table two modules write is what the module rule forbids.
 *
 * `key` and `type` are immutable through the API: a stored `value_json` is
 * shaped by the type, so changing it would reinterpret every answer already
 * given, and changing the key would orphan them.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  ProfileFieldOptions,
  ProfileFieldRegionRules,
  ProfileFieldType,
  ProfileFieldVisibility,
  TaxonomyStatus,
} from '@jeiger/contracts';

@Entity({ name: 'profile_fields' })
@Index('profile_fields_status_position_idx', ['status', 'position'])
export class ProfileFieldRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  key!: string;

  @Column({ type: 'text' })
  type!: ProfileFieldType;

  @Column({ type: 'text' })
  label!: string;

  /** The feature-map §2 row a client renders the field under. */
  @Column({ type: 'text' })
  section!: string;

  @Column({ type: 'boolean', default: false })
  required!: boolean;

  @Column({ type: 'boolean', default: false })
  filterable!: boolean;

  /** Whether filtering on it needs a plan. Ships false — pricing is a decision. */
  @Column({ type: 'boolean', default: false })
  premium!: boolean;

  @Column({ name: 'rec_signal', type: 'boolean', default: false })
  recSignal!: boolean;

  @Column({ name: 'visibility_default', type: 'text', default: 'public' })
  visibilityDefault!: ProfileFieldVisibility;

  /** `1` for a single answer, `null` for "no cap the platform states". */
  @Column({ name: 'max_selections', type: 'int', nullable: true })
  maxSelections!: number | null;

  @Column({ type: 'text', nullable: true })
  unit!: string | null;

  @Column({ name: 'options_json', type: 'jsonb', default: () => `'{"source":"none"}'::jsonb` })
  options!: ProfileFieldOptions;

  @Column({ name: 'region_rules_json', type: 'jsonb' })
  regionRules!: ProfileFieldRegionRules;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'text', default: 'active' })
  status!: TaxonomyStatus;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
