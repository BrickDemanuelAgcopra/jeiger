/**
 * `venue_types` — TASK-240 (`TAX-5`, PRD §12 q1347, ADR-179): the
 * administrator's registry of what kind of place a venue is, and the fields a
 * venue and an organizer answer for it. See `@jeiger/contracts/venue-types`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  TaxonomyStatus,
  VenueBookingModel,
  VenueFieldDef,
  VenueTypeKind,
} from '@jeiger/contracts';

@Entity({ name: 'venue_types' })
export class VenueTypeRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', unique: true })
  key!: string;

  @Column({ type: 'text' })
  kind!: VenueTypeKind;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ name: 'unit_noun', type: 'text' })
  unitNoun!: string;

  /** TASK-243a (ADR-181): `exclusive` units by time, or `places` at a start (golf). */
  @Column({ name: 'booking_model', type: 'text', default: 'exclusive' })
  bookingModel!: VenueBookingModel;

  @Column({ type: 'text' })
  status!: TaxonomyStatus;

  @Column({ type: 'integer' })
  position!: number;

  /** Business categories the type belongs to; empty is every venue. No FK, by design. */
  @Column({ name: 'category_ids', type: 'uuid', array: true })
  categoryIds!: string[];

  @Column({ name: 'facility_fields', type: 'jsonb' })
  facilityFields!: VenueFieldDef[];

  @Column({ name: 'event_fields', type: 'jsonb' })
  eventFields!: VenueFieldDef[];

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
