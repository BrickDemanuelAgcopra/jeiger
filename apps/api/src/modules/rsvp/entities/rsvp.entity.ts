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
import type {
  AttendanceStatus,
  CheckInAction,
  CheckInMethod,
  EventWaitlistStatus,
  RsvpAnswer,
  RsvpQuestion,
  RsvpStatus,
} from '@jeiger/contracts';

import { answersColumn, questionsColumn } from '../forms/form-columns.js';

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

  /** P100d: read as the form builder's fields, P48's types upgraded (`form-columns.ts`). */
  @Column({ name: 'questions_json', type: 'jsonb', transformer: questionsColumn })
  questions!: RsvpQuestion[];

  /**
   * `RSVP-2` (P86a): whether people may queue once the event is full.
   *
   * The organizer's half of the switch; the platform's is the `event_waitlist`
   * flag, and both must be on. Off on an event that has never had one, so
   * opening RSVPs does not silently open a queue as well.
   */
  @Column({ name: 'waitlist_enabled', type: 'boolean', default: false })
  waitlistEnabled!: boolean;

  /*
   * TASK-173 · `RSVP-6`, q1264 (migration `1789012530000`). Read by a Meetup's
   * RSVP alone; their defaults are what every other kind already does.
   */
  @Column({ name: 'allow_maybe', type: 'boolean', default: true })
  allowMaybe!: boolean;

  @Column({ name: 'approval_required', type: 'boolean', default: false })
  approvalRequired!: boolean;

  @Column({ name: 'plus_one_names_required', type: 'boolean', default: false })
  plusOneNamesRequired!: boolean;

  @Column({ name: 'share_link_rsvp', type: 'boolean', default: true })
  shareLinkRsvp!: boolean;

  @Column({ name: 'hide_guest_list', type: 'boolean', default: false })
  hideGuestList!: boolean;

  @Column({ name: 'hide_guest_count', type: 'boolean', default: false })
  hideGuestCount!: boolean;

  /** TASK-174 (q1280): a Meetup's automatic reminders; on unless its hosts turn them off. */
  @Column({ name: 'reminders_enabled', type: 'boolean', default: true })
  remindersEnabled!: boolean;

  /** TASK-175 (q1283): a Meetup's guests may add photos; off, only its hosts. */
  @Column({ name: 'guest_uploads_enabled', type: 'boolean', default: true })
  guestUploads!: boolean;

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

  /** P100d: a string, a tick or a list per answer; cleared by `rsvp.answer_retention_days`. */
  @Column({ name: 'answers_json', type: 'jsonb', transformer: answersColumn })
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

  /*
   * ---------------------------------------------------------------- RSVP-3
   *
   * What happened, as against what the person said. `status` is theirs to
   * write; these are the organizer's, and `null` is "nobody has said" rather
   * than a third status (ADR-103; PRD §12 q636).
   */

  @Column({ name: 'attendance', type: 'text', nullable: true })
  attendance!: AttendanceStatus | null;

  @Column({ name: 'attendance_at', type: 'timestamptz', nullable: true })
  attendanceAt!: Date | null;

  @Column({ name: 'attendance_method', type: 'text', nullable: true })
  attendanceMethod!: CheckInMethod | null;

  /** The editor or host who recorded it. Null once their account is erased. */
  @Column({ name: 'attendance_by', type: 'uuid', nullable: true })
  attendanceBy!: string | null;

  /**
   * The attendee's QR, as the ADR-054 recipe stores it: `sha256(token)` and
   * nothing else, so a database read yields nothing that scans. Minted on the
   * first ask and **replaced by every later one**, which is what makes a
   * screenshot stop working.
   */
  @Column({ name: 'qr_token_hash', type: 'text', nullable: true })
  qrTokenHash!: string | null;

  @Column({ name: 'qr_issued_at', type: 'timestamptz', nullable: true })
  qrIssuedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * `event_waitlist_entries` — `RSVP-2` (P86a, ADR-103).
 *
 * A table of its own rather than a status on `rsvps`, because somebody in a
 * queue **has not RSVPed**: they have no answers, take no place in the count,
 * and may be in the queue and have a `not_going` row at the same time. Folding
 * the two together would also make `RSVP_STATUSES` — which the capacity sum,
 * the transition table and a literal database CHECK all read — grow for a state
 * that is not an answer.
 *
 * No foreign key reaches another module's table, for the reason
 * `CreateVenueBookings` gives.
 */
@Entity({ name: 'event_waitlist_entries' })
export class WaitlistEntryRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** The event's group when the entry was made — the `rsvps.group_id` snapshot. */
  @Column({ name: 'group_id', type: 'uuid', nullable: true })
  groupId!: string | null;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  status!: EventWaitlistStatus;

  /** Plus-ones this entry would bring, so a place is offered for the whole party. */
  @Column({ type: 'int', default: 0 })
  guests!: number;

  /**
   * Whether `waitlist.priority` was allowed for this account at the last pass
   * that looked. Stored so the console can explain the order it drew; the
   * ordering itself re-resolves it, so buying the perk moves somebody up.
   */
  @Column({ type: 'boolean', default: false })
  priority!: boolean;

  /** The organizer's reorder. Lower is earlier; null is "wherever the rule puts them". */
  @Column({ name: 'position_override', type: 'int', nullable: true })
  positionOverride!: number | null;

  @Column({ name: 'joined_at', type: 'timestamptz' })
  joinedAt!: Date;

  @Column({ name: 'offered_at', type: 'timestamptz', nullable: true })
  offeredAt!: Date | null;

  /** When the held place goes back to the queue. */
  @Column({ name: 'claim_expires_at', type: 'timestamptz', nullable: true })
  claimExpiresAt!: Date | null;

  /** When the entry became terminal. */
  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt!: Date | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * `event_check_ins` — `RSVP-3`'s "attendance history" (P86a, ADR-103).
 *
 * The log beside `rsvps.attendance`: the column is the current answer, this is
 * every answer anybody ever gave, including an organizer undoing a mistake. A
 * check-in that can be silently erased is not a record of anything.
 *
 * **Append-only by the absence of a code path** (the P58 rule, since PostgreSQL
 * cannot express "insert and the retention sweep only"): `RsvpStore` offers an
 * insert, reads, and exactly two deletes — the retention sweep and the erasure
 * contributor — and `rsvp-append-only.test.ts` greps the module for any other.
 */
@Entity({ name: 'event_check_ins' })
export class CheckInRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'rsvp_id', type: 'uuid' })
  rsvpId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  action!: CheckInAction;

  @Column({ type: 'text' })
  method!: CheckInMethod;

  /** The party recorded, guests included, as it was at the time. */
  @Column({ type: 'int', default: 0 })
  guests!: number;

  /** The editor or host who recorded it. Null once their account is erased. */
  @Column({ name: 'recorded_by', type: 'uuid', nullable: true })
  recordedBy!: string | null;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
