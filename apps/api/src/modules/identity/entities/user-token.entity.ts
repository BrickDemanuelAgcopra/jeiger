/**
 * `user_tokens` — email verification and password reset, in one table.
 *
 * PDD §15's rule for invitation links applies verbatim to both of these:
 * "single-use signed tokens, hashed at rest, expiring". They share every
 * column, differ only in `purpose` and in which config key sets their TTL, and
 * are consumed by the same conditional update — so two tables would be one
 * table written twice, kept in step by hand.
 *
 * `purpose` is a CHECK-constrained closed set rather than a free string,
 * because the whole security property depends on it: a reset token accepted by
 * the verification endpoint (or the reverse) would let anyone who can trigger a
 * verification mail take over the account.
 *
 * **Single use is a database rule, not a code rule.** Consumption is
 * `UPDATE … SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, and
 * the endpoint acts only if that updated a row. Two concurrent clicks on the
 * same reset link therefore set one password, not two — a read-then-write would
 * have both succeed.
 *
 * Only `sha256(token)` is stored, exactly as for `refresh_tokens`: these links
 * sit in inboxes, and a database disclosure must not hand anyone a working
 * password reset.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * What a token authorises. A CHECK constraint mirrors this list.
 *
 * `account_restore` (P12, `AUTH-6`) is the third because it is the same object
 * again: a hashed, expiring, single-use link that arrives in an inbox and
 * un-does a deletion. It could not be a session-authenticated route — a deleted
 * account cannot authenticate, which is the whole point of the status — so the
 * link *is* the credential, and it belongs under the same rules as the other
 * two rather than under a fourth set somebody would have to review.
 */
export const USER_TOKEN_PURPOSES = [
  'email_verification',
  'password_reset',
  'account_restore',
] as const;
export type UserTokenPurpose = (typeof USER_TOKEN_PURPOSES)[number];

@Entity({ name: 'user_tokens' })
@Index('user_tokens_user_purpose_idx', ['userId', 'purpose'])
export class UserToken {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  purpose!: UserTokenPurpose;

  /** `sha256(token)`, hex. UNIQUE. */
  @Index('user_tokens_token_hash_key', { unique: true })
  @Column({ name: 'token_hash', type: 'text' })
  tokenHash!: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
  consumedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /**
   * Keyed hash of the IP that asked for the token.
   *
   * The one question it answers is "did the reset request and the reset itself
   * come from the same place?", which is what a support agent needs during an
   * account-takeover report. Never rendered back, like every other `ip_hash`.
   */
  @Column({ name: 'requested_ip_hash', type: 'text', nullable: true })
  requestedIpHash!: string | null;
}
