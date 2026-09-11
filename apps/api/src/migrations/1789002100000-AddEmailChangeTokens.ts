/**
 * A fourth token purpose, and the first that carries something — `AUTH-3`
 * (P30 · TASK-030).
 *
 * Feature map §1's "Email verification" row applies to an account that already
 * has an address as much as to one being created, and PRD `AUTH-3` names
 * "email verification" among the things a person must be able to do. Moving an
 * address is the case neither P10 nor P12 built, because neither needed it:
 * P10 attached a *first* address at registration and P12 attached one to an
 * account created by phone. Changing an address that already works is a
 * different operation, and it is the one that needs proof.
 *
 * ## Why the new address lives on the token row
 *
 * The obvious alternative is to take the address again at confirm time. That
 * is exactly what must not happen: the link is the only evidence that anybody
 * can receive mail at the new address, and a confirm call carrying its own
 * address would let a link issued for `a@example.com` move the account to
 * `attacker@example.com`. So the address is decided when the link is issued,
 * sealed into the row, and read back from the row.
 *
 * It is sealed rather than stored plainly because `users` goes to considerable
 * lengths to keep addresses out of plaintext — AES-256-GCM with the column
 * name as AAD — and a second table holding the same identifiers in the clear
 * would undo that for every account midway through a change. `payload_index`
 * is the keyed blind index beside it, so "is somebody already moving to this
 * address?" is one indexed lookup rather than a decrypt of every live token.
 *
 * ## Three things the database establishes
 *
 * 1. **The two payload columns move together.** `CHECK ((payload_encrypted IS
 *    NULL) = (payload_index IS NULL))`. A ciphertext with no index is a row
 *    only a full-table decrypt could find; an index with no ciphertext is a
 *    claim on an address nothing can ever redeem.
 *
 * 2. **Only `email_change` may carry one.** A payload on a `password_reset`
 *    row would be a second, unreviewed way to influence what a reset link
 *    does, which is the highest-value token in the table.
 *
 * 3. **The index is queried, not scanned.** A partial index over the live rows
 *    only — a consumed or expired token claims nothing, so including those
 *    would make an address unusable forever after one abandoned attempt.
 *
 * Reversible: `down` drops the columns and restores the three-purpose CHECK,
 * deleting any `email_change` rows first so the narrowed constraint can be
 * added. Those rows are unredeemed links, and a link that cannot be redeemed
 * because the feature has been rolled back is correctly gone.
 *
 * ## It also repairs `user_sessions_revoked_reason_check`
 *
 * Unrelated to the address, and found while widening the constraint next to
 * it. P13 added `impersonation_ended` to `SESSION_REVOCATION_REASONS` and
 * `ImpersonationService` writes it (`impersonation.service.ts:205`), but no
 * migration ever widened the CHECK — verified against the local database,
 * which still allows only the six names P10 wrote. `DELETE /me/impersonation`
 * therefore fails with a constraint violation on any real deployment, and the
 * route is deliberately outside `@AdminOnly()` precisely so an operator can
 * always get out of an impersonation. Unit tests use a fake repository, so
 * nothing caught it.
 *
 * The list is rebuilt from the entity's current contents plus `email_changed`,
 * which this prompt adds: confirming a new address signs every other device
 * out, and labelling that `revoke_all` would leave the device list unable to
 * say why.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `'a', 'b'` — a CHECK list built from a closed set, never retyped by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** What `USER_TOKEN_PURPOSES` held before this migration, and after `down`. */
const PURPOSES_BEFORE = ['email_verification', 'password_reset', 'account_restore'] as const;

/** What it holds after `up`. Mirrors `user-token.entity.ts`. */
const PURPOSES_AFTER = [...PURPOSES_BEFORE, 'email_change'] as const;

/** What `user_sessions_revoked_reason_check` allows today — P10's six. */
const REVOCATION_REASONS_BEFORE = [
  'logout',
  'revoke_all',
  'revoked_by_user',
  'reuse_detected',
  'password_reset',
  'account_status',
] as const;

/**
 * What it should allow: the six, plus P13's `impersonation_ended` (which the
 * code already writes — see the header) and this prompt's `email_changed`.
 * Mirrors `SESSION_REVOCATION_REASONS` in `user-session.entity.ts`.
 */
const REVOCATION_REASONS_AFTER = [
  ...REVOCATION_REASONS_BEFORE,
  'impersonation_ended',
  'email_changed',
] as const;

export class AddEmailChangeTokens1789002100000 implements MigrationInterface {
  name = 'AddEmailChangeTokens1789002100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE user_tokens
        ADD COLUMN payload_encrypted bytea,
        ADD COLUMN payload_index     text
    `);

    await queryRunner.query(`ALTER TABLE user_tokens DROP CONSTRAINT user_tokens_purpose_check`);
    await queryRunner.query(
      `ALTER TABLE user_tokens ADD CONSTRAINT user_tokens_purpose_check
         CHECK (purpose IN (${list(PURPOSES_AFTER)}))`,
    );

    // Property 1: a ciphertext and its index are one fact.
    await queryRunner.query(
      `ALTER TABLE user_tokens ADD CONSTRAINT user_tokens_payload_pair_check
         CHECK ((payload_encrypted IS NULL) = (payload_index IS NULL))`,
    );

    // Property 2: only the purpose that needs a payload may have one.
    await queryRunner.query(
      `ALTER TABLE user_tokens ADD CONSTRAINT user_tokens_payload_purpose_check
         CHECK (payload_encrypted IS NULL OR purpose = 'email_change')`,
    );

    // Property 3: the claim lookup, over live rows only.
    await queryRunner.query(
      `CREATE INDEX user_tokens_payload_index_idx
         ON user_tokens (purpose, payload_index)
         WHERE payload_index IS NOT NULL AND consumed_at IS NULL`,
    );

    /* ------------------------------------- user_sessions, repaired. Header. */

    await queryRunner.query(
      `ALTER TABLE user_sessions DROP CONSTRAINT IF EXISTS user_sessions_revoked_reason_check`,
    );
    await queryRunner.query(
      `ALTER TABLE user_sessions ADD CONSTRAINT user_sessions_revoked_reason_check
         CHECK (revoked_reason IS NULL OR revoked_reason IN (${list(REVOCATION_REASONS_AFTER)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    /*
     * `user_sessions` goes back to the six. `impersonation_ended` is restored
     * to being un-writable along with the rest: `down` returns the schema to
     * what it was, and leaving one half of this migration behind would make
     * "which migrations have run" stop describing the database.
     *
     * Rows already carrying either new reason are relabelled `revoke_all`
     * rather than deleted — a revoked session must stay revoked, and the
     * reason is an explanation, not the fact.
     */
    await queryRunner.query(
      `UPDATE user_sessions SET revoked_reason = 'revoke_all'
         WHERE revoked_reason IN ('impersonation_ended', 'email_changed')`,
    );
    await queryRunner.query(
      `ALTER TABLE user_sessions DROP CONSTRAINT IF EXISTS user_sessions_revoked_reason_check`,
    );
    await queryRunner.query(
      `ALTER TABLE user_sessions ADD CONSTRAINT user_sessions_revoked_reason_check
         CHECK (revoked_reason IS NULL OR revoked_reason IN (${list(REVOCATION_REASONS_BEFORE)}))`,
    );

    await queryRunner.query(`DROP INDEX IF EXISTS user_tokens_payload_index_idx`);
    await queryRunner.query(
      `ALTER TABLE user_tokens DROP CONSTRAINT IF EXISTS user_tokens_payload_purpose_check`,
    );
    await queryRunner.query(
      `ALTER TABLE user_tokens DROP CONSTRAINT IF EXISTS user_tokens_payload_pair_check`,
    );

    // Unredeemed change-of-address links. See the header.
    await queryRunner.query(`DELETE FROM user_tokens WHERE purpose = 'email_change'`);

    await queryRunner.query(
      `ALTER TABLE user_tokens DROP CONSTRAINT IF EXISTS user_tokens_purpose_check`,
    );
    await queryRunner.query(
      `ALTER TABLE user_tokens ADD CONSTRAINT user_tokens_purpose_check
         CHECK (purpose IN (${list(PURPOSES_BEFORE)}))`,
    );

    await queryRunner.query(`
      ALTER TABLE user_tokens
        DROP COLUMN payload_index,
        DROP COLUMN payload_encrypted
    `);
  }
}
