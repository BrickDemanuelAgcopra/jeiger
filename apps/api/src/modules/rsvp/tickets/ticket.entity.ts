/**
 * The six `RSVP-4` tables — P86b · TASK-086b (ADR-104).
 *
 * `bigint` money arrives from the driver as a **string**; read it through
 * `minorUnits()` (`modules/commerce/entities/transaction.entity.ts`'s helper is
 * commerce's; this module has its own in `ticket.store.ts`, because a store may
 * not import another module's file). Statuses are `text` typed by a contracts
 * union and enforced by a CHECK, never a PostgreSQL enum.
 *
 * No foreign key reaches `events`, `users` or `businesses`, for the reason
 * `CreateVenueBookings` gives.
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
  CouponKind,
  TicketOrderStatus,
  TicketOrderTransitionActor,
  TicketPayoutStatus,
  TicketTierStatus,
} from '@jeiger/contracts';

@Entity({ name: 'event_ticket_tiers' })
export class TicketTierRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /** The event's, copied so a tier is priceable without reading `events`. */
  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ name: 'price_minor', type: 'bigint' })
  priceMinor!: string;

  @Column({ name: 'early_bird_price_minor', type: 'bigint', nullable: true })
  earlyBirdPriceMinor!: string | null;

  @Column({ name: 'early_bird_until', type: 'timestamptz', nullable: true })
  earlyBirdUntil!: Date | null;

  /** How many this tier may sell. Null is "whatever the event's capacity allows". */
  @Column({ type: 'int', nullable: true })
  quantity!: number | null;

  @Column({ name: 'max_per_order', type: 'int', default: 10 })
  maxPerOrder!: number;

  @Column({ name: 'sales_start_at', type: 'timestamptz', nullable: true })
  salesStartAt!: Date | null;

  @Column({ name: 'sales_end_at', type: 'timestamptz', nullable: true })
  salesEndAt!: Date | null;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'text', default: 'draft' })
  status!: TicketTierStatus;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'event_ticket_promo_codes' })
export class TicketPromoRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** Upper-cased on write, so `save10` and `SAVE10` are one promotion. */
  @Column({ type: 'text' })
  code!: string;

  @Column({ type: 'text' })
  kind!: CouponKind;

  /** Basis points for `pct`, minor units for `fixed` — the `fees.ts` rule. */
  @Column({ type: 'int' })
  value!: number;

  @Column({ name: 'max_redemptions', type: 'int', nullable: true })
  maxRedemptions!: number | null;

  @Column({ name: 'max_per_user', type: 'int', default: 1 })
  maxPerUser!: number;

  /**
   * Settled redemptions. Recomputed under the event lock whenever an order
   * moves, never incremented from two places (the P64 rule).
   */
  @Column({ name: 'redeemed_count', type: 'int', default: 0 })
  redeemedCount!: number;

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt!: Date | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  /** Empty means every tier on the event. */
  @Column({ name: 'tier_ids_json', type: 'jsonb' })
  tierIds!: string[];

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'event_ticket_orders' })
export class TicketOrderRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** Null once the buyer's account is erased; the financial record stays. */
  @Column({ name: 'buyer_user_id', type: 'uuid', nullable: true })
  buyerUserId!: string | null;

  @Column({ type: 'text', default: 'pending' })
  status!: TicketOrderStatus;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  /** The buyer's request country, for the fee that was resolved. */
  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  @Column({ type: 'int' })
  quantity!: number;

  @Column({ name: 'subtotal_minor', type: 'bigint' })
  subtotalMinor!: string;

  @Column({ name: 'discount_minor', type: 'bigint', default: 0 })
  discountMinor!: string;

  @Column({ name: 'service_fee_minor', type: 'bigint', default: 0 })
  serviceFeeMinor!: string;

  @Column({ name: 'total_minor', type: 'bigint' })
  totalMinor!: string;

  @Column({ name: 'refunded_minor', type: 'bigint', default: 0 })
  refundedMinor!: string;

  /** Whether `fee.exempt` waived the service fee. Stored, so the price is explainable. */
  @Column({ name: 'fee_exempt', type: 'boolean', default: false })
  feeExempt!: boolean;

  @Column({ name: 'fee_schedule_id', type: 'uuid', nullable: true })
  feeScheduleId!: string | null;

  @Column({ name: 'promo_code_id', type: 'uuid', nullable: true })
  promoCodeId!: string | null;

  /** The code as typed, kept so a deleted promotion still explains a price. */
  @Column({ name: 'promo_code', type: 'text', nullable: true })
  promoCode!: string | null;

  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ name: 'refund_transaction_id', type: 'uuid', nullable: true })
  refundTransactionId!: string | null;

  /**
   * When an unpaid order stops holding its places. Compared against the
   * caller's own `now`, so the hold lapses by being read and the sweep is
   * bookkeeping (ADR-103 §2's rule, ADR-104 §2).
   */
  @Column({ name: 'hold_expires_at', type: 'timestamptz', nullable: true })
  holdExpiresAt!: Date | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'event_ticket_order_lines' })
export class TicketOrderLineRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'order_id', type: 'uuid' })
  orderId!: string;

  @Column({ name: 'tier_id', type: 'uuid' })
  tierId!: string;

  /** The tier's name when it was bought — a receipt does not change under somebody. */
  @Column({ name: 'tier_name', type: 'text' })
  tierName!: string;

  @Column({ type: 'int' })
  quantity!: number;

  @Column({ name: 'unit_price_minor', type: 'bigint' })
  unitPriceMinor!: string;

  @Column({ name: 'early_bird', type: 'boolean', default: false })
  earlyBird!: boolean;

  @Column({ name: 'line_minor', type: 'bigint' })
  lineMinor!: string;
}

/**
 * Append-only, enforced by database triggers: the only UPDATE the log accepts
 * is one that NULLs `actor_id`, which is what an `AUTH-6` erasure needs.
 */
@Entity({ name: 'event_ticket_order_transitions' })
export class TicketOrderTransitionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'order_id', type: 'uuid' })
  orderId!: string;

  @Column({ name: 'from_status', type: 'text' })
  fromStatus!: TicketOrderStatus;

  @Column({ name: 'to_status', type: 'text' })
  toStatus!: TicketOrderStatus;

  @Column({ name: 'actor_type', type: 'text' })
  actorType!: TicketOrderTransitionActor;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text' })
  reason!: string;

  @CreateDateColumn({ name: 'at', type: 'timestamptz' })
  at!: Date;
}

/**
 * One row per event, not one per order: an organizer is paid once for
 * everything that settled, after the event.
 */
@Entity({ name: 'event_ticket_payouts' })
export class TicketPayoutRow {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  @Column({ name: 'organizer_user_id', type: 'uuid', nullable: true })
  organizerUserId!: string | null;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  @Column({ type: 'text', default: 'none' })
  status!: TicketPayoutStatus;

  /** Fixed when the transfer is recorded, not before. */
  @Column({ name: 'amount_minor', type: 'bigint', default: 0 })
  amountMinor!: string;

  @Column({ name: 'payout_due_at', type: 'timestamptz' })
  payoutDueAt!: Date;

  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ name: 'paid_out_at', type: 'timestamptz', nullable: true })
  paidOutAt!: Date | null;

  @Column({ name: 'failure_reason', type: 'text', nullable: true })
  failureReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export const TICKET_ENTITIES = [
  TicketTierRow,
  TicketPromoRow,
  TicketOrderRow,
  TicketOrderLineRow,
  TicketOrderTransitionRow,
  TicketPayoutRow,
];
