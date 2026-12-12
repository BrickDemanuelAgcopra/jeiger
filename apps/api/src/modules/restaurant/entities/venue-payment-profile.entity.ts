/**
 * A venue's payment profile for the manual QR rail — TASK-282 (`EVT-26`,
 * `BIZ-11`; PRD §12 q1494). One row per business.
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { VenuePaymentWallet } from '@jeiger/contracts';

@Entity({ name: 'venue_payment_profiles' })
export class VenuePaymentProfileRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @Column({ type: 'boolean', default: false })
  active!: boolean;

  /** A `venue_payment` media item owned by the business. */
  @Column({ name: 'qr_media_id', type: 'uuid', nullable: true })
  qrMediaId!: string | null;

  @Column({ name: 'account_name', type: 'text' })
  accountName!: string;

  @Column({ type: 'text' })
  wallet!: VenuePaymentWallet;

  @Column({ type: 'text', nullable: true })
  instructions!: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
