/**
 * `users` — PDD §5.2, PRD `AUTH-1`, `AUTH-3`.
 *
 * PDD §5.2 writes the row as
 * `users(id, email, phone, status, country, created_at, deleted_at, restore_until)`.
 * Two of those columns are split here, and the reason is PDD §15's "column-level
 * encryption for phone/email/ID data": an encrypted column cannot be searched,
 * so each of `email` and `phone` becomes a *pair* — the ciphertext nobody can
 * read and the keyed blind index every lookup and the UNIQUE constraint use.
 * See `crypto/pii-cipher.ts` and `crypto/blind-index.ts`.
 *
 * The extra columns beyond PDD §5.2 each earn their place:
 *
 * - `email_verified_at` / `phone_verified_at` — `AUTH-3` requires verification
 *   and it is a timestamp rather than a status so that verifying an address
 *   cannot un-suspend an account (see `USER_STATUSES` in `@jeiger/contracts`).
 * - `user_type` — the audience every `can()` decision, plan and flag is
 *   resolved against (feature map §29). Present from the first row because
 *   backfilling an audience onto existing accounts is guesswork.
 * - `display_name` — every notification's `displayName` variable. PDD §5.2 puts
 *   the profile's own `display_name` on `profiles`, which P18 owns; this is the
 *   name the account was registered under, and P18's profile takes precedence
 *   once it exists.
 * - `locale` — the ladder the notification engine looks a template up at.
 * - `updated_at` — the same argument `feature_flags` made: the first question
 *   about an account during an incident is "when did this change".
 *
 * `phone_*` is written but unused: P11 owns registration and OTP by phone. The
 * columns ship now so that adding the phone flow is a service, not a migration
 * against a populated `users` table.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { UserStatus, UserType } from '@jeiger/contracts';

@Entity({ name: 'users' })
export class User {
  /**
   * `@PrimaryColumn` with a database default rather than
   * `@PrimaryGeneratedColumn('uuid')`, for the reason `AdminAudit` gives:
   * TypeORM's uuid strategy runs `CREATE EXTENSION "uuid-ossp"` on connect, and
   * DDL at boot is what ADR-001's migrations-only rule exists to prevent.
   */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** AES-256-GCM envelope, AAD `users.email`. Unreadable without the key file. */
  @Column({ name: 'email_encrypted', type: 'bytea' })
  emailEncrypted!: Buffer;

  /**
   * `HMAC-SHA256(indexKey, 'email:' || lower(trim(email)))`, hex.
   *
   * UNIQUE — this is what makes "one account per address" a database rule
   * rather than a race between two concurrent registrations.
   */
  @Index('users_email_index_key', { unique: true })
  @Column({ name: 'email_index', type: 'text' })
  emailIndex!: string;

  @Column({ name: 'email_verified_at', type: 'timestamptz', nullable: true })
  emailVerifiedAt!: Date | null;

  /** P11. Nullable because the email path is the only one that exists today. */
  @Column({ name: 'phone_encrypted', type: 'bytea', nullable: true })
  phoneEncrypted!: Buffer | null;

  @Index('users_phone_index_key', { unique: true })
  @Column({ name: 'phone_index', type: 'text', nullable: true })
  phoneIndex!: string | null;

  @Column({ name: 'phone_verified_at', type: 'timestamptz', nullable: true })
  phoneVerifiedAt!: Date | null;

  /** `active | suspended | banned | deleted`; a CHECK constraint mirrors the enum. */
  @Column({ type: 'text', default: 'active' })
  status!: UserStatus;

  /** `consumer | business | organizer`; a CHECK constraint mirrors the enum. */
  @Column({ name: 'user_type', type: 'text', default: 'consumer' })
  userType!: UserType;

  @Column({ name: 'display_name', type: 'text', nullable: true })
  displayName!: string | null;

  /** ISO-3166-1 alpha-2. The unit of geo eligibility (PDD §6) and of AUTH-7. */
  @Column({ type: 'text', nullable: true })
  country!: string | null;

  /** BCP-47. Which locale a notification template is looked up at. */
  @Column({ type: 'text', nullable: true })
  locale!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  /** `AUTH-6`, P12. Soft delete; the erasure job reads the pair below. */
  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;

  /** `now() + 28 days` at deletion. P12 owns the restore endpoint and the sweep. */
  @Column({ name: 'restore_until', type: 'timestamptz', nullable: true })
  restoreUntil!: Date | null;
}
