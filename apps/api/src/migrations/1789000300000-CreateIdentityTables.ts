/**
 * `users`, `user_credentials`, `user_devices`, `user_sessions`,
 * `refresh_tokens`, `user_tokens` — PDD §5.2, PRD `AUTH-1`, `AUTH-3`.
 *
 * Six tables and no seed rows: an account is not reference data, and a seeded
 * one would be a credential shipped in a migration.
 *
 * **The PII columns are the point of the shape.** PDD §5.2 writes `email` and
 * `phone` as single columns; PDD §15 requires column-level encryption for both.
 * An encrypted column cannot be searched or made unique, so each becomes a
 * pair — a `bytea` nobody can read and a keyed blind index every lookup and the
 * UNIQUE constraint use. The CHECK on each index column
 * (`~ '^[0-9a-f]{64}$'`) is what makes storing a plaintext address there
 * impossible even from `psql`, the same argument
 * `suppression_list.address_hash` made one migration earlier.
 *
 * **CHECK constraints carry every closed set**: account status, user type,
 * client platform, session revocation reason, token purpose. They hold for a
 * restored dump and a hand-written `INSERT`, not only for code that remembers
 * the rule — the argument `feature_flags` and `notification_templates` both
 * make.
 *
 * **Foreign keys cascade to the user, and only to the user.** Deleting a
 * `users` row takes its credentials, devices, sessions and tokens with it, which
 * is what P12's hard erasure needs; `refresh_tokens` cascades from
 * `user_sessions` for the same reason. `refresh_tokens.replaced_by_id` is
 * deliberately *not* a foreign key onto itself — the chain is evidence, and a
 * self-referencing constraint would make deleting a session a recursive
 * problem for no benefit.
 *
 * **Indexes are the access paths and nothing else**: the two blind indexes
 * (login, uniqueness), `user_sessions(user_id)` (the device list),
 * `refresh_tokens(session_id)` (revoke a family), `refresh_tokens(token_hash)`
 * (the refresh hot path) and `user_tokens(user_id, purpose)` (invalidating an
 * outstanding link). Everything else is a primary key.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Mirrors `USER_STATUSES` in `@jeiger/contracts`. */
const STATUSES = "'active', 'suspended', 'banned', 'deleted'";
/** Mirrors `USER_TYPES` / `FEATURE_AUDIENCES`. */
const USER_TYPES = "'consumer', 'business', 'organizer'";
/** Mirrors `FLAG_PLATFORMS`. */
const PLATFORMS = "'web', 'ios', 'android'";
/** Mirrors `SESSION_REVOCATION_REASONS`. */
const REVOCATION_REASONS =
  "'logout', 'revoke_all', 'revoked_by_user', 'reuse_detected', 'password_reset', 'account_status'";
/** Mirrors `USER_TOKEN_PURPOSES`. */
const TOKEN_PURPOSES = "'email_verification', 'password_reset'";

/** A hex SHA-256 or HMAC-SHA256 digest. */
const HEX_256 = "~ '^[0-9a-f]{64}$'";

export class CreateIdentityTables1789000300000 implements MigrationInterface {
  name = 'CreateIdentityTables1789000300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE users (
        id                 uuid        NOT NULL DEFAULT gen_random_uuid(),
        email_encrypted    bytea       NOT NULL,
        email_index        text        NOT NULL,
        email_verified_at  timestamptz,
        phone_encrypted    bytea,
        phone_index        text,
        phone_verified_at  timestamptz,
        status             text        NOT NULL DEFAULT 'active',
        user_type          text        NOT NULL DEFAULT 'consumer',
        display_name       text,
        country            text,
        locale             text,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        deleted_at         timestamptz,
        restore_until      timestamptz,
        CONSTRAINT users_pkey PRIMARY KEY (id),
        CONSTRAINT users_status_check CHECK (status IN (${STATUSES})),
        CONSTRAINT users_user_type_check CHECK (user_type IN (${USER_TYPES})),
        -- ISO-3166-1 alpha-2, upper case. The column is text because the set
        -- changes with geopolitics, not with a deploy.
        CONSTRAINT users_country_check CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
        -- The blind indexes are HMAC-SHA256 digests. A plaintext address in
        -- either column is impossible, including from a psql session.
        CONSTRAINT users_email_index_check CHECK (email_index ${HEX_256}),
        CONSTRAINT users_phone_index_check CHECK (phone_index IS NULL OR phone_index ${HEX_256}),
        -- A restore window without a deletion, or the reverse, is a row nobody
        -- can interpret: P12's sweep reads the pair.
        CONSTRAINT users_deletion_check
          CHECK ((deleted_at IS NULL) = (restore_until IS NULL))
      )
    `);

    await queryRunner.query(`CREATE UNIQUE INDEX users_email_index_key ON users (email_index)`);
    // Partial: many rows have no phone until P11, and a plain unique index over
    // a nullable column would be fine in PostgreSQL but would also be indexing
    // every null for nothing.
    await queryRunner.query(
      `CREATE UNIQUE INDEX users_phone_index_key ON users (phone_index) WHERE phone_index IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE user_credentials (
        user_id       uuid        NOT NULL,
        password_hash text        NOT NULL,
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_credentials_pkey PRIMARY KEY (user_id),
        CONSTRAINT user_credentials_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        -- Argon2's PHC string. Not a format check on the whole string — that
        -- belongs to the library — but enough that a bare digest, or a
        -- plaintext password, cannot be stored here by accident.
        CONSTRAINT user_credentials_hash_check CHECK (password_hash LIKE '$argon2id$%')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE user_devices (
        id            uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id       uuid        NOT NULL,
        device_hash   text        NOT NULL,
        platform      text,
        user_agent    text,
        ip_hash       text,
        first_seen_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_devices_pkey PRIMARY KEY (id),
        CONSTRAINT user_devices_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT user_devices_platform_check
          CHECK (platform IS NULL OR platform IN (${PLATFORMS})),
        CONSTRAINT user_devices_device_hash_check CHECK (device_hash ${HEX_256}),
        -- An IP is stored only as a keyed hash (PDD §15). The constraint is
        -- what makes writing one in the clear impossible rather than merely
        -- against the rules.
        CONSTRAINT user_devices_ip_hash_check CHECK (ip_hash IS NULL OR ip_hash ${HEX_256})
      )
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX user_devices_user_device_key ON user_devices (user_id, device_hash)`,
    );

    await queryRunner.query(`
      CREATE TABLE user_sessions (
        id             uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id        uuid        NOT NULL,
        device_id      uuid,
        created_at     timestamptz NOT NULL DEFAULT now(),
        last_used_at   timestamptz NOT NULL DEFAULT now(),
        expires_at     timestamptz NOT NULL,
        revoked_at     timestamptz,
        revoked_reason text,
        CONSTRAINT user_sessions_pkey PRIMARY KEY (id),
        CONSTRAINT user_sessions_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        -- SET NULL, not CASCADE: a device the user removed must not take the
        -- sessions' history with it, and a session with no device is already a
        -- legal state (a client that identified nothing).
        CONSTRAINT user_sessions_device_id_fkey FOREIGN KEY (device_id)
          REFERENCES user_devices (id) ON DELETE SET NULL,
        CONSTRAINT user_sessions_revoked_reason_check
          CHECK (revoked_reason IS NULL OR revoked_reason IN (${REVOCATION_REASONS})),
        -- A revocation with no reason is a session nobody can explain being
        -- signed out of; a reason with no revocation is a lie.
        CONSTRAINT user_sessions_revocation_check
          CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
      )
    `);

    await queryRunner.query(`CREATE INDEX user_sessions_user_idx ON user_sessions (user_id)`);

    await queryRunner.query(`
      CREATE TABLE refresh_tokens (
        id             uuid        NOT NULL DEFAULT gen_random_uuid(),
        session_id     uuid        NOT NULL,
        token_hash     text        NOT NULL,
        issued_at      timestamptz NOT NULL DEFAULT now(),
        expires_at     timestamptz NOT NULL,
        used_at        timestamptz,
        replaced_by_id uuid,
        revoked_at     timestamptz,
        CONSTRAINT refresh_tokens_pkey PRIMARY KEY (id),
        CONSTRAINT refresh_tokens_session_id_fkey FOREIGN KEY (session_id)
          REFERENCES user_sessions (id) ON DELETE CASCADE,
        -- sha256 hex. The token itself is never stored, so a disclosure of this
        -- table yields nothing usable.
        CONSTRAINT refresh_tokens_token_hash_check CHECK (token_hash ${HEX_256})
      )
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX refresh_tokens_token_hash_key ON refresh_tokens (token_hash)`,
    );
    await queryRunner.query(
      `CREATE INDEX refresh_tokens_session_idx ON refresh_tokens (session_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE user_tokens (
        id                uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id           uuid        NOT NULL,
        purpose           text        NOT NULL,
        token_hash        text        NOT NULL,
        expires_at        timestamptz NOT NULL,
        consumed_at       timestamptz,
        created_at        timestamptz NOT NULL DEFAULT now(),
        requested_ip_hash text,
        CONSTRAINT user_tokens_pkey PRIMARY KEY (id),
        CONSTRAINT user_tokens_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT user_tokens_purpose_check CHECK (purpose IN (${TOKEN_PURPOSES})),
        CONSTRAINT user_tokens_token_hash_check CHECK (token_hash ${HEX_256}),
        CONSTRAINT user_tokens_ip_hash_check
          CHECK (requested_ip_hash IS NULL OR requested_ip_hash ${HEX_256})
      )
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX user_tokens_token_hash_key ON user_tokens (token_hash)`,
    );
    await queryRunner.query(
      `CREATE INDEX user_tokens_user_purpose_idx ON user_tokens (user_id, purpose)`,
    );

    // Said in the database as well as in the entity, because the next person to
    // meet these columns will meet them in psql or a schema diff.
    await queryRunner.query(
      `COMMENT ON COLUMN users.email_encrypted IS 'AES-256-GCM envelope (version ‖ iv ‖ tag ‖ ciphertext), AAD "users.email". Key: PII_ENCRYPTION_KEY_PATH. See apps/api/src/modules/identity/crypto.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN users.email_index IS 'Deterministic HMAC-SHA256 blind index of the normalised address. The only way to look an account up by email.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Reverse dependency order; the foreign keys and indexes go with the tables.
    await queryRunner.query(`DROP TABLE IF EXISTS user_tokens`);
    await queryRunner.query(`DROP TABLE IF EXISTS refresh_tokens`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_sessions`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_devices`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_credentials`);
    await queryRunner.query(`DROP TABLE IF EXISTS users`);
  }
}
