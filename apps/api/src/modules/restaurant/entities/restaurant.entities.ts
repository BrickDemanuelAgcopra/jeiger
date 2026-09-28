/**
 * The Restaurant Suite's rows (P81 · `RST-1`; migration
 * `1789006200000-CreateRestaurantSuite`). The invariants are the migration's.
 *
 * The contact columns are `CONTACT_VAULT` envelopes and blind indexes; only
 * `modules/restaurant` opens them, and only for the business the guest booked
 * with or for the guest's own notices.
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
  BookingLinkSource,
  GuestSurveyStatus,
  GuestSurveyTemplate,
  Sentiment,
  SurveyAspect,
  SurveyQuestionAnswer,
  CancellationPolicy,
  PartyDurationRule,
  ReservationCanceller,
  ReservationSource,
  ReservationStatus,
  WaitEstimateSource,
  WaitlistSource,
  WaitlistStatus,
  WeeklyHours,
} from '@jeiger/contracts';

@Entity({ name: 'reservation_settings' })
export class ReservationSettingsRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'boolean', default: false })
  accepting!: boolean;

  @Column({ name: 'waitlist_open', type: 'boolean', default: false })
  waitlistOpen!: boolean;

  @Column({ name: 'interval_minutes', type: 'int', nullable: true })
  intervalMinutes!: number | null;

  @Column({ name: 'min_party', type: 'int', default: 1 })
  minParty!: number;

  @Column({ name: 'max_party', type: 'int', default: 8 })
  maxParty!: number;

  @Column({ type: 'jsonb', default: () => `'[]'::jsonb` })
  durations!: PartyDurationRule[];

  @Column({ name: 'min_notice_minutes', type: 'int', nullable: true })
  minNoticeMinutes!: number | null;

  @Column({ name: 'max_days_ahead', type: 'int', nullable: true })
  maxDaysAhead!: number | null;

  @Column({ type: 'jsonb' })
  policy!: CancellationPolicy;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'reservation_shifts' })
export class ReservationShiftRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'jsonb', default: () => `'{}'::jsonb` })
  windows!: WeeklyHours;

  @Column({ name: 'interval_minutes', type: 'int', nullable: true })
  intervalMinutes!: number | null;

  @Column({ name: 'max_party', type: 'int', nullable: true })
  maxParty!: number | null;

  /** The order the business listed its shifts in; `created_at` ties within a write. */
  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'reservation_areas' })
export class ReservationAreaRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'int' })
  covers!: number;

  @Column({ name: 'min_party', type: 'int', default: 1 })
  minParty!: number;

  @Column({ name: 'max_party', type: 'int', nullable: true })
  maxParty!: number | null;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'reservation_links' })
export class ReservationLinkRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text', unique: true })
  code!: string;

  @Column({ type: 'text' })
  label!: string;

  @Column({ type: 'text' })
  source!: BookingLinkSource;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'reservations' })
export class ReservationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  code!: string;

  @Column({ type: 'text' })
  status!: ReservationStatus;

  @Column({ type: 'text' })
  source!: ReservationSource;

  @Column({ name: 'link_id', type: 'uuid', nullable: true })
  linkId!: string | null;

  @Column({ name: 'partner_key', type: 'text', nullable: true })
  partnerKey!: string | null;

  @Column({ name: 'partner_ref', type: 'text', nullable: true })
  partnerRef!: string | null;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt!: Date;

  @Column({ name: 'party_size', type: 'int' })
  partySize!: number;

  @Column({ name: 'area_id', type: 'uuid', nullable: true })
  areaId!: string | null;

  @Column({ name: 'requested_area_id', type: 'uuid', nullable: true })
  requestedAreaId!: string | null;

  @Column({ name: 'area_guaranteed', type: 'boolean', default: false })
  areaGuaranteed!: boolean;

  @Column({ name: 'guest_name', type: 'text', nullable: true })
  guestName!: string | null;

  @Column({ name: 'guest_phone_encrypted', type: 'bytea', nullable: true })
  guestPhoneEncrypted!: Buffer | null;

  @Column({ name: 'guest_phone_index', type: 'text', nullable: true })
  guestPhoneIndex!: string | null;

  @Column({ name: 'guest_email_encrypted', type: 'bytea', nullable: true })
  guestEmailEncrypted!: Buffer | null;

  @Column({ name: 'special_requests', type: 'text', nullable: true })
  specialRequests!: string | null;

  @Column({ name: 'host_note', type: 'text', nullable: true })
  hostNote!: string | null;

  /** P97b: structured requests made at a kiosk check-in (`kiosk.request_options`). */
  @Column({ name: 'guest_requests', type: 'text', array: true, default: () => `'{}'` })
  guestRequests!: string[];

  @Column({ name: 'hold_expires_at', type: 'timestamptz', nullable: true })
  holdExpiresAt!: Date | null;

  @Column({ name: 'card_method_id', type: 'uuid', nullable: true })
  cardMethodId!: string | null;

  @Column({ name: 'card_held_at', type: 'timestamptz', nullable: true })
  cardHeldAt!: Date | null;

  @Column({ type: 'jsonb' })
  policy!: CancellationPolicy;

  @Column({ name: 'fee_due_minor', type: 'int', default: 0 })
  feeDueMinor!: number;

  @Column({ name: 'fee_currency', type: 'text', nullable: true })
  feeCurrency!: string | null;

  @Column({ name: 'late_cancel', type: 'boolean', default: false })
  lateCancel!: boolean;

  @Column({ name: 'cancelled_by', type: 'text', nullable: true })
  cancelledBy!: ReservationCanceller | null;

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt!: Date | null;

  @Column({ name: 'arrived_at', type: 'timestamptz', nullable: true })
  arrivedAt!: Date | null;

  @Column({ name: 'seated_at', type: 'timestamptz', nullable: true })
  seatedAt!: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'waitlist_parties' })
export class WaitlistPartyRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  source!: WaitlistSource;

  @Column({ type: 'text', default: 'waiting' })
  status!: WaitlistStatus;

  @Column({ name: 'party_size', type: 'int' })
  partySize!: number;

  @Column({ name: 'guest_name', type: 'text' })
  guestName!: string;

  @Column({ name: 'guest_phone_encrypted', type: 'bytea', nullable: true })
  guestPhoneEncrypted!: Buffer | null;

  @Column({ name: 'guest_phone_index', type: 'text', nullable: true })
  guestPhoneIndex!: string | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  /** P97b: structured requests (`kiosk.request_options`). */
  @Column({ type: 'text', array: true, default: () => `'{}'` })
  requests!: string[];

  /** P97b: the language a kiosk party chose; its texts go in it. Null: the account's own. */
  @Column({ type: 'text', nullable: true })
  locale!: string | null;

  @Column({ name: 'quoted_wait_minutes', type: 'int', nullable: true })
  quotedWaitMinutes!: number | null;

  @Column({ name: 'quoted_source', type: 'text', nullable: true })
  quotedSource!: WaitEstimateSource | null;

  @Column({ name: 'status_token_hash', type: 'text', nullable: true, unique: true })
  statusTokenHash!: string | null;

  @Column({ name: 'joined_at', type: 'timestamptz' })
  joinedAt!: Date;

  @Column({ name: 'front_notified_at', type: 'timestamptz', nullable: true })
  frontNotifiedAt!: Date | null;

  @Column({ name: 'notified_at', type: 'timestamptz', nullable: true })
  notifiedAt!: Date | null;

  @Column({ name: 'seated_at', type: 'timestamptz', nullable: true })
  seatedAt!: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'restaurant_kiosks' })
export class RestaurantKioskRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', default: 'en' })
  locale!: string;

  /** P97b: the further languages a guest may switch this kiosk to. */
  @Column({ type: 'text', array: true, default: () => `'{}'` })
  languages!: string[];

  @Column({ name: 'token_hash', type: 'text', unique: true })
  tokenHash!: string;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;
}

/**
 * One guest experience survey per completed visit (P85d · `REV-3`; migration
 * `1789007000000-CreateGuestSurveys`).
 *
 * No contact columns: the guest is reached through the reservation's own sealed
 * phone and address, so this row never holds a second copy of a number. The
 * token is the only credential and only its SHA-256 is here.
 */
@Entity({ name: 'guest_surveys' })
export class GuestSurveyRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'reservation_id', type: 'uuid', unique: true })
  reservationId!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text', default: 'sent' })
  status!: GuestSurveyStatus;

  @Column({ name: 'token_hash', type: 'text', unique: true })
  tokenHash!: string;

  /** The survey **as it was asked** — never re-read from config for an existing row. */
  @Column({ type: 'jsonb' })
  template!: GuestSurveyTemplate;

  @CreateDateColumn({ name: 'sent_at', type: 'timestamptz' })
  sentAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true })
  answeredAt!: Date | null;

  @Column({ type: 'jsonb', default: () => `'{}'::jsonb` })
  ratings!: Partial<Record<SurveyAspect, number>>;

  @Column({ type: 'int', nullable: true })
  nps!: number | null;

  @Column({ type: 'jsonb', default: () => `'[]'::jsonb` })
  answers!: SurveyQuestionAnswer[];

  @Column({ type: 'text', nullable: true })
  comment!: string | null;

  @Column({ type: 'text', nullable: true })
  sentiment!: Sentiment | null;

  /*
   * `numeric` comes back from `pg` as a string; the store is what turns it into
   * a number, exactly as `reviews.recommendation_score` is handled.
   */
  @Column({ name: 'sentiment_score', type: 'numeric', precision: 4, scale: 3, nullable: true })
  sentimentScore!: string | null;

  @Column({ name: 'analysed_at', type: 'timestamptz', nullable: true })
  analysedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** A venue's written summary of its recent comments — one row, replaced whole. */
@Entity({ name: 'guest_survey_summaries' })
export class GuestSurveySummaryRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'window_days', type: 'int' })
  windowDays!: number;

  @Column({ type: 'int' })
  responses!: number;

  /** `null` is the shipped state: the summary prompt is unregistered. */
  @Column({ type: 'text', nullable: true })
  summary!: string | null;

  @Column({ name: 'prompt_key', type: 'text', nullable: true })
  promptKey!: string | null;

  @Column({ name: 'prompt_version', type: 'int', nullable: true })
  promptVersion!: number | null;

  @Column({ name: 'computed_at', type: 'timestamptz' })
  computedAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export const RESTAURANT_SUITE_ENTITIES = [
  ReservationSettingsRow,
  ReservationShiftRow,
  ReservationAreaRow,
  ReservationLinkRow,
  ReservationRow,
  WaitlistPartyRow,
  RestaurantKioskRow,
  GuestSurveyRow,
  GuestSurveySummaryRow,
];
