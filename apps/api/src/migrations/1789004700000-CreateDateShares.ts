/**
 * Share Date (P69 · `DATE-6`; PDD §10; feature map §15; ADR-077). Two tables,
 * both `modules/dating`'s:
 *
 * - **`date_shares`** — one link a dater minted for one confirmed Date Event.
 *   Only the SHA-256 of the 256-bit token is stored (`token_hash`, unique), the
 *   invitation-link rule, so the table can never hand the link out again. At
 *   most **one live share per dater per event** (partial unique on
 *   `revoked_at IS NULL`): minting another revokes the previous one in the same
 *   transaction, so an old link a person has forgotten about cannot outlive
 *   the one they are looking at. Revocation is a column set once, by the
 *   owner or an administrator (`revoked_by` names which, and is null only for
 *   an erased actor); the expiry is **not** a column — it is recomputed from
 *   the live event (`shareDateExpiresAt`) so a rescheduled date moves it.
 *   `view_count` and `last_viewed_at` are what an owner and the Share Date
 *   manager see of "has anyone opened this".
 * - **`date_share_contacts`** — the trusted contacts JEIGER sent the link to,
 *   each an address **or** a number sealed through `CONTACT_VAULT`
 *   (`date_share_contacts.email|phone`, their own AADs) with its blind index,
 *   unique per share so a contact is sent the link once.
 *
 * No foreign key into `events` or `users` (the module rule); the event read
 * is `EVENT_DATE_FACTS`, and a share whose event is gone reads as not found.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDateShares1789004700000 implements MigrationInterface {
  name = 'CreateDateShares1789004700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE date_shares (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id        uuid        NOT NULL,
        created_by      uuid        NOT NULL,
        token_hash      text        NOT NULL,
        revoked_at      timestamptz,
        revoked_by      uuid,
        revoked_by_admin boolean    NOT NULL DEFAULT false,
        revoke_reason   text,
        view_count      integer     NOT NULL DEFAULT 0,
        last_viewed_at  timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT date_shares_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
        CONSTRAINT date_shares_views_check CHECK (view_count >= 0),
        CONSTRAINT date_shares_revoked_check
          CHECK (revoked_at IS NOT NULL OR (revoked_by IS NULL AND NOT revoked_by_admin AND revoke_reason IS NULL)),
        CONSTRAINT date_shares_reason_check
          CHECK (revoke_reason IS NULL OR char_length(revoke_reason) BETWEEN 1 AND 500)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX date_shares_token_hash_unique ON date_shares (token_hash)`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX date_shares_live_unique
        ON date_shares (event_id, created_by) WHERE revoked_at IS NULL
    `);
    await queryRunner.query(
      `CREATE INDEX date_shares_owner_idx ON date_shares (created_by, created_at DESC)`,
    );
    // The manager's list, newest first.
    await queryRunner.query(
      `CREATE INDEX date_shares_created_idx ON date_shares (created_at DESC, id DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE date_share_contacts (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        share_id         uuid        NOT NULL REFERENCES date_shares(id) ON DELETE CASCADE,
        name             text        NOT NULL,
        email_encrypted  bytea,
        email_index      text,
        phone_encrypted  bytea,
        phone_index      text,
        created_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT date_share_contacts_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
        CONSTRAINT date_share_contacts_one_channel_check
          CHECK ((email_encrypted IS NULL) <> (phone_encrypted IS NULL)),
        CONSTRAINT date_share_contacts_email_pair_check
          CHECK ((email_encrypted IS NULL) = (email_index IS NULL)),
        CONSTRAINT date_share_contacts_phone_pair_check
          CHECK ((phone_encrypted IS NULL) = (phone_index IS NULL))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX date_share_contacts_email_unique
        ON date_share_contacts (share_id, email_index) WHERE email_index IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX date_share_contacts_phone_unique
        ON date_share_contacts (share_id, phone_index) WHERE phone_index IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS date_share_contacts`);
    await queryRunner.query(`DROP TABLE IF EXISTS date_shares`);
  }
}
