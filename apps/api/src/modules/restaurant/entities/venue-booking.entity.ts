/**
 * `venue_bookings` and `venue_theme_notices` — P44 (`EVT-4`, `RST-4`, `INB-1`;
 * PDD §8.5). The invariants are the migration's; see `CreateVenueBookings`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { VenueBookingStatus, VenuePreorderItem } from '@jeiger/contracts';

@Entity({ name: 'venue_bookings' })
export class VenueBookingRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /**
   * The event the booking is for. TASK-247b (q1412): `null` for a tournament's
   * booking — exactly one of `eventId`, `tournamentId` is set (CHECK).
   */
  @Column({ name: 'event_id', type: 'uuid', nullable: true })
  eventId!: string | null;

  /** TASK-247b (q1412): the tournament a booking holds a round's tee times for; no foreign key. */
  @Column({ name: 'tournament_id', type: 'uuid', nullable: true })
  tournamentId!: string | null;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'slot_start', type: 'timestamptz' })
  slotStart!: Date;

  @Column({ name: 'slot_end', type: 'timestamptz' })
  slotEnd!: Date;

  @Column({ name: 'party_size', type: 'int' })
  partySize!: number;

  @Column({ type: 'text', default: 'requested' })
  status!: VenueBookingStatus;

  /** The prompt's `proposed_slot`, as a pair present together or not at all. */
  @Column({ name: 'proposed_slot_start', type: 'timestamptz', nullable: true })
  proposedSlotStart!: Date | null;

  @Column({ name: 'proposed_slot_end', type: 'timestamptz', nullable: true })
  proposedSlotEnd!: Date | null;

  /** True exactly while accepted (`CHECK`). */
  @Column({ name: 'capacity_blocked', type: 'boolean', default: false })
  capacityBlocked!: boolean;

  @Column({ name: 'preorder_json', type: 'jsonb', default: () => `'[]'::jsonb` })
  preorder!: VenuePreorderItem[];

  /** The venue's latest note to the organizer. */
  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  /** The Venue request thread in the business inbox (`modules/social`'s row). */
  @Column({ name: 'conversation_id', type: 'uuid', nullable: true })
  conversationId!: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  /** TASK-241c: a hold's deadline; set exactly while `held` (CHECK). */
  @Column({ name: 'hold_expires_at', type: 'timestamptz', nullable: true })
  holdExpiresAt!: Date | null;

  /** TASK-241c: confirmed by instant booking rather than by the venue. */
  @Column({ type: 'boolean', default: false })
  instant!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'venue_theme_notices' })
export class VenueThemeNoticeRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'product_ids', type: 'uuid', array: true })
  productIds!: string[];

  @Column({ name: 'conversation_id', type: 'uuid', nullable: true })
  conversationId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
