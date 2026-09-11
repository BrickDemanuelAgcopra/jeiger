/**
 * `user_sessions` — one row per **refresh-token family**.
 *
 * This is the unit "log out all devices" (`AUTH-3`, feature map §1) acts on and
 * the unit reuse detection revokes. A family is created at login and lives
 * until it expires or is revoked; the individual refresh tokens inside it come
 * and go with every rotation (`refresh_tokens`).
 *
 * **Why PostgreSQL when PDD §5.1 lists `sessions` under Redis.** Redis holds
 * the part that must be fast and may be lost: the revocation marker the guard
 * checks on every request (`session/revocation-cache.ts`), which is a cache in
 * front of this table with a TTL no longer than an access token. The families
 * themselves are transactional truth — a revoked session that came back after
 * an eviction is an authentication bypass, and a device list that empties on a
 * Redis restart is a support ticket. PDD §5.1's own line is "transactional
 * truth" in PostgreSQL, and a session's revocation state is exactly that.
 *
 * `revoked_reason` is not decoration either. "Why am I logged out?" is the most
 * common support question an auth system generates, and the difference between
 * `reuse_detected` (someone replayed a token) and `password_reset` (you did
 * this) is the difference between an incident and an explanation.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * Why a family ended.
 *
 * A closed set with a CHECK constraint behind it, for the reason
 * `feature_flags.state` has one: it holds for a `psql` session and a restored
 * dump, not only for code that remembers the rule.
 */
export const SESSION_REVOCATION_REASONS = [
  /** The user logged out on this device. */
  'logout',
  /** `POST /auth/sessions/revoke-all`. */
  'revoke_all',
  /** The user revoked this one session from the device list. */
  'revoked_by_user',
  /** A refresh token was presented twice — PDD §15 reuse detection. */
  'reuse_detected',
  /** A completed password reset (`AUTH-3`: "reset invalidates sessions"). */
  'password_reset',
  /** P13's suspend/ban, and P12's deletion. Written by them, not here. */
  'account_status',
  /** P13: the operator stopped impersonating, or the window closed. */
  'impersonation_ended',
  /**
   * P30, `AUTH-3`: the account's address was moved to a new one.
   *
   * Its own reason rather than `revoke_all` because the device list shows it
   * and "you were signed out everywhere" is a different thing to read than
   * "you were signed out everywhere because the address changed" — which is
   * the line that tells somebody their account has been taken over.
   */
  'email_changed',
] as const;
export type SessionRevocationReason = (typeof SESSION_REVOCATION_REASONS)[number];

@Entity({ name: 'user_sessions' })
@Index('user_sessions_user_idx', ['userId'])
export class UserSession {
  /** Also the `sid` claim of every access token minted for this family. */
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** Null when the client identified no device at all. */
  @Column({ name: 'device_id', type: 'uuid', nullable: true })
  deviceId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Touched on every rotation, which is what makes an idle session visible. */
  @Column({ name: 'last_used_at', type: 'timestamptz', default: () => 'now()' })
  lastUsedAt!: Date;

  /**
   * `created_at + security.refresh_token_ttl_days`.
   *
   * The family's absolute lifetime, not the current token's: rotation issues a
   * new token but never extends this, so re-authentication is required after
   * the configured window however actively the session is used.
   */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ name: 'revoked_reason', type: 'text', nullable: true })
  revokedReason!: SessionRevocationReason | null;

  /**
   * The administrator acting as this account (`AUTH-7`, P13); null for every
   * ordinary session.
   *
   * An impersonation is a **real session row** and not a free-floating token,
   * and this column is why. A token nothing recorded could not be stopped, could
   * not be listed beside the account's other sessions, and could not be revoked
   * when the operator closed the tab — so "stop impersonating" would be an act
   * of faith. With a row, stopping is `revokeFamily`, exactly like a logout.
   *
   * The session carries no refresh token that can be rotated, so its lifetime is
   * the access token's `security.impersonation_ttl_minutes` and nothing extends
   * it.
   */
  @Column({ name: 'impersonated_by', type: 'uuid', nullable: true })
  impersonatedBy!: string | null;
}
