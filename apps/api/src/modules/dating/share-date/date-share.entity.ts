/**
 * `date_shares` and `date_share_contacts` (P69 · `DATE-6`). The migration
 * `CreateDateShares1789004700000` carries the argument; this is the mapping.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'date_shares' })
export class DateShareRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** The dater who minted the link. */
  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  /** SHA-256 hex of the token. The token itself is never stored. */
  @Column({ name: 'token_hash', type: 'text' })
  tokenHash!: string;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ name: 'revoked_by', type: 'uuid', nullable: true })
  revokedBy!: string | null;

  /** True when the Share Date manager revoked it rather than its owner. */
  @Column({ name: 'revoked_by_admin', type: 'boolean', default: false })
  revokedByAdmin!: boolean;

  @Column({ name: 'revoke_reason', type: 'text', nullable: true })
  revokeReason!: string | null;

  @Column({ name: 'view_count', type: 'integer', default: 0 })
  viewCount!: number;

  @Column({ name: 'last_viewed_at', type: 'timestamptz', nullable: true })
  lastViewedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'date_share_contacts' })
export class DateShareContactRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'share_id', type: 'uuid' })
  shareId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ name: 'email_encrypted', type: 'bytea', nullable: true })
  emailEncrypted!: Buffer | null;

  @Column({ name: 'email_index', type: 'text', nullable: true })
  emailIndex!: string | null;

  @Column({ name: 'phone_encrypted', type: 'bytea', nullable: true })
  phoneEncrypted!: Buffer | null;

  @Column({ name: 'phone_index', type: 'text', nullable: true })
  phoneIndex!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const DATE_SHARE_ENTITIES = [DateShareRow, DateShareContactRow];
