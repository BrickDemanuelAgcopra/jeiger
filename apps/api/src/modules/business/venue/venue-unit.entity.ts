/**
 * `venue_spaces` and `venue_units` — TASK-241a/b (`RST-5`, PRD §12 q1348,
 * ADR-180 §1). A space is a floor cut into cells; a unit (court, table, room) of
 * one venue type covers some of its cells.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { VenueUnitStatus } from '@jeiger/contracts';

@Entity({ name: 'venue_spaces' })
export class VenueSpaceRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  /** Identity column; never written. A cell's key is `cellBase * 64 + cell`. */
  @Column({ name: 'cell_base', type: 'bigint', insert: false, update: false })
  cellBase!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'smallint' })
  cells!: number;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'venue_units' })
export class VenueUnitRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'venue_type_id', type: 'uuid' })
  venueTypeId!: string;

  @Column({ name: 'space_id', type: 'uuid' })
  spaceId!: string;

  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'smallint', array: true })
  cells!: number[];

  @Column({ type: 'text', default: 'active' })
  status!: VenueUnitStatus;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
