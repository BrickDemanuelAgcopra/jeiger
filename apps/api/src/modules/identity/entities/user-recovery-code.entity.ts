/**
 * `user_recovery_codes` — the way back in when the second factor is gone
 * (`AUTH-4`).
 *
 * A row per code, not one row holding a list, and that is what makes "one code,
 * one use" enforceable: consumption is
 * `UPDATE … SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL`, and
 * the login proceeds only if that touched a row. A JSON array would be a
 * read-modify-write, and two concurrent submissions of the same code would both
 * succeed.
 *
 * **Only `sha256(code)` is stored**, exactly as for `refresh_tokens` and
 * `user_tokens`. Unkeyed is correct here and would not be for an OTP: a
 * recovery code carries 125 bits of entropy, so the digest cannot be reversed
 * by anything, whereas a six-digit SMS code has a million possible values and
 * needs `KeyMaterial.otpHash` to be safe at rest.
 *
 * **UNIQUE across the table, not per user.** Two accounts holding the same code
 * would be a collision in a 125-bit space — which will not happen — but the
 * constraint is what turns "will not happen" into "cannot", and it makes the
 * lookup a single indexed equality rather than a scan of one user's ten rows.
 *
 * A used row is **kept**, not deleted. "This code was used at 03:14 from a
 * device you have not seen" is exactly what a support agent needs during an
 * account-takeover report, and a row that vanishes on use cannot answer it.
 * Regeneration deletes the whole set and writes a new one, which is the only
 * place rows leave this table before erasure.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'user_recovery_codes' })
@Index('user_recovery_codes_user_idx', ['userId', 'usedAt'])
export class UserRecoveryCode {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** `sha256(normalised code)`, hex. UNIQUE. */
  @Index('user_recovery_codes_hash_key', { unique: true })
  @Column({ name: 'code_hash', type: 'text' })
  codeHash!: string;

  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
