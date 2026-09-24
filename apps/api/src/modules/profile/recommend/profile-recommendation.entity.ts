/**
 * `profile_recommendations` (P87d · `PROF-6`). The migration
 * `CreateProfileRecommendations1789007600000` carries the argument; this is
 * the mapping.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'profile_recommendations' })
@Index('profile_recommendations_sender_idx', ['senderUserId', 'createdAt'])
export class ProfileRecommendationRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Whose profile is being recommended. The sharing flag is *theirs*. */
  @Column({ name: 'subject_user_id', type: 'uuid' })
  subjectUserId!: string;

  /** Who recommended it. May be the subject — sharing your own profile. */
  @Column({ name: 'sender_user_id', type: 'uuid' })
  senderUserId!: string;

  /** SHA-256 hex of the token. The link itself is never stored. */
  @Column({ name: 'token_hash', type: 'text', unique: true })
  tokenHash!: string;

  /** Fixed when the row is written; nothing recomputes it later. */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  /** The first read. Reading never spends, so this is not part of any outcome. */
  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true })
  openedAt!: Date | null;

  /** Set by the accept that spent it; a link is single-use. */
  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true })
  acceptedAt!: Date | null;

  /** Who accepted. Never the sender and never the subject — a CHECK says so. */
  @Column({ name: 'accepted_by', type: 'uuid', nullable: true })
  acceptedBy!: string | null;

  /** The sender turned it off. Exclusive with `accepted_at`. */
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
