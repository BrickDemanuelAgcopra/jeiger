/**
 * `event_guests` — a Meetup Event's RSVP guests (TASK-173 · `RSVP-6`–`RSVP-9`;
 * migration `1789012530000-CreateMeetupGuests`, whose header lists the
 * invariants the database holds). Never a cost-share participant: those are
 * mirrored on read (PRD §12 q1274).
 */

import type {
  CheckInMethod,
  FormAnswer,
  MeetupGuestSource,
  MeetupGuestStatus,
} from '@jeiger/contracts';
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

import { answersColumn } from '../forms/form-columns.js';

@Entity({ name: 'event_guests' })
export class MeetupGuestRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** A signed-in guest's account; null for a share-link visitor. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  /** How the hosts know them: the visitor's own words, or the account's display name. */
  @Column({ type: 'text' })
  name!: string;

  /** A visitor's address, sealed by `CONTACT_VAULT`; never readable here. */
  @Column({ name: 'email_encrypted', type: 'bytea', nullable: true })
  emailEncrypted!: Buffer | null;

  @Column({ name: 'email_index', type: 'text', nullable: true })
  emailIndex!: string | null;

  @Column({ type: 'text' })
  status!: MeetupGuestStatus;

  @Column({ name: 'plus_ones', type: 'int', default: 0 })
  plusOnes!: number;

  @Column({ name: 'plus_one_names', type: 'text', array: true, default: () => "'{}'" })
  plusOneNames!: string[];

  @Column({ name: 'answers_json', type: 'jsonb', transformer: answersColumn })
  answers!: FormAnswer[];

  /** The first answer's instant — the waitlist's order, kept through changes of mind. */
  @Column({ name: 'first_rsvp_at', type: 'timestamptz' })
  firstRsvpAt!: Date;

  @Column({ name: 'answered_at', type: 'timestamptz' })
  answeredAt!: Date;

  /** Set once the hosts approve; a later Going needs no second approval. */
  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null;

  /** SHA-256 of a visitor's guest pass (q1275). */
  @Column({ name: 'pass_hash', type: 'text', nullable: true })
  passHash!: string | null;

  @Column({ name: 'pass_expires_at', type: 'timestamptz', nullable: true })
  passExpiresAt!: Date | null;

  /** TASK-174: `share_link`, `in_app`, or `email` — a host invited them (q1277). */
  @Column({ type: 'text', default: 'share_link' })
  source!: Exclude<MeetupGuestSource, 'participant'>;

  @Column({ name: 'invited_by', type: 'uuid', nullable: true })
  invitedBy!: string | null;

  @Column({ name: 'invited_at', type: 'timestamptz', nullable: true })
  invitedAt!: Date | null;

  /** The invitation link's token, sealed by `CREDENTIAL_VAULT`; `pass_hash` is its SHA-256. */
  @Column({ name: 'invite_token_encrypted', type: 'bytea', nullable: true })
  inviteTokenEncrypted!: Buffer | null;

  /** When the invitation last went out (enqueued). */
  @Column({ name: 'last_sent_at', type: 'timestamptz', nullable: true })
  lastSentAt!: Date | null;

  /** TASK-223 (q1343): SHA-256 of the guest's attendee QR, replaced on every ask. */
  @Column({ name: 'qr_token_hash', type: 'text', nullable: true })
  qrTokenHash!: string | null;

  @Column({ name: 'qr_issued_at', type: 'timestamptz', nullable: true })
  qrIssuedAt!: Date | null;

  /** TASK-223: when the hosts checked the guest in; null until then, or after an undo. */
  @Column({ name: 'checked_in_at', type: 'timestamptz', nullable: true })
  checkedInAt!: Date | null;

  /** The host who last scanned, marked or undid. */
  @Column({ name: 'checked_in_by', type: 'uuid', nullable: true })
  checkedInBy!: string | null;

  /** `qr` or `manual`; set exactly when `checked_in_at` is. */
  @Column({ name: 'check_in_method', type: 'text', nullable: true })
  checkInMethod!: CheckInMethod | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
