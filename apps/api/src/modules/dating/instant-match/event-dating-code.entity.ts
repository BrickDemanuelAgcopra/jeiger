/**
 * `event_dating_codes` (P87c · `EVT-10`). The migration
 * `InstantMatchAtEvents1789007500000` carries the argument; this is the
 * mapping.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'event_dating_codes' })
@Index('event_dating_codes_owner_key', ['eventId', 'userId'], { unique: true })
export class EventDatingCodeRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** Whose code this is — the person showing it. */
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** SHA-256 hex of the code. The code itself is never stored. */
  @Column({ name: 'token_hash', type: 'text', unique: true })
  tokenHash!: string;

  @Column({ name: 'issued_at', type: 'timestamptz' })
  issuedAt!: Date;

  /** Set by the scan that spent it; a code is single-use. */
  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt!: Date | null;

  /** Who scanned it. Never the owner — a CHECK says so. */
  @Column({ name: 'used_by', type: 'uuid', nullable: true })
  usedBy!: string | null;

  /** The match the scan answered, so a re-presented code answers it again. */
  @Column({ name: 'match_id', type: 'uuid', nullable: true })
  matchId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
