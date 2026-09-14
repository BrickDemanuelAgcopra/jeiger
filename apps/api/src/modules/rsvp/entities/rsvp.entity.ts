/**
 * `event_rsvp_settings` and `rsvps` — PDD §5.1 names `rsvps`; P48 · `RSVP-1`
 * (ADR-056).
 *
 * **Settings are a row of their own**, keyed by the event, rather than columns on
 * `events`: `events` is `modules/event`'s table, and capacity, the RSVP window,
 * the guest limit and the questions are rules this module enforces. An event
 * with no settings row takes no RSVPs.
 *
 * **One RSVP per person per event**, updated in place. A change of mind is the
 * same person; `not_going` and `removed` rows stay, which is what makes
 * "first-timer" and "cannot put themselves back" answerable.
 *
 * No foreign key reaches another module's table (`events`, `users`), for the
 * reason `CreateVenueBookings` gives.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { RsvpAnswer, RsvpQuestion, RsvpStatus } from '@jeiger/contracts';

@Entity({ name: 'event_rsvp_settings' })
export class RsvpSettingsRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** People, guests included. Null only under an unmetered `attendees.max`. */
  @Column({ type: 'int', nullable: true })
  capacity!: number | null;

  @Column({ name: 'opens_at', type: 'timestamptz' })
  opensAt!: Date;

  /** The RSVP deadline. Never after the event's start when written. */
  @Column({ name: 'closes_at', type: 'timestamptz' })
  closesAt!: Date;

  @Column({ name: 'max_guests', type: 'int' })
  maxGuests!: number;

  @Column({ name: 'questions_json', type: 'jsonb' })
  questions!: RsvpQuestion[];

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'rsvps' })
export class RsvpRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /**
   * The event's group when the RSVP was made — a snapshot, so "first time in
   * this group" is one query over this table. An event does not change group.
   */
  @Column({ name: 'group_id', type: 'uuid', nullable: true })
  groupId!: string | null;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  status!: RsvpStatus;

  @Column({ type: 'int', default: 0 })
  guests!: number;

  @Column({ name: 'answers_json', type: 'jsonb' })
  answers!: RsvpAnswer[];

  /** When the status last changed. */
  @Column({ name: 'responded_at', type: 'timestamptz' })
  respondedAt!: Date;

  /** The first time this person said Yes to this event; first-timers are counted from it. */
  @Column({ name: 'first_going_at', type: 'timestamptz', nullable: true })
  firstGoingAt!: Date | null;

  /** The organizer who last added them, when an organizer did. */
  @Column({ name: 'added_by', type: 'uuid', nullable: true })
  addedBy!: string | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
