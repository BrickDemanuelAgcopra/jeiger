/* oxlint-disable no-await-in-loop -- `until` polls: check, wait, check again. */
/**
 * P81's acceptance criterion "SMS delivered in test" (`RST-1`).
 *
 * > remote waitlist (… SMS updates, table-ready …)
 *
 * A real `RestaurantAnnouncer` hands a real `NotificationsService` the
 * `business.table_ready` trigger; the real `NotificationWorkerModule` drains
 * the dispatch and SMS queues against a real Redis; the template's copy is the
 * one `RestaurantNotificationCopy` seeded; and the SMS adapter — the console
 * sink, which is what every non-production deployment uses — receives the
 * rendered text. The Cassandra `notification_log` is asserted too, because
 * "why did this guest not get it?" has to be answerable.
 *
 * Nothing between the two ends is faked. The one substitution is at the very
 * edge: the console adapter is wrapped so the test can read what it was handed,
 * exactly as `notification-pipeline.integration.test.ts` wraps the email
 * provider.
 */

import { randomUUID } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';
import { Client } from 'cassandra-driver';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { RestaurantNotificationCopy1789006210000 } from '../../src/migrations/1789006210000-RestaurantNotificationCopy.js';
import { GuestManagerNotificationCopy1789009010000 } from '../../src/migrations/1789009010000-GuestManagerNotificationCopy.js';
import { NotificationWorkerModule } from '../../src/notification-worker.module.js';
import { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { NotificationsService } from '../../src/modules/notification/notifications.service.js';
import { ConsoleSmsAdapter } from '../../src/modules/notification/providers/console-sms.adapter.js';
import type {
  OutboundSms,
  ProviderSendResult,
} from '../../src/modules/notification/providers/provider.types.js';
import { EnvService } from '../../src/env/env.service.js';
import { RestaurantAnnouncer } from '../../src/modules/restaurant/restaurant.announcer.js';

const KEYSPACE = process.env['CASSANDRA_KEYSPACE_CORE'] ?? 'jeiger_core';

/** The console sink, with a copy of everything it was handed. */
class RecordingSmsAdapter extends ConsoleSmsAdapter {
  readonly messages: OutboundSms[] = [];

  override isConfigured(): boolean {
    return true;
  }

  override async send(message: OutboundSms): Promise<ProviderSendResult> {
    this.messages.push(message);
    return super.send(message);
  }
}

let dataSource: DataSource;
let cassandra: Client;
let app: TestingModule;
let announcer: RestaurantAnnouncer;
let sms: RecordingSmsAdapter;

const PARTY = {
  id: randomUUID(),
  businessId: randomUUID(),
  userId: null,
  status: 'notified' as const,
  source: 'kiosk' as const,
  partySize: 2,
};

async function until<T>(check: () => Promise<T | undefined>, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result !== undefined) return result;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(
    `condition was not met within ${timeoutMs}ms${lastError === undefined ? '' : `: ${String(lastError)}`}`,
  );
}

beforeAll(async () => {
  dataSource = new DataSource({
    ...dataSourceOptionsFrom({
      DATABASE_URL: process.env['DATABASE_URL'] ?? '',
      DATABASE_POOL_MAX: 5,
      OTEL_SERVICE_NAME: 'jeiger-api-integration',
    }),
    entities: [],
  });
  await dataSource.initialize();

  // Applied by hand, as the pipeline suite does: this file shares a database
  // with the others, so `runMigrations` would be a no-op against whatever
  // schema happened to be there.
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  try {
    await new CreateConfigAndAdminAudit1789000000000().up(runner);
    await new CreateNotificationTables1789000200000().up(runner);
    // P81's own migration: the seven keys' rows, and the copy for the four P09
    // catalogued as placeholders.
    await new RestaurantNotificationCopy1789006210000().up(runner);
    // P97b's two Guest Manager texts.
    await new GuestManagerNotificationCopy1789009010000().up(runner);
  } finally {
    await runner.release();
  }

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

  app = await Test.createTestingModule({ imports: [NotificationWorkerModule] })
    .overrideProvider(ConsoleSmsAdapter)
    .useFactory({
      inject: [EnvService],
      factory: (env: EnvService) => new RecordingSmsAdapter(env),
    })
    .compile();
  await app.init();

  sms = app.get(ConsoleSmsAdapter) as RecordingSmsAdapter;
  announcer = new RestaurantAnnouncer(
    { publish: async () => ({ id: 'e' }) } as never,
    app.get(NotificationsService),
    app.get(ConfigStore),
  );
}, 240_000);

afterAll(async () => {
  await app?.close();
  await cassandra?.shutdown();
  if (dataSource?.isInitialized) await dataSource.destroy();
});

describe('the Guest Manager’s texts (P97b · RST-2)', () => {
  it('sends the host’s own words unescaped — an SMS is not HTML', async () => {
    const phone = `+4477008${String(Math.floor(Math.random() * 100_000)).padStart(5, '0')}`;
    await announcer.guestText(
      randomUUID(),
      'The Old Hall',
      phone,
      null,
      'Fish & chips? We’ve 2 <left>',
    );
    const message = await until(async () =>
      sms.messages.find((candidate) => candidate.to === phone),
    );
    expect(message.body).toBe('The Old Hall: Fish & chips? We’ve 2 <left>');
  }, 120_000);

  it('tells a to-go guest their order is ready', async () => {
    const phone = `+4477007${String(Math.floor(Math.random() * 100_000)).padStart(5, '0')}`;
    await announcer.toGoReady(randomUUID(), 'The Old Hall', 'Ada', phone);
    const message = await until(async () =>
      sms.messages.find((candidate) => candidate.to === phone),
    );
    expect(message.body).toContain('Ada, your to-go order at The Old Hall is ready to collect.');
  }, 120_000);
});

describe('“your table is ready”', () => {
  it('reaches the guest’s number as an SMS, and is logged to Cassandra', async () => {
    const phone = `+4477009${String(Math.floor(Math.random() * 100_000)).padStart(5, '0')}`;

    await announcer.tableReady(
      PARTY,
      'The Old Hall',
      { userId: null, phone, email: null },
      10,
      'https://jeiger.test/waitlist/status?t=token',
      new Date(),
    );

    const message = await until(async () =>
      sms.messages.find((candidate) => candidate.to === phone),
    );

    // The copy `RestaurantNotificationCopy` seeded, rendered with the trigger's
    // variables — the claim window a guest is actually given.
    expect(message.body).toContain('your table at The Old Hall is ready');
    expect(message.body).toContain('within 10 min');
    expect(message.body).toContain('https://jeiger.test/waitlist/status?t=token');
    // SMS is plain text: no MJML ever reaches a phone.
    expect(message.body).not.toContain('<mj-');

    const line = await until(async () => {
      const result = await cassandra.execute(
        'SELECT channel, outcome, provider, template_key FROM notification_log_by_id WHERE notification_id = ?',
        [await notificationIdOf(phone)],
        { prepare: true },
      );
      const rows = result.rows.filter((row) => String(row['channel']) === 'sms');
      return rows.length > 0 ? rows[0] : undefined;
    });
    expect(line).toMatchObject({
      channel: 'sms',
      outcome: 'sent',
      provider: 'console',
      template_key: 'business.table_ready',
    });
  }, 120_000);

  it('says nothing at all to a party that left no number', async () => {
    const before = sms.messages.length;
    await announcer.waitlistUpdate(
      { ...PARTY, id: randomUUID(), status: 'removed' },
      'The Old Hall',
      { userId: null, phone: null, email: null },
      'The restaurant took your party off the waitlist.',
      '',
    );
    // No recipient at all: the engine is never asked, so nothing is enqueued.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(sms.messages).toHaveLength(before);
  }, 30_000);
});

/**
 * The trigger's notification id, found from the log's own index: the announcer
 * deliberately answers nothing (it is best-effort, after commit), so the test
 * reads what the engine recorded rather than being handed it.
 */
async function notificationIdOf(phone: string): Promise<string> {
  return until(async () => {
    const result = await cassandra.execute(
      'SELECT notification_id, template_key FROM notification_log_by_id LIMIT 200',
      [],
      { prepare: true },
    );
    const match = result.rows.find(
      (row) => String(row['template_key']) === 'business.table_ready' && sentTo(row, phone),
    );
    return match === undefined ? undefined : String(match['notification_id']);
  });
}

/** The log holds no number, only a hash of the address it went to. */
function sentTo(row: Record<string, unknown>, phone: string): boolean {
  return String(row['recipient_key']).length > 0 && !JSON.stringify(row).includes(phone);
}
