/**
 * `refresh_tokens` — one row per issued token, forming a chain inside a session.
 *
 * PDD §15 asks for "rotating refresh tokens" and CLAUDE.md for "reuse
 * detection". Both need the *history*, not just the current token: rotation
 * replaces a token, and detecting reuse means recognising a token that has
 * already been replaced. So a row is never deleted or overwritten — it is
 * marked `used_at` and points at its successor.
 *
 * ```
 * session ──▶ t1 (used → t2) ──▶ t2 (used → t3) ──▶ t3 (live)
 *                │
 *                └─ presented again ⇒ someone has a copy ⇒ revoke the family
 * ```
 *
 * Only the SHA-256 of the token is stored. A refresh token is a bearer
 * credential with a lifetime measured in days, so a database disclosure that
 * yielded usable tokens would be an account takeover per row; a digest yields
 * nothing, and the lookup is still an equality on a UNIQUE index. It is a plain
 * SHA-256 rather than an HMAC or Argon2 because the token is 256 bits of
 * `randomBytes` — there is no dictionary to attack, and the lookup has to be a
 * single indexed read rather than a scan of every hash.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'refresh_tokens' })
@Index('refresh_tokens_session_idx', ['sessionId'])
export class RefreshToken {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  /** The family. Revoking a session is what kills every token in the chain. */
  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  /** `sha256(token)`, hex. UNIQUE, so a lookup is one indexed read. */
  @Index('refresh_tokens_token_hash_key', { unique: true })
  @Column({ name: 'token_hash', type: 'text' })
  tokenHash!: string;

  @CreateDateColumn({ name: 'issued_at', type: 'timestamptz' })
  issuedAt!: Date;

  /**
   * Inherited from the session, not computed per token.
   *
   * A rotation that extended the expiry would make the family's absolute
   * lifetime unbounded for anyone who keeps using it, which is the property
   * `security.refresh_token_ttl_days` exists to prevent.
   */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  /** Set when this token was exchanged. Non-null plus a fresh presentation = reuse. */
  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt!: Date | null;

  /** The token issued in its place — the chain link, and useful in an audit. */
  @Column({ name: 'replaced_by_id', type: 'uuid', nullable: true })
  replacedById!: string | null;

  /**
   * Set when the family was revoked.
   *
   * Redundant with `user_sessions.revoked_at`, and kept anyway: the hot path is
   * "find this token hash, decide", and carrying the answer on the row it just
   * read avoids making every refresh a two-table decision.
   */
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;
}
