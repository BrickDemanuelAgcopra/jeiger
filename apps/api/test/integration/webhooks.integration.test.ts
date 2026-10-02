/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * Outbound webhooks and the provider registry against PostgreSQL and a real
 * HTTP receiver (P91c · `INT-1`; ADR-120).
 *
 * The acceptance criterion — **webhook retry + signature verification** — is
 * the second test: a receiver on `127.0.0.1` answers the first attempt `500`
 * and the second `200`, and verifies the `x-jeiger-signature` of **both** with
 * the secret the create answered, over the raw bytes it received. What else
 * only a real database shows: the tables' CHECKs, the UNIQUE key that makes a
 * redelivered event create nothing, the conditional claim, the attempt log's
 * trigger, and the error log pruning itself.
 *
 * The schema is built from **every** migration in `src/migrations` (P89).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  WEBHOOK_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  type DomainEventEnvelope,
} from '@jeiger/contracts';
import { verifyWebhookSignature } from '@jeiger/contracts/webhook-crypto';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { IntegrationStore } from '../../src/modules/config/integrations/integration.store.js';
import { WebhookDeliveryService } from '../../src/modules/notification/webhooks/webhook-delivery.service.js';
import { WebhookEndpointService } from '../../src/modules/notification/webhooks/webhook-endpoint.service.js';
import { NodeWebhookTransport } from '../../src/modules/notification/webhooks/webhook-transport.js';
import { WebhookStore } from '../../src/modules/notification/webhooks/webhook.store.js';
import { OrganizationLocationsProvider } from '../../src/modules/business/organizations/organization-locations.provider.js';
import { OrganizationStore } from '../../src/modules/business/organizations/organization.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const BUSINESS = randomUUID();
const ACTOR = randomUUID();

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

/** A receiver that answers the scripted statuses in turn and keeps what it was sent. */
class Receiver {
  answers: number[] = [];
  readonly received: { body: string; headers: IncomingHttpHeaders }[] = [];
  private server: Server | null = null;

  async start(): Promise<string> {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        this.received.push({
          body: Buffer.concat(chunks).toString('utf8'),
          headers: request.headers,
        });
        response.statusCode = this.answers.shift() ?? 200;
        response.end('ok');
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${String(port)}/hooks/jeiger`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
  }
}

class FakeVault {
  seal(field: string, value: string): Buffer {
    return Buffer.from(`${field}|${value}`);
  }
  open(field: string, envelope: Buffer): string {
    return envelope.toString().slice(field.length + 1);
  }
}

const CONFIG: Record<string, unknown> = {
  'webhooks.timeout_ms': 5_000,
  'webhooks.retry_schedule_seconds': [60, 300],
  'webhooks.max_endpoints_per_owner': 10,
  'webhooks.delivery_retention_days': 30,
};
const config = { get: async (key: string) => CONFIG[key] } as never;
const flags = { isOn: async () => true } as never;
const audit = { record: async () => undefined } as never;
const queues = { add: async () => ({ id: 'x' }) } as never;
const envOf = (allowPrivate: boolean) =>
  ({
    isProduction: false,
    optional: (key: string) =>
      key === 'WEBHOOKS_ALLOW_PRIVATE_TARGETS' ? allowPrivate : undefined,
  }) as never;

function reservationEvent(businessId = BUSINESS): DomainEventEnvelope {
  return {
    id: randomUUID(),
    version: 1,
    occurredAt: new Date().toISOString(),
    actor: { type: 'system' },
    subject: { type: 'reservation', id: randomUUID() },
    name: 'reservation.updated',
    payload: {
      reservationId: randomUUID(),
      businessId,
      userId: ACTOR,
      status: 'confirmed',
      change: 'confirmed',
      source: 'online',
      partySize: 4,
    },
  };
}

describe('outbound webhooks and the provider registry against PostgreSQL', () => {
  let dataSource: DataSource;
  let store: WebhookStore;
  const receiver = new Receiver();
  let url: string;

  const services = (allowPrivate: boolean) => {
    const vault = new FakeVault();
    const transport = new NodeWebhookTransport();
    return {
      endpoints: new WebhookEndpointService(
        store,
        config,
        flags,
        audit,
        queues,
        envOf(allowPrivate),
        vault as never,
        transport,
      ),
      deliveries: new WebhookDeliveryService(
        store,
        config,
        flags,
        queues,
        envOf(allowPrivate),
        vault as never,
        transport,
        // P101b: the real location query, so a feed's reach is proved against the schema.
        new OrganizationLocationsProvider(new OrganizationStore(dataSource), {} as never),
      ),
    };
  };

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      for (const migration of await allMigrations()) await migration.up(runner);
    } finally {
      await runner.release();
    }
    store = new WebhookStore(dataSource);
    url = await receiver.start();
  });

  afterAll(async () => {
    await receiver.stop();
    await dataSource.destroy();
  });

  it('refuses the rows the rules refuse', async () => {
    const insert = (ownerType: string, businessId: string | null, topics: string[]) =>
      dataSource.query(
        `INSERT INTO webhook_endpoints (owner_type, business_id, url, topics, secret_encrypted, secret_hint)
         VALUES ($1, $2, 'https://hooks.example.com/', $3::text[], '\\x00', 'whsec_ab')`,
        [ownerType, businessId, topics],
      );
    await expect(insert('business', null, ['gift.redeemed'])).rejects.toThrow(
      /webhook_endpoints_owner_check/u,
    );
    await expect(insert('platform', BUSINESS, ['gift.redeemed'])).rejects.toThrow(
      /webhook_endpoints_owner_check/u,
    );
    await expect(insert('business', BUSINESS, ['match.created'])).rejects.toThrow(
      /webhook_endpoints_topics_check/u,
    );
    await expect(insert('business', BUSINESS, [])).rejects.toThrow(
      /webhook_endpoints_topics_check/u,
    );
    await expect(
      dataSource.query(
        `INSERT INTO integration_providers (provider_key) VALUES ('email.postmark')`,
      ),
    ).rejects.toThrow(/integration_providers_provider_key_check/u);
  });

  it('retries a failed delivery and signs every attempt so the receiver can verify it', async () => {
    const { endpoints, deliveries } = services(true);
    const created = await endpoints.create(
      { type: 'business', businessId: BUSINESS },
      { url, topics: ['reservation.updated'] },
      { userId: ACTOR, admin: false },
    );
    const event = reservationEvent();
    const now = new Date();
    expect(await deliveries.fanOut(event, now)).toBe(1);
    // The bus delivers the event again: the UNIQUE key creates nothing.
    expect(await deliveries.fanOut(event, now)).toBe(0);
    const [row] = (await dataSource.query(
      `SELECT id, next_attempt_at FROM webhook_deliveries WHERE event_id = $1`,
      [event.id],
    )) as { id: string; next_attempt_at: Date }[];
    const deliveryId = row?.id ?? '';

    receiver.answers = [500, 200];
    const first = await deliveries.attempt(deliveryId, now, now);
    expect(first).toMatchObject({ outcome: 'retrying', statusCode: 500 });
    const retryAt = new Date(now.getTime() + 60_000);
    const pending = await store.delivery(deliveryId);
    expect(pending).toMatchObject({ status: 'pending', attempts: 1 });
    expect(pending?.nextAttemptAt?.getTime()).toBe(retryAt.getTime());

    // The first attempt's job, redelivered, claims nothing.
    expect(await deliveries.attempt(deliveryId, now, retryAt)).toEqual({ outcome: 'stale' });

    const second = await deliveries.attempt(deliveryId, retryAt, retryAt);
    expect(second).toMatchObject({ outcome: 'delivered', statusCode: 200 });

    expect(receiver.received).toHaveLength(2);
    for (const request of receiver.received) {
      const header = request.headers[WEBHOOK_SIGNATURE_HEADER];
      expect(typeof header).toBe('string');
      expect(
        verifyWebhookSignature(created.secret, request.body, header as string, new Date()),
      ).toBe(true);
      // A forged secret or a tampered body does not verify.
      expect(
        verifyWebhookSignature('whsec_forged', request.body, header as string, new Date()),
      ).toBe(false);
      expect(
        verifyWebhookSignature(created.secret, `${request.body} `, header as string, new Date()),
      ).toBe(false);
      expect(request.headers[WEBHOOK_ID_HEADER]).toBe(deliveryId);
      const body = JSON.parse(request.body) as Record<string, unknown>;
      expect(body).toMatchObject({ id: deliveryId, eventId: event.id, businessId: BUSINESS });
      expect(request.body).not.toContain(ACTOR);
    }

    const attempts = (await dataSource.query(
      `SELECT attempt, status_code, error_code FROM webhook_delivery_attempts
        WHERE delivery_id = $1 ORDER BY attempt`,
      [deliveryId],
    )) as { attempt: number; status_code: number | null; error_code: string | null }[];
    expect(attempts).toEqual([
      { attempt: 1, status_code: 500, error_code: 'http_500' },
      { attempt: 2, status_code: 200, error_code: null },
    ]);
    const final = await store.delivery(deliveryId);
    expect(final).toMatchObject({ status: 'delivered', attempts: 2, nextAttemptAt: null });

    // The attempt log is append-only.
    await expect(
      dataSource.query(
        `UPDATE webhook_delivery_attempts SET status_code = 204 WHERE delivery_id = $1`,
        [deliveryId],
      ),
    ).rejects.toThrow(/append-only/u);
  });

  /*
   * P101b · ADR-142 §2: an organization's data feed hears a listing's events
   * only while the listing is an active location of an active organization —
   * the query `WebhookDeliveryService.fanOut` asks before matching feeds.
   */
  it('feeds an organization its active locations only, signed with the feed’s secret', async () => {
    const insertOwner = (organizationId: string | null) =>
      dataSource.query(
        `INSERT INTO webhook_endpoints
           (owner_type, organization_id, url, topics, secret_encrypted, secret_hint)
         VALUES ('organization', $1, 'https://hooks.example.com/', '{gift.redeemed}', '\\x00', 'whsec_ab')`,
        [organizationId],
      );
    await expect(insertOwner(null)).rejects.toThrow(/webhook_endpoints_organization_check/u);

    const location = randomUUID();
    const [organization] = (await dataSource.query(
      `INSERT INTO business_organizations (name) VALUES ('Feed brand') RETURNING id`,
    )) as { id: string }[];
    const organizationId = organization?.id ?? '';
    await dataSource.query(
      `INSERT INTO organization_locations (organization_id, business_id) VALUES ($1, $2)`,
      [organizationId, location],
    );

    const { endpoints, deliveries } = services(true);
    const feed = await endpoints.create(
      { type: 'organization', organizationId },
      { url, topics: ['reservation.updated'] },
      { userId: ACTOR, admin: false },
    );
    expect(feed.endpoint).toMatchObject({ ownerType: 'organization', organizationId });

    const now = new Date();
    const event = reservationEvent(location);
    expect(await deliveries.fanOut(event, now)).toBe(1);
    const [row] = (await dataSource.query(`SELECT id FROM webhook_deliveries WHERE event_id = $1`, [
      event.id,
    ])) as { id: string }[];
    receiver.answers = [200];
    const before = receiver.received.length;
    expect(await deliveries.attempt(row?.id ?? '', now, now)).toMatchObject({
      outcome: 'delivered',
    });
    const request = receiver.received[before];
    expect(
      verifyWebhookSignature(
        feed.secret,
        request?.body ?? '',
        request?.headers[WEBHOOK_SIGNATURE_HEADER] as string,
        new Date(),
      ),
    ).toBe(true);

    // Suspended: nothing reaches the feed. Reinstated, then the location leaves: nothing again.
    await dataSource.query(
      `UPDATE business_organizations SET status = 'suspended', decided_at = now() WHERE id = $1`,
      [organizationId],
    );
    expect(await deliveries.fanOut(reservationEvent(location), now)).toBe(0);
    await dataSource.query(`UPDATE business_organizations SET status = 'active' WHERE id = $1`, [
      organizationId,
    ]);
    expect(await deliveries.fanOut(reservationEvent(location), now)).toBe(1);
    await dataSource.query(
      `UPDATE organization_locations SET status = 'left', ended_at = now() WHERE business_id = $1`,
      [location],
    );
    expect(await deliveries.fanOut(reservationEvent(location), now)).toBe(0);
  });

  it('edits and rotates a stored endpoint for either owner, answering the row as stored', async () => {
    // P101h: TypeORM answers a bare `UPDATE … RETURNING` as `[rows, rowCount]`, so both writes
    // read the pair as a row and 500ed ("Invalid time value") for every owner until each became
    // a CTE. Only a real database shows it; the store's unit test records SQL, not answers.
    const [organization] = (await dataSource.query(
      `INSERT INTO business_organizations (name) VALUES ('Edit brand') RETURNING id`,
    )) as { id: string }[];
    const organizationId = organization?.id ?? '';
    const { endpoints } = services(true);
    const actor = { userId: ACTOR, admin: false };
    for (const owner of [
      { type: 'business' as const, businessId: randomUUID() },
      { type: 'organization' as const, organizationId },
    ]) {
      const created = await endpoints.create(
        owner,
        { url, topics: ['reservation.updated'] },
        actor,
      );
      const id = created.endpoint.id;

      const edited = await endpoints.update(
        owner,
        id,
        {
          description: 'The CRM',
          topics: ['reservation.updated', 'review.created'],
          status: 'disabled',
        },
        actor,
      );
      expect(edited).toMatchObject({
        id,
        description: 'The CRM',
        status: 'disabled',
        topics: ['reservation.updated', 'review.created'],
      });
      expect(Date.parse(edited.updatedAt)).not.toBeNaN();

      const rotated = await endpoints.rotate(owner, id, actor);
      expect(rotated.endpoint.id).toBe(id);
      expect(rotated.secret).not.toBe(created.secret);
      expect(rotated.secret.startsWith(rotated.endpoint.secretHint)).toBe(true);
      const [stored] = (await dataSource.query(
        `SELECT secret_hint, status, description FROM webhook_endpoints WHERE id = $1`,
        [id],
      )) as { secret_hint: string; status: string; description: string }[];
      expect(stored).toEqual({
        secret_hint: rotated.endpoint.secretHint,
        status: 'disabled',
        description: 'The CRM',
      });
    }
  });

  it('refuses a private receiver without the development override, sending nothing', async () => {
    const before = receiver.received.length;
    const withOverride = services(true);
    const created = await withOverride.endpoints.create(
      { type: 'business', businessId: BUSINESS },
      { url, topics: ['reservation.updated'] },
      { userId: ACTOR, admin: false },
    );
    // Registered where the override is on; delivered where it is off.
    const strict = services(false);
    const event = reservationEvent();
    const now = new Date();
    await strict.deliveries.fanOut(event, now);
    const [row] = (await dataSource.query(
      `SELECT id FROM webhook_deliveries WHERE event_id = $1 AND endpoint_id = $2`,
      [event.id, created.endpoint.id],
    )) as { id: string }[];
    const result = await strict.deliveries.attempt(row?.id ?? '', now, now);
    expect(result).toMatchObject({ outcome: 'retrying', errorCode: 'insecure_scheme' });
    expect(receiver.received.length).toBe(before + 0);

    await expect(
      strict.endpoints.create(
        { type: 'business', businessId: BUSINESS },
        { url: 'https://127.0.0.1/hook', topics: ['gift.redeemed'] },
        { userId: ACTOR, admin: false },
      ),
    ).rejects.toMatchObject({ fieldErrors: [{ field: 'url', code: 'forbidden_address' }] });
  });

  it('keeps the provider rows, and prunes the error log as it writes', async () => {
    const integrations = new IntegrationStore(dataSource);
    await dataSource.transaction(async (manager) =>
      integrations.upsert(
        'email.brevo',
        { enabled: true, priority: 2, rateLimitPerMinute: 100, settings: {} },
        ACTOR,
        manager,
      ),
    );
    expect((await integrations.rows()).map((row) => [row.providerKey, row.priority])).toEqual([
      ['email.brevo', 2],
    ]);

    const now = new Date();
    const old = new Date(now.getTime() - 40 * 86_400_000);
    await integrations.insertError('email.sendgrid', 'send', 'http_503', old, 30);
    await integrations.insertError('email.sendgrid', 'send', 'timeout', now, 30);
    const errors = await integrations.errors({ limit: 10 });
    expect(errors.map((error) => error.code)).toEqual(['timeout']);
    await expect(
      integrations.insertError('email.sendgrid', 'send', 'Not A Code', now, 30),
    ).rejects.toThrow(/integration_errors_code_check/u);

    expect(await integrations.detachEditor(ACTOR)).toBe(1);
    expect((await integrations.rows())[0]?.updatedBy).toBeNull();
  });
});
