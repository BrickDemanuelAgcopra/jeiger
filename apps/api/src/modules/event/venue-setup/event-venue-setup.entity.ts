/**
 * `event_venue_setups` — TASK-240 (`EVT-21`, PRD §12 q1347): the venue type
 * one event is held as and the organizer's answers to its event fields.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { VenueDetails } from '@jeiger/contracts';

@Entity({ name: 'event_venue_setups' })
export class EventVenueSetupRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'venue_type_id', type: 'uuid' })
  venueTypeId!: string;

  @Column({ type: 'jsonb' })
  details!: VenueDetails;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
