/**
 * `business_venue_types` — TASK-240 (`BIZ-8`, PRD §12 q1347): a venue type a
 * listing offers, how many units of it (courts, tables, rooms) and its answers
 * to the type's facility fields. The type itself is the taxonomy module's.
 */

import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { VenueCancellationPolicy, VenueDetails, VenueUnitAdjacency } from '@jeiger/contracts';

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

  /** TASK-241c: organizers may book this type's free units at once. */
  @Column({ name: 'instant_book', type: 'boolean', default: false })
  instantBook!: boolean;

  /** TASK-241c: how far ahead an instant booking must be; inside it, a request. */
  @Column({ name: 'min_notice_hours', type: 'smallint', default: 24 })
  minNoticeHours!: number;

  /** TASK-241d: one unit for one hour, minor units of the venue's currency; null: no price. */
  @Column({
    name: 'unit_price_minor',
    type: 'bigint',
    nullable: true,
    transformer: {
      to: (value: number | null | undefined) => value,
      from: (value: string | null) => (value === null ? null : Number(value)),
    },
  })
  unitPriceMinor!: number | null;

  /** TASK-241d: refunded when cancelled at least this long before; null: always. */
  @Column({ name: 'cancel_cutoff_hours', type: 'smallint', nullable: true })
  cancelCutoffHours!: number | null;

  /** TASK-279 (q1497): what an organizer's withdrawal refunds. */
  @Column({ name: 'cancellation_policy', type: 'text', default: 'cutoff' })
  cancellationPolicy!: VenueCancellationPolicy;

  /** TASK-243b: minutes the units stay taken after a booking's slot (a lane's turnaround). */
  @Column({ name: 'turnaround_minutes', type: 'smallint', default: 0 })
  turnaroundMinutes!: number;

  /** TASK-243b: the most people one unit takes (bowlers per lane); null: no cap. */
  @Column({ name: 'max_per_unit', type: 'smallint', nullable: true })
  maxPerUnit!: number | null;

  /** TASK-243b: whether a multi-unit booking takes neighbouring units. */
  @Column({ type: 'text', default: 'none' })
  adjacency!: VenueUnitAdjacency;

  /** TASK-243g: the venue's own booking page for this type; null: booked through JEIGER. */
  @Column({ name: 'external_booking_url', type: 'text', nullable: true })
  externalBookingUrl!: string | null;

  /** TASK-243g: the venue's booking system is down, which withdraws instant booking. */
  @Column({ name: 'integration_unavailable', type: 'boolean', default: false })
  integrationUnavailable!: boolean;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
