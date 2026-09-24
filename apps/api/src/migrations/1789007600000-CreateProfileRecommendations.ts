/**
 * Recommend a profile to a friend — P87d · TASK-087d (`PROF-6`; feature map §2
 * row 22; ADR-109).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `profile_recommendations` | one single-use link, from one sender, naming one profile |
 *
 * ## Six properties the database holds
 *
 * 1. **Only the SHA-256 is stored**, `UNIQUE` and shaped by a CHECK, so a
 *    database read yields nothing anybody can open and a lookup is an index
 *    read. The link itself exists in the answer that minted it and nowhere
 *    else — not on a domain event, not in a log line, not in a notification
 *    (ADR-054, restated by every sibling since).
 * 2. **A link is spent or turned off, never both.** `accepted_at` and
 *    `revoked_at` are mutually exclusive, so a row cannot claim that somebody
 *    accepted something its sender had already withdrawn.
 * 3. **A spent link says who spent it**, `(accepted_at IS NULL) = (accepted_by
 *    IS NULL)`. The pair is what lets the same account re-present the link and
 *    be told the same answer rather than 409 — and, as P87c found the hard
 *    way, it is also why erasure **deletes the row** instead of nulling
 *    `accepted_by`: nulling one column of a pair would make a spent link
 *    unspent again.
 * 4. **A link is not for the people it is about.** `accepted_by` may be
 *    neither the sender nor the subject. Alice tapping her own link to check
 *    what it looks like must not burn it, and a subject following a link to
 *    their own profile is not a referral.
 * 5. **Reading never spends.** `opened_at` is a separate column, written once
 *    on the first read, and it is not in any exclusivity rule — a link may be
 *    read and then expire, or be read and then revoked.
 * 6. **A link expires.** `expires_at` is a column and `NOT NULL`, computed
 *    from `profile.recommendation_rules` when the row is written; nothing
 *    recomputes it later, so an administrator lengthening the lifetime does
 *    not resurrect links people have stopped expecting to work.
 *
 * ## No foreign keys
 *
 * `subject_user_id`, `sender_user_id` and `accepted_by` name `users` rows,
 * which `modules/identity` owns and this module may not read — the
 * `date_shares` and `event_dating_codes` position. What removes an erased
 * account's links is this module's own data-rights contributor, on all three
 * columns.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateProfileRecommendations1789007600000 implements MigrationInterface {
  name = 'CreateProfileRecommendations1789007600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE profile_recommendations (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        subject_user_id uuid        NOT NULL,
        sender_user_id  uuid        NOT NULL,
        token_hash      text        NOT NULL,
        expires_at      timestamptz NOT NULL,
        opened_at       timestamptz,
        accepted_at     timestamptz,
        accepted_by     uuid,
        revoked_at      timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT profile_recommendations_token_key UNIQUE (token_hash),
        CONSTRAINT profile_recommendations_token_hash_check
          CHECK (token_hash ~ '^[0-9a-f]{64}$'),
        CONSTRAINT profile_recommendations_accepted_check
          CHECK ((accepted_at IS NULL) = (accepted_by IS NULL)),
        CONSTRAINT profile_recommendations_outcome_check
          CHECK (accepted_at IS NULL OR revoked_at IS NULL),
        CONSTRAINT profile_recommendations_not_party_check
          CHECK (accepted_by IS NULL OR (accepted_by <> sender_user_id AND accepted_by <> subject_user_id)),
        CONSTRAINT profile_recommendations_expiry_check CHECK (expires_at > created_at)
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE profile_recommendations IS ` +
        `'PROF-6. One single-use link recommending one profile. Reading never spends it; ` +
        `accepting does, and accepting is also the only thing that discloses which account it ` +
        `names.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN profile_recommendations.token_hash IS ` +
        `'ADR-054: sha256(token) only. The link is handed over once and never stored.'`,
    );

    // The sender's own list, and the live-link cap counted under their lock.
    await queryRunner.query(
      `CREATE INDEX profile_recommendations_sender_idx ` +
        `ON profile_recommendations (sender_user_id, created_at DESC)`,
    );
    // The half of that which the cap actually counts, so the count is an index
    // scan of the open rows rather than of everything the sender ever sent.
    await queryRunner.query(
      `CREATE INDEX profile_recommendations_live_idx ` +
        `ON profile_recommendations (sender_user_id, expires_at) ` +
        `WHERE accepted_at IS NULL AND revoked_at IS NULL`,
    );
    // Erasure, both ways: whose profile it names, and who accepted it.
    await queryRunner.query(
      `CREATE INDEX profile_recommendations_subject_idx ` +
        `ON profile_recommendations (subject_user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX profile_recommendations_accepted_by_idx ` +
        `ON profile_recommendations (accepted_by) WHERE accepted_by IS NOT NULL`,
    );
    // The referral figures, which are a window over every sender's rows.
    await queryRunner.query(
      `CREATE INDEX profile_recommendations_created_idx ` +
        `ON profile_recommendations (created_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS profile_recommendations`);
  }
}
