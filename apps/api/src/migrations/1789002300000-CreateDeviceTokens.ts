/**
 * `device_tokens` — where a push notification goes (`NOT-1`, P34 · TASK-034).
 *
 * P09 built the whole push channel except its transport and said so:
 * `providers/push.adapter.ts` reported itself unconfigured because "device
 * tokens are registered by `apps/mobile`, which does not exist yet, so every
 * push would have zero recipients". This is that table.
 *
 * ## Not `user_devices`, and the distinction is load-bearing
 *
 * `identity`'s `user_devices` is the PDD §15 *session* device binding: a
 * `device_hash`, a hashed IP, and the refresh-token family bound to them. Its
 * job is to notice that a token is being presented from somewhere it was not
 * issued. A push token answers a different question — *where does a
 * notification go* — rotates on the OS's schedule rather than at login, and is
 * read by a module that CLAUDE.md forbids from touching `identity`'s tables at
 * all. So it is a notification row, beside `notification_preferences`,
 * `suppression_list` and `inbox_items`.
 *
 * ## The token is stored in the clear, and that is a decision
 *
 * It has to be: FCM and APNs are addressed by the token itself, so a hash would
 * make the column unusable, and `PiiCipher` is deliberately not exported from
 * `identity`. The precedent is `businesses.email` — "not an account identifier,
 * which is why it is not a `PiiCipher` column". What the table does instead is
 * keep the raw value out of every index and every response: lookups go through
 * `token_hash`, and `GET /me/devices` answers with a twelve-character
 * fingerprint. A token is also not a durable secret — the OS revokes it on
 * uninstall, and possessing one without the project's FCM service account or
 * APNs signing key sends nothing.
 *
 * ## Four things the database establishes rather than trusting a service to
 *
 * 1. **One row per token, ever.** `token_hash` is `UNIQUE` across the whole
 *    table, not per user. A phone that is wiped and handed to somebody else
 *    keeps its token, and two accounts owning one token means one person's
 *    notifications arriving on another person's lock screen. The unique index
 *    is what turns that into an upsert that *moves* the row.
 * 2. **A disabled row says when and why, together.** `CHECK ((disabled_at IS
 *    NULL) = (disabled_reason IS NULL))`, the pair rule every other requested/by
 *    column here follows.
 * 3. **The dispatcher's read is a partial index.** `(user_id) WHERE disabled_at
 *    IS NULL` — the dispatcher asks for one account's *live* devices on every
 *    push, and the dead rows are kept for the settings screen and the `AUTH-6`
 *    export, so they must not be in the hot index.
 * 4. **Erasure needs no code to be correct.** `ON DELETE CASCADE` to `users`.
 *    `NotificationDataRightsContributor` deletes explicitly as well, because
 *    `AUTH-6` erasure removes the rows *before* PostgreSQL is touched, but a
 *    row surviving its account is impossible either way.
 *
 * `platform` is `ios` or `android` and nothing else: JEIGER has no Web Push
 * transport, and a `web` row would be a recipient nothing could ever deliver
 * to. `PUSH_PLATFORMS` in `@jeiger/contracts` is the same list, `satisfies`-
 * checked against `ClientPlatform`.
 *
 * Reversible: `down` drops the table. What is lost is which phones were
 * registered — every one of them re-registers on its next cold start, which is
 * the reason the app registers every time rather than once.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Lower-case hex SHA-256, the shape `user_devices.device_hash` already uses. */
const HEX_256 = `~ '^[0-9a-f]{64}$'`;

export class CreateDeviceTokens1789002300000 implements MigrationInterface {
  name = 'CreateDeviceTokens1789002300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE device_tokens (
        id              uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id         uuid        NOT NULL,
        token           text        NOT NULL,
        token_hash      text        NOT NULL,
        platform        text        NOT NULL,
        device_name     text,
        app_version     text,
        locale          text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        last_seen_at    timestamptz NOT NULL DEFAULT now(),
        disabled_at     timestamptz,
        disabled_reason text,
        CONSTRAINT device_tokens_pkey PRIMARY KEY (id),
        CONSTRAINT device_tokens_user_id_fkey FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT device_tokens_platform_check CHECK (platform IN ('ios', 'android')),
        CONSTRAINT device_tokens_token_check CHECK (length(token) BETWEEN 1 AND 4096),
        CONSTRAINT device_tokens_token_hash_check CHECK (token_hash ${HEX_256}),
        -- Property 2: when and why are one fact.
        CONSTRAINT device_tokens_disabled_pair_check
          CHECK ((disabled_at IS NULL) = (disabled_reason IS NULL)),
        CONSTRAINT device_tokens_disabled_reason_check
          CHECK (disabled_reason IS NULL OR disabled_reason IN ('unregistered', 'removed_by_user'))
      )
    `);

    // Property 1: a token belongs to at most one account at a time.
    await queryRunner.query(
      `CREATE UNIQUE INDEX device_tokens_token_hash_key ON device_tokens (token_hash)`,
    );

    // Property 3: the dispatcher's read, over live rows only.
    await queryRunner.query(
      `CREATE INDEX device_tokens_user_live_idx ON device_tokens (user_id)
         WHERE disabled_at IS NULL`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE device_tokens IS 'NOT-1 push addresses. Owned by modules/notification; not identity''s user_devices, which is the PDD §15 session binding.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN device_tokens.token IS 'Plaintext because FCM and APNs are addressed by it. Kept out of every index and every response — see token_hash and the RegisteredDevice fingerprint.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN device_tokens.token_hash IS 'SHA-256 of the token. The only column a lookup uses, and unique across the table rather than per user: a phone that changes hands must not deliver to two accounts.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN device_tokens.disabled_at IS 'Set when a provider reports the token gone (FCM UNREGISTERED, APNs 410) or the owner removes the device. The row is kept so "why did this phone stop?" is answerable and a reinstall re-activates rather than races the unique index.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS device_tokens`);
  }
}
