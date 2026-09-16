/**
 * The notification schema against a real PostgreSQL and a real Cassandra.
 *
 * Everything here needs the containers and cannot be established any other way:
 *
 *  - the migration applies, seeds the whole catalogue with only the Account
 *    family enabled, and reverts cleanly;
 *  - the CHECK constraints refuse what they say they refuse — an unknown
 *    channel, an unknown category, an `address_hash` that is not a SHA-256, and
 *    an enabled template with an empty body;
 *  - the unique index really makes an inbox delivery idempotent, which is what a
 *    redelivered BullMQ job depends on;
 *  - the CQL migration creates both delivery-log tables, is idempotent, and
 *    clusters the recipient partition newest first.
 *
 * The pipeline itself — a trigger through five workers to a real inbox — is
 * `notification-pipeline.integration.test.ts`, which needs the schema this file
 * asserts and so does not re-assert it.
 */

import { randomUUID } from 'node:crypto';

import { Client } from 'cassandra-driver';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NOTIFICATION_TEMPLATES } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { addressHash } from '../../src/modules/notification/address.js';
import { InboxItemRow } from '../../src/modules/notification/entities/inbox-item.entity.js';
import { NotificationTemplate } from '../../src/modules/notification/entities/notification-template.entity.js';
import { templateDefaultRows } from '../../src/modules/notification/seed/notification-template-defaults.js';

const KEYSPACE = process.env['CASSANDRA_KEYSPACE_CORE'] ?? 'jeiger_core';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

let dataSource: DataSource;
let cassandra: Client;

beforeAll(async () => {
  dataSource = new DataSource({
    ...dataSourceOptionsFrom(env),
    entities: [NotificationTemplate, InboxItemRow],
  });
  await dataSource.initialize();

  cassandra = new Client({
    contactPoints: [process.env['CASSANDRA_CONTACT_POINTS'] ?? ''],
    localDataCenter: process.env['CASSANDRA_LOCAL_DATACENTER'] ?? 'dc1',
    keyspace: KEYSPACE,
    credentials: {
      username: process.env['CASSANDRA_USERNAME'] ?? '',
      password: process.env['CASSANDRA_PASSWORD'] ?? '',
    },
    protocolOptions: { port: Number(process.env['CASSANDRA_PORT'] ?? 9042) },
  });
  await cassandra.connect();
  await new CqlMigrationRunner(cassandra).run(KEYSPACE, cqlMigrationsFor('core'));
}, 180_000);

afterAll(async () => {
  await cassandra.shutdown();
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // Every test starts from a freshly applied schema, and the migrations are
  // applied by hand rather than through `runMigrations` — as `config` and
  // `flags` do. Two reasons: the suite shares one database with the other
  // integration files, so a `migrations` table left behind by any of them would
  // make `runMigrations` a no-op; and the migration itself is under test, so it
  // has to run every time rather than once.
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  try {
    // `config` first: `notification_templates`' audit trail lives in
    // `admin_audit`, which that migration creates.
    await new CreateConfigAndAdminAudit1789000000000().up(runner);
    await new CreateNotificationTables1789000200000().up(runner);
  } finally {
    await runner.release();
  }
});

/** Applies the notification migration's `down`, for the revert assertion. */
async function undoNotificationMigration(): Promise<void> {
  const runner = dataSource.createQueryRunner();
  try {
    await new CreateNotificationTables1789000200000().down(runner);
  } finally {
    await runner.release();
  }
}

/*
 * ---------------------------------------------------------------------------
 * Schema
 * ---------------------------------------------------------------------------
 */

describe('the notification migration', () => {
  it('creates the four tables and seeds the whole catalogue', async () => {
    const tables = (await dataSource.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = ANY($1)`,
      [['notification_templates', 'notification_preferences', 'suppression_list', 'inbox_items']],
    )) as { table_name: string }[];
    expect(tables).toHaveLength(4);

    const [{ count }] = (await dataSource.query(
      'SELECT count(*)::int AS count FROM notification_templates',
    )) as [{ count: number }];
    expect(count).toBe(templateDefaultRows().length);
  });

  it('seeds exactly the templates that ship with copy enabled, and the rest off', async () => {
    const [{ enabled }] = (await dataSource.query(
      `SELECT count(*)::int AS enabled FROM notification_templates WHERE enabled = true`,
    )) as [{ enabled: number }];
    const expected = templateDefaultRows().filter((row) => row.enabled).length;

    expect(enabled).toBe(expected);

    // The rule is "copy ships with the prompt that fires the trigger", so the
    // enabled set is derived from the catalogue's `placeholder` flag rather
    // than pinned to one family: P09 shipped the Account keys and P19 shipped
    // `business.submission_verify`, whose link an add-a-business submission
    // cannot be verified without.
    const rows = (await dataSource.query(
      `SELECT key FROM notification_templates WHERE enabled = true ORDER BY key`,
    )) as { key: string }[];
    const implemented = new Set(
      NOTIFICATION_TEMPLATES.filter((definition) => !definition.placeholder).map(
        (definition) => definition.key,
      ),
    );
    expect(new Set(rows.map((row) => row.key))).toEqual(implemented);
  });

  it('reverts cleanly, so a bad deploy can be rolled back', async () => {
    await undoNotificationMigration();
    const tables = (await dataSource.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'notification_templates'`,
    )) as unknown[];
    expect(tables).toHaveLength(0);
  });

  it('refuses to enable a template with an empty body', async () => {
    // The constraint is what stops an administrator enabling a placeholder
    // before writing the copy, so the test *creates* the condition rather than
    // relying on which templates happen to be empty. It used to enable
    // `new.event_invitation` and expect a refusal, which stopped being a
    // refusal the moment P46 wrote that template's copy (`invitation-copy.ts`):
    // the row has a body now, enabling it is legal, and the assertion had
    // quietly become a claim about the seed rather than about the constraint.
    await expect(
      dataSource.query(
        `UPDATE notification_templates SET enabled = true, body = ''
          WHERE key = 'new.event_invitation' AND channel = 'email'`,
      ),
    ).rejects.toThrow(/notification_templates_enabled_has_body/u);
  });

  it('refuses a channel and a category outside their closed sets', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO notification_templates (key, channel, locale, body)
         VALUES ('account.otp', 'voice', 'en', 'x')`,
      ),
    ).rejects.toThrow(/notification_templates_channel_check/u);

    await expect(
      dataSource.query(
        `INSERT INTO notification_preferences (user_id, category)
         VALUES ($1, 'nonsense')`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/notification_preferences_category_check/u);
  });

  it('refuses a suppression entry that is not a SHA-256', async () => {
    // The column holding a plaintext address by accident is the failure this
    // table is shaped to make impossible.
    await expect(
      dataSource.query(
        `INSERT INTO suppression_list (channel, address_hash, reason)
         VALUES ('email', 'ada@example.org', 'bounce')`,
      ),
    ).rejects.toThrow(/suppression_list_address_hash_check/u);

    await expect(
      dataSource.query(
        `INSERT INTO suppression_list (channel, address_hash, reason)
         VALUES ('email', $1, 'bounce')`,
        [addressHash('email', 'ada@example.org')],
      ),
    ).resolves.toBeDefined();
  });

  it('makes an inbox delivery idempotent per notification and user', async () => {
    // BullMQ redelivers a job whose worker died mid-run; without the unique
    // index that redelivery is a second copy in the user's inbox.
    const notificationId = randomUUID();
    const userId = randomUUID();
    const insert = `INSERT INTO inbox_items
        (user_id, template_key, category, title, body, notification_id)
      VALUES ($1, 'account.registration', 'account', 'Welcome', 'Hi', $2)`;

    await dataSource.query(insert, [userId, notificationId]);
    await expect(dataSource.query(insert, [userId, notificationId])).rejects.toThrow(
      /inbox_items_notification_user_key/u,
    );
  });
});

describe('the CQL migration', () => {
  it('creates both delivery-log tables in the core keyspace', async () => {
    const result = await cassandra.execute(
      `SELECT table_name FROM system_schema.tables WHERE keyspace_name = ?`,
      [KEYSPACE],
      { prepare: true },
    );
    const names = new Set(result.rows.map((row) => String(row['table_name'])));
    expect(names.has('notification_log')).toBe(true);
    expect(names.has('notification_log_by_id')).toBe(true);
  });

  it('is idempotent, because there is no revert', async () => {
    const applied = await new CqlMigrationRunner(cassandra).run(KEYSPACE, cqlMigrationsFor('core'));
    expect(applied).toEqual([]);
  });

  it('clusters the recipient partition newest first', async () => {
    const result = await cassandra.execute(
      `SELECT column_name, clustering_order, kind FROM system_schema.columns
        WHERE keyspace_name = ? AND table_name = 'notification_log'`,
      [KEYSPACE],
      { prepare: true },
    );
    const sentAt = result.rows.find((row) => String(row['column_name']) === 'sent_at');
    expect(String(sentAt?.['kind'])).toBe('clustering');
    expect(String(sentAt?.['clustering_order'])).toBe('desc');
  });
});
