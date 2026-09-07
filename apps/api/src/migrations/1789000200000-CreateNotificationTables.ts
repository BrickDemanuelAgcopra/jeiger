/**
 * The notification engine's four relational tables (`NOT-1`, P09).
 *
 * PDD §5.2's abridged schema does not list them — it is explicitly abridged —
 * so the column lists come from the P09 prompt and feature map §32, and the
 * reasoning for each key and constraint is in the entity next to it.
 *
 * CHECK constraints carry the three closed sets — channel, category, suppression
 * reason — that would otherwise exist only in TypeScript. They are cheap, and
 * they hold for anything that can reach the table including a `psql` session and
 * a restored dump; the same argument `admin_audit`'s triggers and
 * `feature_flags`'s state check make. The *template key* deliberately has no
 * such constraint: the catalogue changes with every deploy that adds a trigger,
 * and a CHECK listing 52 strings would have to be rewritten by a migration each
 * time, for a value the code already refuses to fire uncatalogued.
 *
 * Every catalogued template is seeded from the same `insertTemplateDefaults`
 * that `pnpm db:seed` calls, with `ON CONFLICT DO NOTHING` — so a redeploy never
 * overwrites copy someone has edited.
 *
 * **No foreign keys to `users`.** That table arrives with P10; the columns are
 * `uuid` with the indexes the queries need, and P12 adds the constraint together
 * with the erasure sweep that has to cascade through it (AUTH-8).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { insertTemplateDefaults } from '../modules/notification/seed/notification-template-defaults.js';

export class CreateNotificationTables1789000200000 implements MigrationInterface {
  name = 'CreateNotificationTables1789000200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE notification_templates (
        key            text        NOT NULL,
        channel        text        NOT NULL,
        locale         text        NOT NULL,
        subject        text        NOT NULL DEFAULT '',
        body           text        NOT NULL DEFAULT '',
        deep_link_tpl  text,
        enabled        boolean     NOT NULL DEFAULT false,
        sender         text,
        delay_policy   jsonb       NOT NULL DEFAULT '{"kind":"immediate"}'::jsonb,
        audience_rule  jsonb       NOT NULL DEFAULT '{}'::jsonb,
        frequency_cap  jsonb,
        throttle_json  jsonb,
        version        integer     NOT NULL DEFAULT 0,
        updated_by     uuid,
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT notification_templates_pkey PRIMARY KEY (key, channel, locale),
        CONSTRAINT notification_templates_channel_check
          CHECK (channel IN ('email', 'sms', 'push', 'inbox')),
        CONSTRAINT notification_templates_version_check CHECK (version >= 0),
        -- An enabled template with an empty body would send blank messages. The
        -- seeder ships placeholders as empty *and* disabled; this is what stops
        -- an administrator enabling one before writing the copy.
        CONSTRAINT notification_templates_enabled_has_body
          CHECK (enabled = false OR length(btrim(body)) > 0)
      )
    `);

    // The engine's own lookup is by the primary key. This index serves the other
    // two readers: the admin console listing every locale of one template, and
    // the resolver falling back from `fr-CA` to the default locale.
    await queryRunner.query(
      `CREATE INDEX notification_templates_key_channel_idx
         ON notification_templates (key, channel)`,
    );

    await queryRunner.query(`
      CREATE TABLE notification_preferences (
        user_id          uuid        NOT NULL,
        category         text        NOT NULL,
        email            boolean     NOT NULL DEFAULT true,
        sms              boolean     NOT NULL DEFAULT true,
        push             boolean     NOT NULL DEFAULT true,
        inbox            boolean     NOT NULL DEFAULT true,
        marketing_opt_in boolean     NOT NULL DEFAULT false,
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT notification_preferences_pkey PRIMARY KEY (user_id, category),
        CONSTRAINT notification_preferences_category_check
          CHECK (category IN ('account', 'reviews_content', 'business', 'events', 'dating', 'new'))
      )
    `);

    // No index on user_id alone: it is the leading column of the primary key,
    // so the "every preference for this user" query already has one.

    await queryRunner.query(`
      CREATE TABLE suppression_list (
        channel             text        NOT NULL,
        address_hash        text        NOT NULL,
        reason              text        NOT NULL,
        source_template_key text,
        expires_at          timestamptz,
        created_at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT suppression_list_pkey PRIMARY KEY (channel, address_hash),
        CONSTRAINT suppression_list_channel_check
          CHECK (channel IN ('email', 'sms', 'push', 'inbox')),
        CONSTRAINT suppression_list_reason_check
          CHECK (reason IN ('bounce', 'complaint', 'unsubscribe', 'manual')),
        -- SHA-256, lower-case hex, and nothing else. The column holding a
        -- plaintext address by accident is the failure this table is shaped to
        -- make impossible.
        CONSTRAINT suppression_list_address_hash_check
          CHECK (address_hash ~ '^[0-9a-f]{64}$')
      )
    `);

    // Lets the expiry sweep find lapsed soft bounces without scanning the whole
    // list; partial, because a permanent suppression is never swept.
    await queryRunner.query(
      `CREATE INDEX suppression_list_expires_at_idx
         ON suppression_list (expires_at) WHERE expires_at IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE inbox_items (
        id              uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id         uuid        NOT NULL,
        template_key    text        NOT NULL,
        category        text        NOT NULL,
        title           text        NOT NULL,
        body            text        NOT NULL,
        link_web        text,
        link_app        text,
        notification_id uuid        NOT NULL,
        read_at         timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT inbox_items_pkey PRIMARY KEY (id),
        CONSTRAINT inbox_items_category_check
          CHECK (category IN ('account', 'reviews_content', 'business', 'events', 'dating', 'new')),
        -- One inbox item per notification per user. BullMQ redelivers a job whose
        -- worker died mid-run (ADR-003 makes every consumer at-least-once), and
        -- without this the redelivery is a second copy in the user's inbox.
        CONSTRAINT inbox_items_notification_user_key UNIQUE (notification_id, user_id)
      )
    `);

    // Exactly the inbox screen's access path: one user, newest first.
    await queryRunner.query(
      `CREATE INDEX inbox_items_user_created_idx ON inbox_items (user_id, created_at DESC)`,
    );
    // The unread badge, and the retention sweep's "read long enough ago" scan.
    await queryRunner.query(
      `CREATE INDEX inbox_items_user_unread_idx ON inbox_items (user_id) WHERE read_at IS NULL`,
    );

    await insertTemplateDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE inbox_items`);
    await queryRunner.query(`DROP TABLE suppression_list`);
    await queryRunner.query(`DROP TABLE notification_preferences`);
    await queryRunner.query(`DROP TABLE notification_templates`);
  }
}
