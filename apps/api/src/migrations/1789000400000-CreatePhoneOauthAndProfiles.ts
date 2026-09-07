/**
 * The phone half of `AUTH-1`, social identities (`AUTH-1`) and Date Mode
 * (`AUTH-5`) — P11 · TASK-011.
 *
 * Three changes, and each is a consequence of one sentence in the documents.
 *
 * **`users.email_*` becomes nullable.** PRD `AUTH-1` is "register via email
 * **or** phone", and P10 could not honour the second half because
 * `email_encrypted` was `NOT NULL`. Dropping that alone would allow a row with
 * neither, so it is replaced by a CHECK spelling out the actual rule —
 * `email_index IS NOT NULL OR phone_index IS NOT NULL`. The rule lives in the
 * database rather than in a service because it has to hold for a restored dump
 * and a hand-written `INSERT`, which is the argument every other CHECK in this
 * schema makes. The pre-existing UNIQUE index on `email_index` keeps working:
 * PostgreSQL's unique indexes treat NULLs as distinct, so any number of
 * phone-only accounts coexist.
 *
 * **`user_identities`** is the social-login link table. `(provider, subject)`
 * is UNIQUE because that pair *is* the identity at the provider, and two JEIGER
 * accounts claiming one Google account is the state the linking rules exist to
 * prevent (`OAUTH_DENY_REASONS.already_linked`). `(user_id, provider)` is
 * UNIQUE too: one account, at most one Google — otherwise "unlink Google"
 * becomes ambiguous. The provider's asserted address is stored as a **blind
 * index only**, never as text and not encrypted either: the settings screen
 * renders the address from the `users` row it belongs to, and what this table
 * needs is the ability to answer "does this provider address already have an
 * account", which is a lookup, not a disclosure.
 *
 * **`profiles`** arrives with exactly the columns Date Mode uses. PDD §5.2
 * writes the full row — `display_name, bio, home_location_id, language,
 * completion_pct` — and every one of those belongs to P18 · TASK-018, which
 * adds them in its own migration. Creating them here would be five unused
 * columns and a foreign key onto a `locations` table that P15 has not built.
 *
 * There is deliberately **no `otp_codes` table**. PDD §5.1 assigns one-time
 * codes to Redis, and it is right to: a code lives for ten minutes, is written
 * once, read at most five times and must vanish on its own. See
 * `modules/identity/otp/otp-store.ts`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Mirrors `OAUTH_PROVIDERS` in `@jeiger/contracts`. */
const OAUTH_PROVIDERS = "'google', 'apple', 'facebook'";

/** A hex SHA-256 or HMAC-SHA256 digest — the same shape every other hash uses. */
const HEX_256 = "~ '^[0-9a-f]{64}$'";

export class CreatePhoneOauthAndProfiles1789000400000 implements MigrationInterface {
  name = 'CreatePhoneOauthAndProfiles1789000400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE users ALTER COLUMN email_encrypted DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE users ALTER COLUMN email_index DROP NOT NULL`);
    await queryRunner.query(`
      ALTER TABLE users
        ADD CONSTRAINT users_identifier_check
        CHECK (email_index IS NOT NULL OR phone_index IS NOT NULL)
    `);
    // The pair moves together or not at all: a ciphertext with no index is a
    // row nothing can find, an index with no ciphertext is a row nothing can
    // read back. Two constraints rather than one so a violation names which.
    await queryRunner.query(`
      ALTER TABLE users
        ADD CONSTRAINT users_email_pair_check
        CHECK ((email_encrypted IS NULL) = (email_index IS NULL))
    `);
    await queryRunner.query(`
      ALTER TABLE users
        ADD CONSTRAINT users_phone_pair_check
        CHECK ((phone_encrypted IS NULL) = (phone_index IS NULL))
    `);

    await queryRunner.query(`
      CREATE TABLE user_identities (
        id            uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id       uuid        NOT NULL,
        provider      text        NOT NULL,
        subject       text        NOT NULL,
        email_index   text,
        linked_at     timestamptz NOT NULL DEFAULT now(),
        last_used_at  timestamptz,
        CONSTRAINT user_identities_pkey PRIMARY KEY (id),
        CONSTRAINT user_identities_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT user_identities_provider_check CHECK (provider IN (${OAUTH_PROVIDERS})),
        CONSTRAINT user_identities_email_index_check
          CHECK (email_index IS NULL OR email_index ${HEX_256})
      )
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX user_identities_provider_subject_key
         ON user_identities (provider, subject)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX user_identities_user_provider_key
         ON user_identities (user_id, provider)`,
    );

    await queryRunner.query(`
      CREATE TABLE profiles (
        user_id             uuid        NOT NULL,
        dating_enabled      boolean     NOT NULL DEFAULT false,
        dating_changed_at   timestamptz,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT profiles_pkey PRIMARY KEY (user_id),
        CONSTRAINT profiles_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `COMMENT ON COLUMN users.phone_encrypted IS 'AES-256-GCM envelope, AAD "users.phone". Key: PII_ENCRYPTION_KEY_PATH.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN users.phone_index IS 'Deterministic HMAC-SHA256 blind index of the E.164 number. The only way to look an account up by phone.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN user_identities.subject IS 'The provider''s "sub" claim: stable, opaque and often pairwise. Never rendered to a user.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN profiles.dating_enabled IS 'Date Mode (PRD AUTH-5). Requires a verified phone to turn on; PDD §6 step 3 reads it.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS profiles`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_identities`);

    await queryRunner.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_phone_pair_check`);
    await queryRunner.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_pair_check`);
    await queryRunner.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_identifier_check`);

    // Reversing the nullability needs the rows this migration made possible to
    // be gone first. Deleting accounts to revert a schema change is not
    // something a migration may decide, so the revert fails loudly instead —
    // which is the honest outcome: `down()` restores the *shape*, and a
    // deployment that created phone-only accounts has to say what happens to
    // them.
    const phoneOnly: [{ count: string }] = await queryRunner.query(
      `SELECT count(*)::text AS count FROM users WHERE email_index IS NULL`,
    );
    if (phoneOnly[0]?.count !== '0') {
      throw new Error(
        `Cannot revert: ${phoneOnly[0]?.count} account(s) have no email address, and ` +
          'users.email_index is about to become NOT NULL. Decide what happens to them first.',
      );
    }

    await queryRunner.query(`ALTER TABLE users ALTER COLUMN email_index SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE users ALTER COLUMN email_encrypted SET NOT NULL`);
  }
}
