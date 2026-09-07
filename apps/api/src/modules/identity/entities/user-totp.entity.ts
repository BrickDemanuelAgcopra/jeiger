/**
 * `user_totp` — the RFC 6238 shared secret, one row per account (`AUTH-4`).
 *
 * A table of its own for the reason `user_credentials` is one: every read of an
 * account selects from `users`, and a secret that rides along on all of them is
 * a secret that ends up in a log, a cache and a serialised response. Here it is
 * one join away and only code that asked for it by name can load it.
 *
 * **The secret is encrypted, not hashed.** Every other credential in this
 * module is stored as a digest — a password through Argon2id, a refresh token
 * and a recovery code through SHA-256 — because the server only ever needs to
 * *check* them. A TOTP secret is different: the server has to recompute the
 * code from it on every verification, so it must be recoverable. It therefore
 * goes through `PiiCipher` under the `user_totp.secret` field label (AAD), the
 * same AES-256-GCM envelope `users.phone` uses, and a database disclosure
 * without the mounted key file yields nothing.
 *
 * **`confirmed_at` is what makes enrolment two steps.** A row exists from the
 * moment a secret is generated, and until the user proves they can produce a
 * code from it the account is *not* protected by it — because a secret nobody
 * has successfully scanned would lock its owner out at the next sign-in. An
 * unconfirmed row past `expires_at` is dead weight the next enrolment replaces.
 *
 * **`last_used_counter` is replay protection.** A TOTP code is valid for a
 * whole time step, so the same six digits work twice within thirty seconds —
 * long enough for whoever is reading over a shoulder, or holding a phished
 * code, to use it too. Recording the counter of the step that was accepted and
 * refusing anything at or below it means a code works exactly once (RFC 6238
 * §5.2, "the verifier MUST NOT accept the second attempt").
 */

import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'user_totp' })
export class UserTotp {
  /** Also the foreign key: one authenticator secret per account. */
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** AES-256-GCM envelope, AAD `user_totp.secret`. The base32 secret inside. */
  @Column({ name: 'secret_encrypted', type: 'bytea' })
  secretEncrypted!: Buffer;

  /** Null until a code produced from this secret has been verified once. */
  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt!: Date | null;

  /**
   * When an *unconfirmed* enrolment stops being offerable.
   *
   * Only meaningful while `confirmed_at` is null; a confirmed secret has no
   * expiry, because an authenticator app is a thing people keep for years.
   */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  /** The RFC 6238 time-step counter of the last accepted code. See the header. */
  @Column({ name: 'last_used_counter', type: 'bigint', nullable: true })
  lastUsedCounter!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
