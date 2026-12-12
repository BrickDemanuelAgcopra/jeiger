/**
 * `venue_booking_payments` — the organizer's prepayment for courts, TASK-241d
 * (`EVT-22`, PRD §12 q1348, ADR-180 §5). Terms fixed when it opens.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  VenueBookingPaymentStatus,
  VenueCancellationPolicy,
  VenuePaymentRail,
  VenueProofOutcome,
} from '@jeiger/contracts';

@Entity({ name: 'venue_booking_payments' })
export class VenueBookingPaymentRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'booking_id', type: 'uuid' })
  bookingId!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  /** The organizer; null once their account is erased. */
  @Column({ name: 'payer_user_id', type: 'uuid', nullable: true })
  payerUserId!: string | null;

  @Column({ type: 'text', default: 'due' })
  status!: VenueBookingPaymentStatus;

  @Column({ type: 'smallint' })
  units!: number;

  @Column({ name: 'duration_min', type: 'int' })
  durationMin!: number;

  /** bigint columns arrive as strings; read with `Number()`. */
  @Column({ name: 'unit_price_minor', type: 'bigint' })
  unitPriceMinor!: string | number;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string | number;

  @Column({ name: 'fee_minor', type: 'bigint', default: 0 })
  feeMinor!: string | number;

  @Column({ name: 'fee_schedule_id', type: 'uuid', nullable: true })
  feeScheduleId!: string | null;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ name: 'cancel_cutoff_hours', type: 'smallint', nullable: true })
  cancelCutoffHours!: number | null;

  /** TASK-279 (q1497): the offer's policy, copied when the payment opened. */
  @Column({ name: 'cancellation_policy', type: 'text', default: 'cutoff' })
  cancellationPolicy!: VenueCancellationPolicy;

  @Column({ name: 'slot_start', type: 'timestamptz' })
  slotStart!: Date;

  @Column({ name: 'slot_end', type: 'timestamptz' })
  slotEnd!: Date;

  @Column({ name: 'due_at', type: 'timestamptz' })
  dueAt!: Date;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ name: 'refund_transaction_id', type: 'uuid', nullable: true })
  refundTransactionId!: string | null;

  @Column({ name: 'payout_transaction_id', type: 'uuid', nullable: true })
  payoutTransactionId!: string | null;

  @Column({ name: 'paid_out_at', type: 'timestamptz', nullable: true })
  paidOutAt!: Date | null;

  /** TASK-282 (`EVT-26`): `card` (Stripe) or `manual_qr` (the venue's QR, confirmed by the venue). */
  @Column({ type: 'text', default: 'card' })
  rail!: VenuePaymentRail;

  @Column({ name: 'proof_reference', type: 'text', nullable: true })
  proofReference!: string | null;

  /** The reference as compared — unique across JEIGER. */
  @Column({ name: 'proof_reference_key', type: 'text', nullable: true })
  proofReferenceKey!: string | null;

  @Column({
    name: 'proof_amount_minor',
    type: 'bigint',
    nullable: true,
    transformer: {
      to: (value: number | null | undefined) => value,
      from: (value: string | null) => (value === null ? null : Number(value)),
    },
  })
  proofAmountMinor!: number | null;

  @Column({ name: 'proof_media_id', type: 'uuid', nullable: true })
  proofMediaId!: string | null;

  @Column({ name: 'proof_submitted_at', type: 'timestamptz', nullable: true })
  proofSubmittedAt!: Date | null;

  @Column({ name: 'confirm_by', type: 'timestamptz', nullable: true })
  confirmBy!: Date | null;

  @Column({ name: 'proof_outcome', type: 'text', nullable: true })
  proofOutcome!: VenueProofOutcome | null;

  @Column({ name: 'proof_decided_at', type: 'timestamptz', nullable: true })
  proofDecidedAt!: Date | null;

  @Column({ name: 'proof_decided_by', type: 'uuid', nullable: true })
  proofDecidedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
