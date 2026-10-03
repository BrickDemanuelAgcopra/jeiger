/**
 * The four `RSVP-5` fundraising tables — P103b · TASK-103b (ADR-151).
 *
 * `bigint` money arrives from the driver as a **string**; read it through
 * `minorUnits()` (`ticket.store.ts`'s helper). Statuses are `text` typed by a
 * contracts union and enforced by a CHECK. No foreign key reaches `events` or
 * `users`, for the reason `CreateVenueBookings` gives: a module does not
 * constrain another module's table.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  DonationStatus,
  FundraisingCampaignStatus,
  FundraisingPayoutStatus,
  FundraisingTransitionActor,
  FundraisingTransitionSubject,
  PledgeStatus,
} from '@jeiger/contracts';

/** One per `fundraising` event: the goal, the deadline, and the one payout. */
@Entity({ name: 'event_fundraising_campaigns' })
export class FundraisingCampaignRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ type: 'text', default: 'active' })
  status!: FundraisingCampaignStatus;

  @Column({ name: 'goal_minor', type: 'bigint' })
  goalMinor!: string;

  /** Fixed once anybody has given (q1041): a campaign's money is one currency. */
  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ type: 'timestamptz' })
  deadline!: Date;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @Column({ name: 'payout_status', type: 'text', default: 'none' })
  payoutStatus!: FundraisingPayoutStatus;

  /** Set when the campaign closes: `fundraising.payout_delay_hours` later. */
  @Column({ name: 'payout_due_at', type: 'timestamptz', nullable: true })
  payoutDueAt!: Date | null;

  @Column({ name: 'payout_transaction_id', type: 'uuid', nullable: true })
  payoutTransactionId!: string | null;

  @Column({ name: 'payout_amount_minor', type: 'bigint', nullable: true })
  payoutAmountMinor!: string | null;

  @Column({ name: 'paid_out_at', type: 'timestamptz', nullable: true })
  paidOutAt!: Date | null;

  @Column({ name: 'payout_failure_reason', type: 'text', nullable: true })
  payoutFailureReason!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** One card payment to a campaign. */
@Entity({ name: 'event_donations' })
export class DonationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'campaign_id', type: 'uuid' })
  campaignId!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** Null once the donor's account is erased; the financial record stays. */
  @Column({ name: 'donor_user_id', type: 'uuid', nullable: true })
  donorUserId!: string | null;

  /** The event's organizer when the gift was made: who it is for. */
  @Column({ name: 'payee_user_id', type: 'uuid', nullable: true })
  payeeUserId!: string | null;

  @Column({ type: 'text', default: 'pending' })
  status!: DonationStatus;

  /** Hidden from the donor list and the organizer (q1036). */
  @Column({ type: 'boolean', default: false })
  anonymous!: boolean;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  /** The gift — the organizer's money. */
  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  /** The `donation_fee` — JEIGER's. */
  @Column({ name: 'fee_minor', type: 'bigint', default: 0 })
  feeMinor!: string;

  @Column({ name: 'total_minor', type: 'bigint' })
  totalMinor!: string;

  @Column({ name: 'fee_schedule_id', type: 'uuid', nullable: true })
  feeScheduleId!: string | null;

  @Column({ name: 'fee_exempt', type: 'boolean', default: false })
  feeExempt!: boolean;

  /** The ledger row of the one payment. A second try is a second donation. */
  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ name: 'refunded_minor', type: 'bigint', default: 0 })
  refundedMinor!: string;

  @Column({ name: 'refund_transaction_id', type: 'uuid', nullable: true })
  refundTransactionId!: string | null;

  /**
   * A refund is being asked of Stripe. The payout is not claimed while any
   * donation says so — the campaign-level twin of dues' cleared due instant.
   */
  @Column({ name: 'refund_requested_at', type: 'timestamptz', nullable: true })
  refundRequestedAt!: Date | null;

  /** The donor's own open pledge this donation keeps. */
  @Column({ name: 'pledge_id', type: 'uuid', nullable: true })
  pledgeId!: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** A promise to give. No card and no money (q1037). */
@Entity({ name: 'event_pledges' })
export class PledgeRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'campaign_id', type: 'uuid' })
  campaignId!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'pledger_user_id', type: 'uuid', nullable: true })
  pledgerUserId!: string | null;

  @Column({ type: 'text', default: 'open' })
  status!: PledgeStatus;

  @Column({ type: 'boolean', default: false })
  anonymous!: boolean;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  /** When the reminder before the deadline is due; null when none will be sent. */
  @Column({ name: 'remind_at', type: 'timestamptz', nullable: true })
  remindAt!: Date | null;

  @Column({ name: 'reminded_at', type: 'timestamptz', nullable: true })
  remindedAt!: Date | null;

  @Column({ name: 'fulfilled_donation_id', type: 'uuid', nullable: true })
  fulfilledDonationId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * Append-only, enforced by database triggers: the only UPDATE the log accepts
 * is one that NULLs `actor_id`, which is what an `AUTH-6` erasure needs.
 */
@Entity({ name: 'event_fundraising_transitions' })
export class FundraisingTransitionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'campaign_id', type: 'uuid' })
  campaignId!: string;

  @Column({ name: 'donation_id', type: 'uuid', nullable: true })
  donationId!: string | null;

  @Column({ name: 'pledge_id', type: 'uuid', nullable: true })
  pledgeId!: string | null;

  @Column({ type: 'text' })
  subject!: FundraisingTransitionSubject;

  @Column({ name: 'from_status', type: 'text' })
  fromStatus!: string;

  @Column({ name: 'to_status', type: 'text' })
  toStatus!: string;

  @Column({ name: 'actor_type', type: 'text' })
  actorType!: FundraisingTransitionActor;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text' })
  reason!: string;

  @CreateDateColumn({ name: 'at', type: 'timestamptz' })
  at!: Date;
}

export const FUNDRAISING_ENTITIES = [
  FundraisingCampaignRow,
  DonationRow,
  PledgeRow,
  FundraisingTransitionRow,
];
