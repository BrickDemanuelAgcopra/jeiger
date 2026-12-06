/* oxlint-disable no-await-in-loop -- `until` polls: the whole point is to check,
   wait, and check again, which is sequential by definition. */
/**
 * P09's acceptance criteria, end to end.
 *
 * > integration test sends an email through the pipeline to Mailpit and logs to
 * > Cassandra; throttling and suppression tests; provider failover test
 * > (primary adapter throws → secondary delivers).
 *
 * A trigger goes in one end of the real `NotificationWorkerModule`, five real
 * BullMQ workers drain it against a real Redis, the SMTP adapter opens a real
 * authenticated session, and Mailpit reports what arrived. Nothing between the
 * two ends is faked — which is the point: a mock at any layer would prove a
 * different thing than "an email arrives".
 *
 * The failover suite is the one exception, and only at the edge: the *primary*
 * adapter is a fake that throws, because no test can make SendGrid fail on
 * demand. The secondary is the real SMTP adapter and the assertion is still a
 * message in a real inbox.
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
import { NotificationWorkerModule } from '../../src/notification-worker.module.js';
import { addressHash } from '../../src/modules/notification/address.js';
import { NotificationsService } from '../../src/modules/notification/notifications.service.js';
import { EmailProviderRegistry } from '../../src/modules/notification/providers/email-provider.registry.js';
import { SmtpEmailAdapter } from '../../src/modules/notification/providers/smtp-email.adapter.js';
import { NotificationMetrics } from '../../src/modules/notification/notification-metrics.js';
import { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { EnvService } from '../../src/env/env.service.js';
import type {
  EmailProvider,
  OutboundEmail,
  ProviderSendResult,
} from '../../src/modules/notification/providers/provider.types.js';
import { openIntegrationGate } from '../support/integration-gate.js';

const KEYSPACE = process.env['CASSANDRA_KEYSPACE_CORE'] ?? 'jeiger_core';
const MAILPIT = process.env['MAILPIT_API_URL'] ?? '';

/** An adapter that always fails, standing in for a provider outage. */
class FailingEmailProvider implements EmailProvider {
  readonly name = 'sendgrid';
  attempts = 0;

  isConfigured(): boolean {
    return true;
  }

  send(_message: OutboundEmail): Promise<ProviderSendResult> {
    this.attempts += 1;
    return Promise.reject(new Error('502 Bad Gateway from the primary provider'));
  }
}

const failingPrimary = new FailingEmailProvider();

let dataSource: DataSource;
let cassandra: Client;
let app: TestingModule;
let notifications: NotificationsService;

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

  // Applied by hand rather than through `runMigrations`, as the other
  // integration files do: the suite shares one database, so a `migrations` table
  // another file left behind would make `runMigrations` a no-op and this suite
  // would run against whatever schema happened to be there.
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  try {
    await new CreateConfigAndAdminAudit1789000000000().up(runner);
    await new CreateNotificationTables1789000200000().up(runner);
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
    // The one substitution: a primary that throws, in front of the *real* SMTP
    // adapter. Nobody can make SendGrid fail on demand, and the property under
    // test — "the next provider delivers" — is the registry's, not SendGrid's.
    .overrideProvider(EmailProviderRegistry)
    .useFactory({
      inject: [EnvService, ConfigStore, NotificationMetrics, SmtpEmailAdapter],
      factory: (
        env: EnvService,
        config: ConfigStore,
        metrics: NotificationMetrics,
        smtp: SmtpEmailAdapter,
      ) =>
        new EmailProviderRegistry(
          env,
          config,
          metrics,
          [failingPrimary, smtp],
          openIntegrationGate(),
        ),
    })
    .compile();

  await app.init();
  notifications = app.get(NotificationsService);

  // The default order puts `smtp` first (TASK-112); this row puts the failing
  // `sendgrid` ahead of it, so the chain is `[failingPrimary, smtp]` — the
  // failover chain the last suite asserts on.
  await dataSource.query(
    `INSERT INTO config (key, scope, value_json) VALUES
       ('notification.email_provider_order', 'global', $1::jsonb)
     ON CONFLICT (key, scope) DO UPDATE SET value_json = EXCLUDED.value_json`,
    [JSON.stringify(['sendgrid', 'smtp'])],
  );
}, 240_000);

afterAll(async () => {
  await app?.close();
  await cassandra?.shutdown();
  if (dataSource?.isInitialized) await dataSource.destroy();
});

/*
 * ---------------------------------------------------------------------------
 * Mailpit
 * ---------------------------------------------------------------------------
 */

interface MailpitSummary {
  readonly ID: string;
  readonly Subject: string;
  readonly To: { readonly Address: string }[];
}

/** Every message Mailpit has for one address. */
async function inboxOf(address: string): Promise<MailpitSummary[]> {
  const response = await fetch(
    `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${address}`)}`,
  );
  if (!response.ok) throw new Error(`Mailpit search failed: ${response.status}`);
  const body = (await response.json()) as { messages?: MailpitSummary[] };
  return body.messages ?? [];
}

/** The full message, with both bodies. */
async function messageBody(id: string): Promise<{ HTML: string; Text: string }> {
  const response = await fetch(`${MAILPIT}/api/v1/message/${id}`);
  if (!response.ok) throw new Error(`Mailpit fetch failed: ${response.status}`);
  return (await response.json()) as { HTML: string; Text: string };
}

/**
 * Poll until an assertion holds, or give up.
 *
 * The pipeline is genuinely asynchronous — the trigger returns once the dispatch
 * job is *enqueued* — so an integration test has to wait for the workers rather
 * than sleep a guessed interval. 60ms is short enough that the common case costs
 * nothing and long enough not to spin.
 */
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

/** Every delivery-log line for one send, keyed by channel. */
async function deliveryLog(notificationId: string): Promise<Map<string, Record<string, unknown>>> {
  const result = await cassandra.execute(
    'SELECT * FROM notification_log_by_id WHERE notification_id = ?',
    [notificationId],
    { prepare: true },
  );
  return new Map(result.rows.map((row) => [String(row['channel']), { ...row }]));
}

/** A fresh address per test, so one inbox query cannot see another's mail. */
function freshAddress(): string {
  return `ada-${randomUUID()}@example.test`;
}

/*
 * ---------------------------------------------------------------------------
 * The pipeline
 * ---------------------------------------------------------------------------
 */

describe('the PDD §12 pipeline', () => {
  it('sends an email through the pipeline to Mailpit and logs to Cassandra', async () => {
    const email = freshAddress();
    const userId = randomUUID();

    const { notificationId } = await notifications.trigger({
      templateKey: 'account.verification',
      recipients: [{ userId, email, displayName: 'Ada', locale: 'en' }],
      variables: {
        displayName: 'Ada',
        verifyUrl: 'https://jeiger.com/verify/abc',
        expiresInHours: 24,
      },
      idempotencyKey: `verify:${userId}`,
    });

    const [summary] = await until(async () => {
      const messages = await inboxOf(email);
      return messages.length > 0 ? messages : undefined;
    });

    // The subject was rendered from the template's Handlebars source…
    expect(summary?.Subject).toBe('Confirm your email to finish setting up JEIGER');

    const body = await messageBody(summary?.ID ?? '');
    // …the body went through MJML, so it is a real HTML email…
    expect(body.HTML).toContain('Confirm my email');
    expect(body.HTML).toContain('https://jeiger.com/verify/abc');
    expect(body.HTML).toMatch(/<!doctype html>/iu);
    // …and it carries the plain-text alternative every message gets.
    expect(body.Text).toContain('Confirm my email');
    expect(body.Text).not.toContain('<mj-');

    const log = await until(async () => {
      const lines = await deliveryLog(notificationId);
      return lines.size > 0 ? lines : undefined;
    });

    const line = log.get('email');
    expect(line).toMatchObject({
      outcome: 'sent',
      provider: 'smtp',
      template_key: 'account.verification',
    });
    expect(String(line?.['recipient_key'])).toBe(userId);
    // The log never holds an address, only its hash.
    expect(JSON.stringify(line)).not.toContain(email);
  }, 90_000);

  it('writes the recipient-partitioned table as well, newest first', async () => {
    const email = freshAddress();
    const userId = randomUUID();

    await notifications.trigger({
      templateKey: 'account.verification',
      recipients: [{ userId, email, displayName: 'Ada' }],
      variables: { displayName: 'Ada', verifyUrl: 'https://jeiger.com/v', expiresInHours: 24 },
    });

    const rows = await until(async () => {
      const result = await cassandra.execute(
        'SELECT * FROM notification_log WHERE recipient_key = ? LIMIT 10',
        [userId],
        { prepare: true },
      );
      return result.rows.length > 0 ? result.rows : undefined;
    });

    expect(String(rows[0]?.['address_hash'])).toBe(addressHash('email', email));
    expect(String(rows[0]?.['channel'])).toBe('email');
  }, 90_000);

  it('fans out to every channel the template has a row for', async () => {
    // `account.registration` is catalogued for `email` and `inbox`.
    const email = freshAddress();
    const userId = randomUUID();

    const { notificationId } = await notifications.trigger({
      templateKey: 'account.registration',
      recipients: [{ userId, email, displayName: 'Ada' }],
      variables: { displayName: 'Ada' },
    });

    const log = await until(async () => {
      const lines = await deliveryLog(notificationId);
      return lines.size === 2 ? lines : undefined;
    });

    expect([...log.keys()].toSorted()).toEqual(['email', 'inbox']);
    expect(log.get('inbox')).toMatchObject({ outcome: 'sent', provider: 'inbox' });

    // …and the inbox row is really in PostgreSQL, with both deep-link surfaces.
    const [item] = (await dataSource.query('SELECT * FROM inbox_items WHERE notification_id = $1', [
      notificationId,
    ])) as { title: string; link_web: string; link_app: string }[];

    expect(item?.title).toBe('Welcome to JEIGER');
    expect(item?.link_web).toBe('https://jeiger.com/profile/edit');
    expect(item?.link_app).toBe('jeiger://profile/edit');
  }, 90_000);
});

describe('suppression', () => {
  it('sends nothing to a suppressed address, and says so in the log', async () => {
    const email = freshAddress();
    const userId = randomUUID();

    await dataSource.query(
      `INSERT INTO suppression_list (channel, address_hash, reason) VALUES ('email', $1, 'complaint')`,
      [addressHash('email', email)],
    );

    const { notificationId } = await notifications.trigger({
      templateKey: 'account.verification',
      recipients: [{ userId, email, displayName: 'Ada' }],
      variables: { displayName: 'Ada', verifyUrl: 'https://jeiger.com/v', expiresInHours: 24 },
    });

    const log = await until(async () => {
      const lines = await deliveryLog(notificationId);
      return lines.size > 0 ? lines : undefined;
    });

    expect(log.get('email')).toMatchObject({ outcome: 'suppressed', provider: 'none' });
    // The assertion that matters: nothing arrived. Waited for, not assumed —
    // the log line is written before the send would have been attempted.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await inboxOf(email)).toHaveLength(0);
  }, 90_000);

  it('overrides even a transactional template', async () => {
    // `account.verification` is transactional, so it ignores a *preference* —
    // but never a suppression. Continuing to send to an address that complained
    // is what gets a sending domain blocklisted.
    const email = freshAddress();
    await dataSource.query(
      `INSERT INTO suppression_list (channel, address_hash, reason) VALUES ('email', $1, 'bounce')`,
      [addressHash('email', email)],
    );

    const { notificationId } = await notifications.trigger({
      templateKey: 'account.verification',
      recipients: [{ userId: randomUUID(), email, displayName: 'Ada' }],
      variables: { displayName: 'Ada', verifyUrl: 'https://jeiger.com/v', expiresInHours: 24 },
    });

    const log = await until(async () => {
      const lines = await deliveryLog(notificationId);
      return lines.size > 0 ? lines : undefined;
    });
    expect(log.get('email')?.['outcome']).toBe('suppressed');
  }, 90_000);
});

describe('throttling', () => {
  it('stops the second send once the template is over its limit', async () => {
    const first = freshAddress();
    const second = freshAddress();

    // One per hour, on a template nothing else in this file uses.
    await dataSource.query(
      `UPDATE notification_templates
          SET throttle_json = '{"maxPerWindow":1,"windowMinutes":60}'::jsonb
        WHERE key = 'account.deletion' AND channel = 'email'`,
    );

    const one = await notifications.trigger({
      templateKey: 'account.deletion',
      recipients: [{ userId: randomUUID(), email: first, displayName: 'Ada' }],
      variables: {
        displayName: 'Ada',
        restoreUntil: '2026-10-05',
        restoreUrl: 'https://jeiger.com/restore/1',
      },
    });

    await until(async () => {
      const lines = await deliveryLog(one.notificationId);
      return lines.get('email')?.['outcome'] === 'sent' ? lines : undefined;
    });
    expect(await inboxOf(first)).toHaveLength(1);

    const two = await notifications.trigger({
      templateKey: 'account.deletion',
      recipients: [{ userId: randomUUID(), email: second, displayName: 'Grace' }],
      variables: {
        displayName: 'Grace',
        restoreUntil: '2026-10-05',
        restoreUrl: 'https://jeiger.com/restore/2',
      },
    });

    const log = await until(async () => {
      const lines = await deliveryLog(two.notificationId);
      return lines.size > 0 ? lines : undefined;
    });

    expect(log.get('email')).toMatchObject({ outcome: 'throttled', provider: 'none' });
    expect(await inboxOf(second)).toHaveLength(0);
  }, 120_000);

  it('caps one recipient without touching another', async () => {
    const capped = freshAddress();
    const other = freshAddress();
    const cappedUser = randomUUID();

    await dataSource.query(
      `UPDATE notification_templates
          SET frequency_cap = '{"max":1,"windowMinutes":1440}'::jsonb, throttle_json = NULL
        WHERE key = 'account.security_alert' AND channel = 'email'`,
    );

    const variables = {
      displayName: 'Ada',
      eventDescription: 'A new sign-in',
      occurredAt: '2026-09-07 10:00 UTC',
      ipCity: 'Toronto',
    };

    const first = await notifications.trigger({
      templateKey: 'account.security_alert',
      recipients: [{ userId: cappedUser, email: capped, displayName: 'Ada' }],
      variables,
      channels: ['email'],
    });
    await until(async () => {
      const lines = await deliveryLog(first.notificationId);
      return lines.get('email')?.['outcome'] === 'sent' ? lines : undefined;
    });

    const second = await notifications.trigger({
      templateKey: 'account.security_alert',
      recipients: [{ userId: cappedUser, email: capped, displayName: 'Ada' }],
      variables,
      channels: ['email'],
    });
    const cappedLog = await until(async () => {
      const lines = await deliveryLog(second.notificationId);
      return lines.size > 0 ? lines : undefined;
    });
    expect(cappedLog.get('email')?.['outcome']).toBe('capped');

    // A throttle of 1 000/hour still lets one unlucky user receive a thousand;
    // the per-recipient cap is why both counters exist, and it must not spill.
    const third = await notifications.trigger({
      templateKey: 'account.security_alert',
      recipients: [{ userId: randomUUID(), email: other, displayName: 'Grace' }],
      variables: { ...variables, displayName: 'Grace' },
      channels: ['email'],
    });
    const otherLog = await until(async () => {
      const lines = await deliveryLog(third.notificationId);
      return lines.size > 0 ? lines : undefined;
    });
    expect(otherLog.get('email')?.['outcome']).toBe('sent');
  }, 120_000);
});

describe('provider failover', () => {
  it('delivers through the secondary when the primary throws', async () => {
    const email = freshAddress();
    const before = failingPrimary.attempts;

    const { notificationId } = await notifications.trigger({
      templateKey: 'account.renewal',
      recipients: [{ userId: randomUUID(), email, displayName: 'Ada' }],
      variables: {
        displayName: 'Ada',
        planName: 'Plus',
        amount: '$9.99',
        renewsOn: '2026-10-07',
        billingUrl: 'https://jeiger.com/billing',
      },
      channels: ['email'],
    });

    const [summary] = await until(async () => {
      const messages = await inboxOf(email);
      return messages.length > 0 ? messages : undefined;
    });

    expect(summary?.Subject).toBe('Your Plus plan renews on 2026-10-07');

    // The primary really was tried and really did fail…
    expect(failingPrimary.attempts).toBeGreaterThan(before);

    // …and the log attributes the delivery to the provider that succeeded.
    const log = await until(async () => {
      const lines = await deliveryLog(notificationId);
      return lines.size > 0 ? lines : undefined;
    });
    expect(log.get('email')).toMatchObject({ outcome: 'sent', provider: 'smtp' });
  }, 120_000);
});
