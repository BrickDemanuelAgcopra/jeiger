/**
 * `business_venue_types` — TASK-240 (`BIZ-8`, PRD §12 q1347): a venue type a
 * listing offers, how many units of it (courts, tables, rooms) and its answers
 * to the type's facility fields. The type itself is the taxonomy module's.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { VenueDetails } from '@jeiger/contracts';

@Entity({ name: 'business_venue_types' })
export class BusinessVenueTypeRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @PrimaryColumn({ name: 'venue_type_id', type: 'uuid' })
  venueTypeId!: string;

  @Column({ type: 'smallint' })
  units!: number;

  @Column({ type: 'jsonb' })
  details!: VenueDetails;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
