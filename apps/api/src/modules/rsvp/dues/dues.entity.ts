/**
 * The four `RSVP-5` dues tables — P103a · TASK-103a (ADR-150).
 *
 * `bigint` money arrives from the driver as a **string**; read it through
 * `minorUnits()` (`ticket.store.ts`'s helper, this module's own). Statuses are
 * `text` typed by a contracts union and enforced by a CHECK, never a PostgreSQL
 * enum. No foreign key reaches `groups` or `users`, for the reason
 * `CreateVenueBookings` gives: a module does not constrain another module's
 * table.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  DuesChargeStatus,
  DuesInterval,
  DuesPayoutStatus,
  DuesTransitionActor,
  DuesTransitionSubject,
  GroupDuesPlanStatus,
  MemberDuesStatus,
} from '@jeiger/contracts';

/** One per group: what membership costs. */
@Entity({ name: 'group_dues_plans' })
export class GroupDuesPlanRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ type: 'text', default: 'active' })
  status!: GroupDuesPlanStatus;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ type: 'text' })
  interval!: DuesInterval;

  @Column({ name: 'trial_days', type: 'int', default: 0 })
  trialDays!: number;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** One per group and member: where that person's dues stand. */
@Entity({ name: 'member_dues' })
export class MemberDuesRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  /** Null once the member's account is erased; the financial record stays. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  status!: MemberDuesStatus;

  /** The plan's, copied when the cycle began; a later currency change cannot move it. */
  @Column({ type: 'char', length: 3 })
  currency!: string;

  /** The interval the current cycle runs on. A plan change applies from the next renewal. */
  @Column({ type: 'text' })
  interval!: DuesInterval;

  /** The member's request country when they joined: the fee's region off-session. */
  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  /**
   * Whether `fee.exempt` waived the fee, asked while the member was there
   * (subscribe, pay). Renewals have nobody to ask, so they read it (q1028).
   */
  @Column({ name: 'fee_exempt', type: 'boolean', default: false })
  feeExempt!: boolean;

  /** The day of the month periods end on, so a 31st does not drift (`duesPeriodEnd`). */
  @Column({ name: 'anchor_day', type: 'int' })
  anchorDay!: number;

  @Column({ name: 'current_period_start', type: 'timestamptz', nullable: true })
  currentPeriodStart!: Date | null;

  /** Paid (or waived, or trialled) through this instant. */
  @Column({ name: 'current_period_end', type: 'timestamptz', nullable: true })
  currentPeriodEnd!: Date | null;

  /** When the next renewal falls due. Null when nothing is scheduled. */
  @Column({ name: 'next_charge_at', type: 'timestamptz', nullable: true })
  nextChargeAt!: Date | null;

  @Column({ name: 'next_reminder_at', type: 'timestamptz', nullable: true })
  nextReminderAt!: Date | null;

  /** A trial is offered once per member per group, ever. */
  @Column({ name: 'trial_used', type: 'boolean', default: false })
  trialUsed!: boolean;

  @Column({ name: 'trial_ends_at', type: 'timestamptz', nullable: true })
  trialEndsAt!: Date | null;

  @Column({ name: 'cancel_at_period_end', type: 'boolean', default: false })
  cancelAtPeriodEnd!: boolean;

  /** An organizer waived the next period before it was charged. */
  @Column({ name: 'waive_next_period', type: 'boolean', default: false })
  waiveNextPeriod!: boolean;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** One per billed period. `UNIQUE (dues_id, period_start)` charges a period once. */
@Entity({ name: 'member_dues_charges' })
export class DuesChargeRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'dues_id', type: 'uuid' })
  duesId!: string;

  @Column({ name: 'group_id', type: 'uuid' })
  groupId!: string;

  @Column({ name: 'payer_user_id', type: 'uuid', nullable: true })
  payerUserId!: string | null;

  /** The group's primary organizer when the period was billed: who is paid it. */
  @Column({ name: 'payee_user_id', type: 'uuid', nullable: true })
  payeeUserId!: string | null;

  @Column({ type: 'text', default: 'open' })
  status!: DuesChargeStatus;

  @Column({ name: 'period_start', type: 'timestamptz' })
  periodStart!: Date;

  @Column({ name: 'period_end', type: 'timestamptz' })
  periodEnd!: Date;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  /** The dues — the organizer's money. */
  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  /** The `dues_fee` — JEIGER's. */
  @Column({ name: 'fee_minor', type: 'bigint', default: 0 })
  feeMinor!: string;

  @Column({ name: 'total_minor', type: 'bigint' })
  totalMinor!: string;

  @Column({ name: 'fee_schedule_id', type: 'uuid', nullable: true })
  feeScheduleId!: string | null;

  @Column({ name: 'fee_exempt', type: 'boolean', default: false })
  feeExempt!: boolean;

  /** Attempts made at collecting it, failed or not. */
  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ name: 'last_attempt_at', type: 'timestamptz', nullable: true })
  lastAttemptAt!: Date | null;

  /** When a declined card is tried again; null when no retry is scheduled. */
  @Column({ name: 'next_retry_at', type: 'timestamptz', nullable: true })
  nextRetryAt!: Date | null;

  /** The latest attempt's ledger row — a retry is a new row (the P77 rule). */
  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  /** The ledger row whose money paid it. */
  @Column({ name: 'paid_transaction_id', type: 'uuid', nullable: true })
  paidTransactionId!: string | null;

  @Column({ name: 'refunded_minor', type: 'bigint', default: 0 })
  refundedMinor!: string;

  @Column({ name: 'refund_transaction_id', type: 'uuid', nullable: true })
  refundTransactionId!: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @Column({ name: 'waived_by', type: 'uuid', nullable: true })
  waivedBy!: string | null;

  @Column({ name: 'waive_note', type: 'text', nullable: true })
  waiveNote!: string | null;

  @Column({ name: 'payout_status', type: 'text', default: 'none' })
  payoutStatus!: DuesPayoutStatus;

  @Column({ name: 'payout_due_at', type: 'timestamptz', nullable: true })
  payoutDueAt!: Date | null;

  @Column({ name: 'payout_transaction_id', type: 'uuid', nullable: true })
  payoutTransactionId!: string | null;

  @Column({ name: 'paid_out_at', type: 'timestamptz', nullable: true })
  paidOutAt!: Date | null;

  @Column({ name: 'payout_failure_reason', type: 'text', nullable: true })
  payoutFailureReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * Append-only, enforced by database triggers: the only UPDATE the log accepts
 * is one that NULLs `actor_id`, which is what an `AUTH-6` erasure needs.
 */
@Entity({ name: 'member_dues_transitions' })
export class DuesTransitionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'dues_id', type: 'uuid' })
  duesId!: string;

  @Column({ name: 'charge_id', type: 'uuid', nullable: true })
  chargeId!: string | null;

  @Column({ type: 'text' })
  subject!: DuesTransitionSubject;

  @Column({ name: 'from_status', type: 'text' })
  fromStatus!: string;

  @Column({ name: 'to_status', type: 'text' })
  toStatus!: string;

  @Column({ name: 'actor_type', type: 'text' })
  actorType!: DuesTransitionActor;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text' })
  reason!: string;

  @CreateDateColumn({ name: 'at', type: 'timestamptz' })
  at!: Date;
}

export const DUES_ENTITIES = [GroupDuesPlanRow, MemberDuesRow, DuesChargeRow, DuesTransitionRow];
