/**
 * `gifts` and `gift_transitions` (P76 · `HOME-5`; PDD §5.2; ADR-084). See
 * `CreateGifts1789005700000` for the rules the database holds.
 *
 * Amounts are `bigint` and come back as strings; read them through
 * `minorUnits()` (the `transactions` rule). The sealed contact columns are
 * never selected by a presenter: a sender's list shows a mask computed at
 * read time from the opened value, and nothing else opens them.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  CurrencyCode,
  GiftPayoutStatus,
  GiftRecipientKind,
  GiftStatus,
  GiftTransitionActor,
} from '@jeiger/contracts';

@Entity({ name: 'gifts' })
export class GiftRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'product_id', type: 'uuid' })
  productId!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ name: 'product_name', type: 'text' })
  productName!: string;

  @Column({ name: 'business_name', type: 'text' })
  businessName!: string;

  @Column({ name: 'sender_id', type: 'uuid', nullable: true })
  senderId!: string | null;

  @Column({ name: 'recipient_kind', type: 'text' })
  recipientKind!: GiftRecipientKind;

  @Column({ name: 'recipient_user_id', type: 'uuid', nullable: true })
  recipientUserId!: string | null;

  @Column({ name: 'recipient_email_encrypted', type: 'bytea', nullable: true, select: false })
  recipientEmailEncrypted!: Buffer | null;

  @Column({ name: 'recipient_email_index', type: 'text', nullable: true, select: false })
  recipientEmailIndex!: string | null;

  @Column({ name: 'recipient_phone_encrypted', type: 'bytea', nullable: true, select: false })
  recipientPhoneEncrypted!: Buffer | null;

  @Column({ name: 'recipient_phone_index', type: 'text', nullable: true, select: false })
  recipientPhoneIndex!: string | null;

  @Column({ name: 'collection_id', type: 'uuid', nullable: true })
  collectionId!: string | null;

  @Column({ name: 'collection_item_id', type: 'uuid', nullable: true })
  collectionItemId!: string | null;

  @Column({ type: 'char', length: 3 })
  currency!: CurrencyCode;

  @Column({ type: 'char', length: 2, nullable: true })
  region!: string | null;

  @Column({ name: 'price_amount', type: 'bigint' })
  priceAmount!: string;

  @Column({ name: 'gift_fee_amount', type: 'bigint', default: 0 })
  giftFeeAmount!: string;

  @Column({ name: 'commission_amount', type: 'bigint', default: 0 })
  commissionAmount!: string;

  @Column({ name: 'commission_fee_schedule_id', type: 'uuid', nullable: true })
  commissionFeeScheduleId!: string | null;

  @Column({ name: 'breakage_amount', type: 'bigint', default: 0 })
  breakageAmount!: string;

  @Column({ type: 'text', default: 'pending' })
  status!: GiftStatus;

  @Column({ name: 'payout_status', type: 'text', default: 'none' })
  payoutStatus!: GiftPayoutStatus;

  @Column({ name: 'redeem_code_hash', type: 'text', nullable: true, select: false })
  redeemCodeHash!: string | null;

  @Column({ name: 'code_issued_at', type: 'timestamptz', nullable: true })
  codeIssuedAt!: Date | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ name: 'payout_transaction_id', type: 'uuid', nullable: true })
  payoutTransactionId!: string | null;

  @Column({ name: 'refund_transaction_id', type: 'uuid', nullable: true })
  refundTransactionId!: string | null;

  @Column({ name: 'activated_at', type: 'timestamptz', nullable: true })
  activatedAt!: Date | null;

  @Column({ name: 'redeemed_at', type: 'timestamptz', nullable: true })
  redeemedAt!: Date | null;

  @Column({ name: 'redeemed_by', type: 'uuid', nullable: true })
  redeemedBy!: string | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'gift_transitions' })
export class GiftTransitionRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'gift_id', type: 'uuid' })
  giftId!: string;

  @Column({ name: 'from_status', type: 'text', nullable: true })
  fromStatus!: GiftStatus | null;

  @Column({ name: 'to_status', type: 'text' })
  toStatus!: GiftStatus;

  @Column({ name: 'actor_type', type: 'text' })
  actorType!: GiftTransitionActor;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  at!: Date;
}

export const GIFT_ENTITIES = [GiftRow, GiftTransitionRow];
