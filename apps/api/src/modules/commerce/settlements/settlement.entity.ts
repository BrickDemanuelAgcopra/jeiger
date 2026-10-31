/**
 * `settlements`, `settlement_charges` and `settlement_transitions` (P77 ·
 * `CS-8`, `PAY-3`; PDD §13; ADR-085). See `CreateSettlements1789005800000`
 * for the rules the database holds.
 *
 * Amounts are `bigint` and come back as strings; read them through
 * `minorUnits()` (the `transactions` rule). Writes are narrowed updates in
 * `SettlementStore`, never a whole-entity `save()`.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  CostShareEventType,
  CurrencyCode,
  SettlementChargePolicy,
  SettlementChargeStatus,
  SettlementCloseReason,
  SettlementHoldReason,
  SettlementPayoutStatus,
  SettlementStatus,
  SettlementTransitionActor,
  SettlementTransitionSubject,
} from '@jeiger/contracts';

/** The two streams a settlement charge earns under. */
export type SettlementStream = 'commission_costshare' | 'commission_rps';

@Entity({ name: 'settlements' })
export class SettlementRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'event_type', type: 'text' })
  eventType!: CostShareEventType;

  @Column({ name: 'organizer_user_id', type: 'uuid', nullable: true })
  organizerUserId!: string | null;

  @Column({ name: 'venue_business_id', type: 'uuid', nullable: true })
  venueBusinessId!: string | null;

  /**
   * TASK-222 (PRD §12 q1341, q1342): the organizer, when a venueless Meetup
   * pays them. At most one of this and `venueBusinessId` (a CHECK).
   */
  @Column({ name: 'payee_user_id', type: 'uuid', nullable: true })
  payeeUserId!: string | null;

  /** The venue's country: where the fees and the consumer-law rules resolve. */
  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  @Column({ name: 'total_amount', type: 'bigint' })
  totalAmount!: string;

  @Column({ name: 'deposit_amount', type: 'bigint', default: 0 })
  depositAmount!: string;

  /** What a cancellation kept for the venue (its deposit). */
  @Column({ name: 'retained_amount', type: 'bigint', default: 0 })
  retainedAmount!: string;

  @Column({ type: 'text' })
  stream!: SettlementStream;

  @Column({ name: 'decided_by_rps', type: 'boolean', default: false })
  decidedByRps!: boolean;

  @Column({ name: 'charge_policy', type: 'text' })
  chargePolicy!: SettlementChargePolicy;

  @Column({ name: 'confirmed_at', type: 'timestamptz' })
  confirmedAt!: Date;

  @Column({ name: 'event_starts_at', type: 'timestamptz', nullable: true })
  eventStartsAt!: Date | null;

  @Column({ name: 'event_ends_at', type: 'timestamptz', nullable: true })
  eventEndsAt!: Date | null;

  @Column({ name: 'charge_due_at', type: 'timestamptz' })
  chargeDueAt!: Date;

  @Column({ name: 'payout_due_at', type: 'timestamptz' })
  payoutDueAt!: Date;

  @Column({ type: 'text' })
  status!: SettlementStatus;

  @Column({ name: 'hold_reason', type: 'text', nullable: true })
  holdReason!: SettlementHoldReason | null;

  /** Where a release returns to. Present exactly while `on_hold`. */
  @Column({ name: 'held_from', type: 'text', nullable: true })
  heldFrom!: SettlementStatus | null;

  @Column({ name: 'close_reason', type: 'text', nullable: true })
  closeReason!: SettlementCloseReason | null;

  @Column({ name: 'payout_status', type: 'text', default: 'none' })
  payoutStatus!: SettlementPayoutStatus;

  @Column({ name: 'payout_transaction_id', type: 'uuid', nullable: true })
  payoutTransactionId!: string | null;

  @Column({ name: 'paid_out_at', type: 'timestamptz', nullable: true })
  paidOutAt!: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'settlement_charges' })
export class SettlementChargeRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'settlement_id', type: 'uuid' })
  settlementId!: string;

  @Column({ type: 'text' })
  party!: 'organizer' | 'participant';

  @Column({ name: 'participant_id', type: 'uuid', nullable: true })
  participantId!: string | null;

  @Column({ name: 'payer_user_id', type: 'uuid', nullable: true })
  payerUserId!: string | null;

  @Column({ name: 'share_pct', type: 'smallint' })
  sharePct!: number;

  @Column({ type: 'bigint' })
  amount!: string;

  @Column({ name: 'fee_amount', type: 'bigint', default: 0 })
  feeAmount!: string;

  @Column({ name: 'fee_schedule_id', type: 'uuid', nullable: true })
  feeScheduleId!: string | null;

  @Column({ name: 'refunded_amount', type: 'bigint', default: 0 })
  refundedAmount!: string;

  @Column({ type: 'text' })
  status!: SettlementChargeStatus;

  /** The current PaymentIntent's ledger row. */
  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ name: 'last_failure_code', type: 'text', nullable: true })
  lastFailureCode!: string | null;

  @Column({ name: 'next_retry_at', type: 'timestamptz', nullable: true })
  nextRetryAt!: Date | null;

  @Column({ name: 'asked_at', type: 'timestamptz', nullable: true })
  askedAt!: Date | null;

  @Column({ name: 'pay_by', type: 'timestamptz', nullable: true })
  payBy!: Date | null;

  @Column({ name: 'reminders_sent', type: 'int', default: 0 })
  remindersSent!: number;

  /** When the next reminder is due; `null` when none is left before `pay_by`. */
  @Column({ name: 'next_reminder_at', type: 'timestamptz', nullable: true })
  nextReminderAt!: Date | null;

  @Column({ name: 'pay_token_hash', type: 'text', nullable: true })
  payTokenHash!: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'settlement_transitions' })
export class SettlementTransitionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'settlement_id', type: 'uuid' })
  settlementId!: string;

  @Column({ name: 'charge_id', type: 'uuid', nullable: true })
  chargeId!: string | null;

  @Column({ type: 'text' })
  subject!: SettlementTransitionSubject;

  @Column({ name: 'from_status', type: 'text', nullable: true })
  fromStatus!: string | null;

  @Column({ name: 'to_status', type: 'text' })
  toStatus!: string;

  @Column({ name: 'actor_type', type: 'text' })
  actorType!: SettlementTransitionActor;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text' })
  reason!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  at!: Date;
}

export const SETTLEMENT_ENTITIES = [SettlementRow, SettlementChargeRow, SettlementTransitionRow];

/** Whom a settlement pays: its venue, or the organizer of a venueless Meetup (TASK-222). */
export interface SettlementPayee {
  readonly ownerType: 'business' | 'user';
  readonly id: string;
}

export function settlementPayee(
  settlement: Pick<SettlementRow, 'venueBusinessId' | 'payeeUserId'>,
): SettlementPayee | null {
  if (settlement.venueBusinessId !== null) {
    return { ownerType: 'business', id: settlement.venueBusinessId };
  }
  // `?? null`: a row read before the column existed, or a hand-built one, has none.
  const organizer = settlement.payeeUserId ?? null;
  return organizer === null ? null : { ownerType: 'user', id: organizer };
}
