/**
 * Second factors, passkeys and the data-rights queue — P12 · TASK-012
 * (`AUTH-4`, `AUTH-6`).
 *
 * Four tables, and each one exists because a single sentence in the documents
 * cannot be honoured without it.
 *
 * **`user_totp`** — `AUTH-4`'s "optional 2FA". One row per account, holding an
 * AES-256-GCM envelope rather than a digest, because unlike every other
 * credential in this schema the server has to *recompute* from it. `PRIMARY
 * KEY (user_id)` is what makes "one authenticator secret per account" a
 * database rule.
 *
 * **`user_passkeys`** — `AUTH-4`'s "passkeys/biometrics". `credential_id` is
 * UNIQUE across the whole table, not per user: a discoverable-credential
 * sign-in arrives naming only that id, so it is how the account is *found*, and
 * two rows sharing one would make the lookup ambiguous. `device_type` and
 * `backed_up` carry the BE/BS flags the authenticator reported — the
 * biometric-fallback semantics the P12 prompt asks for, recorded rather than
 * inferred.
 *
 * **`user_recovery_codes`** — one row per code, which is what makes "one code,
 * one use" a conditional `UPDATE … WHERE used_at IS NULL` rather than a
 * read-modify-write on a JSON array. Used rows are kept: "this code was used at
 * 03:14" is what a support agent needs during a takeover report.
 *
 * **`data_requests`** — `AUTH-6`'s export and immediate-erasure requests plus
 * feature map §1's support-assisted recovery, in the one queue feature map §38
 * gives the support console. `user_id` is nullable because a recovery request
 * comes from somebody who could not sign in; the identifier they claimed is
 * stored as the same encrypted-column-plus-blind-index pair `users` uses, never
 * as text.
 *
 * Every foreign key is `ON DELETE CASCADE` from `users`, which is what makes
 * PDD §15's hard erasure one `DELETE` in PostgreSQL rather than a list of
 * tables somebody has to remember to extend.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Mirrors `PASSKEY_DEVICE_TYPES` in `user-passkey.entity.ts`. */
const PASSKEY_DEVICE_TYPES = "'single_device', 'multi_device'";
/** Mirrors `PASSKEY_ATTACHMENTS`. */
const PASSKEY_ATTACHMENTS = "'platform', 'cross-platform'";
/** Mirrors `DATA_REQUEST_KINDS` in `@jeiger/contracts`. */
const DATA_REQUEST_KINDS = "'export', 'erasure', 'recovery'";
/** Mirrors `DATA_REQUEST_STATUSES`. */
const DATA_REQUEST_STATUSES =
  "'pending', 'processing', 'ready', 'completed', 'failed', 'rejected'";
/** A hex SHA-256 or HMAC-SHA256 digest — the shape every other hash column uses. */
const HEX_256 = "~ '^[0-9a-f]{64}$'";

export class CreateMfaAndDataRequests1789000500000 implements MigrationInterface {
  name = 'CreateMfaAndDataRequests1789000500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // `AUTH-6`'s restore link is a third `user_tokens` purpose. It cannot be a
    // session-authenticated route — a deleted account cannot authenticate —
    // so the link is the credential, under the same hashed/expiring/single-use
    // rules as the other two. The CHECK is replaced rather than dropped: a
    // closed set that is briefly open is a set that a concurrent write can
    // escape.
    await queryRunner.query(
      `ALTER TABLE user_tokens DROP CONSTRAINT IF EXISTS user_tokens_purpose_check`,
    );
    await queryRunner.query(
      `ALTER TABLE user_tokens ADD CONSTRAINT user_tokens_purpose_check
         CHECK (purpose IN ('email_verification', 'password_reset', 'account_restore'))`,
    );

    await queryRunner.query(`
      CREATE TABLE user_totp (
        user_id           uuid        NOT NULL,
        secret_encrypted  bytea       NOT NULL,
        confirmed_at      timestamptz,
        expires_at        timestamptz NOT NULL,
        last_used_counter bigint,
        created_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_totp_pkey PRIMARY KEY (user_id),
        CONSTRAINT user_totp_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT user_totp_counter_check CHECK (last_used_counter IS NULL OR last_used_counter >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE user_passkeys (
        id            uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id       uuid        NOT NULL,
        credential_id text        NOT NULL,
        public_key    bytea       NOT NULL,
        sign_count    bigint      NOT NULL DEFAULT 0,
        aaguid        text,
        device_type   text        NOT NULL,
        backed_up     boolean     NOT NULL DEFAULT false,
        attachment    text,
        transports    text[]      NOT NULL DEFAULT '{}'::text[],
        label         text        NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now(),
        last_used_at  timestamptz,
        CONSTRAINT user_passkeys_pkey PRIMARY KEY (id),
        CONSTRAINT user_passkeys_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT user_passkeys_device_type_check CHECK (device_type IN (${PASSKEY_DEVICE_TYPES})),
        CONSTRAINT user_passkeys_attachment_check
          CHECK (attachment IS NULL OR attachment IN (${PASSKEY_ATTACHMENTS})),
        CONSTRAINT user_passkeys_sign_count_check CHECK (sign_count >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX user_passkeys_credential_id_key ON user_passkeys (credential_id)`,
    );
    await queryRunner.query(`CREATE INDEX user_passkeys_user_idx ON user_passkeys (user_id)`);

    await queryRunner.query(`
      CREATE TABLE user_recovery_codes (
        id         uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id    uuid        NOT NULL,
        code_hash  text        NOT NULL,
        used_at    timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_recovery_codes_pkey PRIMARY KEY (id),
        CONSTRAINT user_recovery_codes_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT user_recovery_codes_hash_shape_check CHECK (code_hash ${HEX_256})
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX user_recovery_codes_hash_key ON user_recovery_codes (code_hash)`,
    );
    await queryRunner.query(
      `CREATE INDEX user_recovery_codes_user_idx ON user_recovery_codes (user_id, used_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE data_requests (
        id                  uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id             uuid,
        kind                text        NOT NULL,
        status              text        NOT NULL DEFAULT 'pending',
        subject_index       text,
        subject_encrypted   bytea,
        requested_ip_hash   text,
        object_key          text,
        download_token_hash text,
        download_expires_at timestamptz,
        size_bytes          bigint,
        note                text,
        handled_by          uuid,
        requested_at        timestamptz NOT NULL DEFAULT now(),
        completed_at        timestamptz,
        CONSTRAINT data_requests_pkey PRIMARY KEY (id),
        CONSTRAINT data_requests_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT data_requests_kind_check CHECK (kind IN (${DATA_REQUEST_KINDS})),
        CONSTRAINT data_requests_status_check CHECK (status IN (${DATA_REQUEST_STATUSES})),
        CONSTRAINT data_requests_subject_index_check
          CHECK (subject_index IS NULL OR subject_index ${HEX_256}),
        CONSTRAINT data_requests_download_token_check
          CHECK (download_token_hash IS NULL OR download_token_hash ${HEX_256}),
        -- An export and an erasure act on an account; only a recovery request
        -- may name none, because its whole premise is somebody who cannot sign
        -- in. Making that a CHECK stops an export ever being created detached.
        CONSTRAINT data_requests_subject_required_check
          CHECK (user_id IS NOT NULL OR kind = 'recovery'),
        -- A live download needs all three of its parts. Two of them without the
        -- third is a link that either never expires or points nowhere.
        CONSTRAINT data_requests_download_complete_check
          CHECK (
            (download_token_hash IS NULL AND download_expires_at IS NULL)
            OR (download_token_hash IS NOT NULL AND download_expires_at IS NOT NULL
                AND object_key IS NOT NULL)
          )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX data_requests_user_idx ON data_requests (user_id, requested_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX data_requests_status_idx ON data_requests (status, requested_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX data_requests_subject_idx ON data_requests (subject_index)`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN user_totp.secret_encrypted IS 'AES-256-GCM envelope, AAD "user_totp.secret". Key: PII_ENCRYPTION_KEY_PATH. Encrypted rather than hashed because the server recomputes codes from it.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN user_totp.last_used_counter IS 'RFC 6238 time step of the last accepted code. A code at or below it is a replay and is refused.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN user_passkeys.public_key IS 'COSE public key. Not a secret: the private half never leaves the authenticator.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN user_passkeys.backed_up IS 'The authenticator''s BS flag. False on a single-device credential, which dies with the hardware (PRD AUTH-4 biometric fallback).'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN user_recovery_codes.code_hash IS 'sha256(normalised code), hex. Unkeyed is safe here: a recovery code carries 125 bits of entropy.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN data_requests.subject_encrypted IS 'AES-256-GCM envelope, AAD "data_requests.subject". The identifier a recovery request claimed.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN data_requests.subject_index IS 'Deterministic HMAC-SHA256 blind index of the claimed identifier. The only way to search the queue by address or number.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN data_requests.download_token_hash IS 'sha256 of the single-use token in the emailed link. The signed URL is minted only after it verifies.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS data_requests`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_recovery_codes`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_passkeys`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_totp`);

    // Outstanding restore links would violate the narrower CHECK, so they are
    // consumed rather than left to fail the `ALTER`. Consuming is the honest
    // reversal: the feature that issued them is being removed, and a link that
    // cannot work should not look live.
    await queryRunner.query(
      `UPDATE user_tokens SET consumed_at = now()
         WHERE purpose = 'account_restore' AND consumed_at IS NULL`,
    );
    await queryRunner.query(`DELETE FROM user_tokens WHERE purpose = 'account_restore'`);
    await queryRunner.query(
      `ALTER TABLE user_tokens DROP CONSTRAINT IF EXISTS user_tokens_purpose_check`,
    );
    await queryRunner.query(
      `ALTER TABLE user_tokens ADD CONSTRAINT user_tokens_purpose_check
         CHECK (purpose IN ('email_verification', 'password_reset'))`,
    );
  }
}
