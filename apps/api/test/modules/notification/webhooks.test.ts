/**
 * Outbound webhooks (P91c · TASK-091c; ADR-120) over fakes: the target rules
 * (SSRF), the fan-out, one attempt and its retry schedule, the signature a
 * receiver verifies, and the endpoint service's switch, cap, ownership and
 * shown-once secret. The SQL — the UNIQUE key, the claim, the CHECKs, the
 * attempt log's trigger — and a real receiver over HTTP are
 * `webhooks.integration.test.ts`'s.
 */

import { Reflector } from '@nestjs/core';
import {
  WEBHOOK_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TOPICS,
  WEBHOOK_TOPIC_HEADER,
  type DomainEventEnvelope,
  type WebhookDeliveryStatus,
  type WebhookPayload,
  type WebhookTopic,
} from '@jeiger/contracts';
import { verifyWebhookSignature } from '@jeiger/contracts/webhook-crypto';
import { beforeEach, describe, expect, it } from 'vitest';

import { DOMAIN_EVENT_DECORATOR } from '../../../src/infra/event-bus/on-domain-event.decorator.js';
import { WebhookDeliveryService } from '../../../src/modules/notification/webhooks/webhook-delivery.service.js';
import { WebhookEndpointService } from '../../../src/modules/notification/webhooks/webhook-endpoint.service.js';
import { WebhookRejectedError } from '../../../src/modules/notification/webhooks/webhook-errors.js';
import { WebhookFanoutListener } from '../../../src/modules/notification/webhooks/webhook-fanout.listener.js';
import {
  WebhookTargetError,
  checkWebhookUrl,
  isForbiddenAddress,
  networkErrorCode,
  type ResolvedAddress,
  type WebhookTransport,
} from '../../../src/modules/notification/webhooks/webhook-transport.js';
import type {
  NewWebhookEndpoint,
  WebhookAttemptOutcome,
  WebhookAttemptRow,
  WebhookDeliveryRow,
  WebhookEndpointPatch,
  WebhookEndpointRow,
  WebhookOwnerKey,
} from '../../../src/modules/notification/webhooks/webhook.store.js';
import { webhookDeliverKey } from '../../../src/modules/notification/webhooks/webhook.constants.js';
import { FakeQueues } from './support/fakes.js';

const NOW = new Date('2026-09-26T12:00:00.000Z');
const BUSINESS = '0b0b0b0b-0000-4000-8000-000000000001';
const OTHER_BUSINESS = '0b0b0b0b-0000-4000-8000-000000000002';
const OWNER = '0c0c0c0c-0000-4000-8000-000000000003';
const EVENT = '0e0e0e0e-0000-4000-8000-000000000004';
const RESERVATION = '0d0d0d0d-0000-4000-8000-000000000005';
const ORGANIZATION = '0f0f0f0f-0000-4000-8000-000000000006';
const OTHER_ORGANIZATION = '0f0f0f0f-0000-4000-8000-000000000007';
const LATER_EVENT = '0e0e0e0e-0000-4000-8000-000000000008';
const PUBLIC_ADDRESS: ResolvedAddress = { address: '93.184.216.34', family: 4 };
const SCHEDULE = [60, 300] as const;

/* ------------------------------------------------------------------ fakes */

class FakeVault {
  seal(field: string, value: string): Buffer {
    return Buffer.from(`${field}|${value}`);
  }
  open(field: string, envelope: Buffer): string {
    const text = envelope.toString();
    if (!text.startsWith(`${field}|`)) throw new Error('wrong column');
    return text.slice(field.length + 1);
  }
}

class FakeTransport implements WebhookTransport {
  addresses = new Map<string, ResolvedAddress[]>();
  /** Each POST shifts one answer; a string is thrown as a network error with that code. */
  answers: (number | string)[] = [];
  readonly posts: {
    url: string;
    target: ResolvedAddress;
    body: string;
    headers: Record<string, string>;
  }[] = [];

  resolve(hostname: string): Promise<readonly ResolvedAddress[]> {
    return Promise.resolve(this.addresses.get(hostname) ?? [PUBLIC_ADDRESS]);
  }

  post(
    url: URL,
    target: ResolvedAddress,
    body: string,
    headers: Readonly<Record<string, string>>,
  ): Promise<number> {
    this.posts.push({ url: url.href, target, body, headers: { ...headers } });
    const answer = this.answers.shift() ?? 200;
    if (typeof answer === 'string') {
      return Promise.reject(Object.assign(new Error(answer), { code: answer }));
    }
    return Promise.resolve(answer);
  }
}

class FakeStore {
  readonly endpoints = new Map<string, WebhookEndpointRow>();
  readonly deliveries = new Map<string, WebhookDeliveryRow>();
  readonly attempts: WebhookAttemptRow[] = [];
  private next = 1;

  private id(): string {
    const n = this.next++;
    return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  }

  transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }
  async lockOwner(): Promise<void> {}
  private owns(owner: WebhookOwnerKey, row: WebhookEndpointRow): boolean {
    if (owner.ownerType !== row.ownerType) return false;
    if (owner.ownerType === 'business') return row.businessId === owner.businessId;
    if (owner.ownerType === 'organization') return row.organizationId === owner.organizationId;
    return true;
  }
  async countOf(owner: WebhookOwnerKey): Promise<number> {
    return [...this.endpoints.values()].filter((row) => this.owns(owner, row)).length;
  }
  async endpointsOf(owner: WebhookOwnerKey): Promise<WebhookEndpointRow[]> {
    return [...this.endpoints.values()].filter((row) => this.owns(owner, row));
  }
  async allEndpoints(): Promise<WebhookEndpointRow[]> {
    return [...this.endpoints.values()];
  }
  async endpoint(id: string): Promise<WebhookEndpointRow | null> {
    return this.endpoints.get(id) ?? null;
  }
  async insertEndpoint(input: NewWebhookEndpoint): Promise<WebhookEndpointRow> {
    const row: WebhookEndpointRow = {
      id: this.id(),
      ownerType: input.ownerType,
      businessId: input.businessId,
      organizationId: input.organizationId,
      url: input.url,
      description: input.description,
      topics: [...input.topics],
      status: 'active',
      secretEncrypted: input.secretEncrypted,
      secretHint: input.secretHint,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      lastDeliveredAt: null,
      lastFailedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.endpoints.set(row.id, row);
    return row;
  }
  async updateEndpoint(id: string, patch: WebhookEndpointPatch): Promise<WebhookEndpointRow> {
    const before = this.endpoints.get(id);
    if (before === undefined) throw new Error('missing');
    const after: WebhookEndpointRow = {
      ...before,
      url: patch.url ?? before.url,
      description: patch.description === undefined ? before.description : patch.description,
      topics: patch.topics === undefined ? before.topics : [...patch.topics],
      status: patch.status ?? before.status,
    };
    this.endpoints.set(id, after);
    return after;
  }
  async rotateSecret(id: string, sealed: Buffer, hint: string): Promise<WebhookEndpointRow> {
    const before = this.endpoints.get(id);
    if (before === undefined) throw new Error('missing');
    const after = { ...before, secretEncrypted: sealed, secretHint: hint };
    this.endpoints.set(id, after);
    return after;
  }
  async deleteEndpoint(id: string): Promise<void> {
    this.endpoints.delete(id);
    for (const [key, row] of this.deliveries)
      if (row.endpointId === id) this.deliveries.delete(key);
  }
  async subscribers(
    topic: WebhookTopic,
    businessId: string,
    organizationId: string | null,
  ): Promise<WebhookEndpointRow[]> {
    return [...this.endpoints.values()].filter(
      (row) =>
        row.status === 'active' &&
        row.topics.includes(topic) &&
        (row.ownerType === 'platform' ||
          (row.ownerType === 'business' && row.businessId === businessId) ||
          (row.ownerType === 'organization' &&
            organizationId !== null &&
            row.organizationId === organizationId)),
    );
  }
  async markEndpointOutcome(): Promise<void> {}
  async insertDelivery(input: {
    id: string;
    endpointId: string;
    eventId: string;
    topic: WebhookTopic;
    payload: WebhookPayload;
    nextAttemptAt: Date;
  }): Promise<WebhookDeliveryRow | null> {
    const exists = [...this.deliveries.values()].some(
      (row) => row.endpointId === input.endpointId && row.eventId === input.eventId,
    );
    if (exists) return null;
    const row: WebhookDeliveryRow = {
      ...input,
      status: 'pending',
      attempts: 0,
      cycleAttempts: 0,
      lastStatusCode: null,
      lastErrorCode: null,
      deliveredAt: null,
      finishedAt: null,
      createdAt: NOW,
    };
    this.deliveries.set(row.id, row);
    return row;
  }
  async delivery(id: string): Promise<WebhookDeliveryRow | null> {
    return this.deliveries.get(id) ?? null;
  }
  async claim(id: string, dueAt: Date, leaseUntil: Date): Promise<WebhookDeliveryRow | null> {
    const row = this.deliveries.get(id);
    if (row?.status !== 'pending' || row.nextAttemptAt?.getTime() !== dueAt.getTime()) return null;
    const claimed = {
      ...row,
      attempts: row.attempts + 1,
      cycleAttempts: row.cycleAttempts + 1,
      nextAttemptAt: leaseUntil,
    };
    this.deliveries.set(id, claimed);
    return claimed;
  }
  async recordAttempt(delivery: WebhookDeliveryRow, outcome: WebhookAttemptOutcome): Promise<void> {
    this.attempts.push({
      deliveryId: delivery.id,
      attempt: delivery.attempts,
      attemptedAt: outcome.attemptedAt,
      statusCode: outcome.statusCode,
      errorCode: outcome.errorCode,
      durationMs: outcome.durationMs,
    });
    const next = outcome.next;
    this.deliveries.set(delivery.id, {
      ...delivery,
      status: next.status,
      nextAttemptAt: next.status === 'pending' ? next.at : null,
      deliveredAt: next.status === 'delivered' ? outcome.attemptedAt : null,
      finishedAt: next.status === 'pending' ? null : outcome.attemptedAt,
      lastStatusCode: outcome.statusCode,
      lastErrorCode: outcome.errorCode,
    });
  }
  async abandon(id: string, code: string, at: Date): Promise<void> {
    const row = this.deliveries.get(id);
    if (row?.status !== 'pending') return;
    this.deliveries.set(id, {
      ...row,
      status: 'failed',
      nextAttemptAt: null,
      finishedAt: at,
      lastErrorCode: code,
    });
  }
  async requeue(id: string, at: Date): Promise<WebhookDeliveryRow | null> {
    const row = this.deliveries.get(id);
    if (row === undefined || row.status === 'pending') return null;
    const requeued = {
      ...row,
      status: 'pending' as const,
      nextAttemptAt: at,
      cycleAttempts: 0,
      deliveredAt: null,
      finishedAt: null,
    };
    this.deliveries.set(id, requeued);
    return requeued;
  }
  async deliveriesOf(
    endpointId: string,
    filter: { status?: WebhookDeliveryStatus; limit: number },
  ): Promise<WebhookDeliveryRow[]> {
    return [...this.deliveries.values()]
      .filter(
        (row) =>
          row.endpointId === endpointId &&
          (filter.status === undefined || row.status === filter.status),
      )
      .slice(0, filter.limit);
  }
  async attemptsOf(deliveryId: string): Promise<WebhookAttemptRow[]> {
    return this.attempts.filter((row) => row.deliveryId === deliveryId);
  }
  async overdue(before: Date): Promise<{ id: string; nextAttemptAt: Date }[]> {
    return [...this.deliveries.values()]
      .filter(
        (row) =>
          row.status === 'pending' && row.nextAttemptAt !== null && row.nextAttemptAt <= before,
      )
      .map((row) => ({ id: row.id, nextAttemptAt: row.nextAttemptAt as Date }));
  }
  async prune(): Promise<number> {
    return 0;
  }
}

const CONFIG: Record<string, unknown> = {
  'webhooks.timeout_ms': 5_000,
  'webhooks.retry_schedule_seconds': SCHEDULE,
  'webhooks.max_endpoints_per_owner': 2,
  'webhooks.delivery_retention_days': 30,
};

class FakeConfig {
  constructor(readonly values: Record<string, unknown> = CONFIG) {}
  async get(key: string): Promise<unknown> {
    return this.values[key];
  }
}

class FakeFlags {
  on = true;
  async isOn(): Promise<boolean> {
    return this.on;
  }
}

class FakeAudit {
  readonly records: { action: string; before: unknown; after: unknown }[] = [];
  async record(record: { action: string; before?: unknown; after?: unknown }): Promise<void> {
    this.records.push({ action: record.action, before: record.before, after: record.after });
  }
}

const env = (allowPrivate = false, production = false) =>
  ({
    isProduction: production,
    optional: (key: string) =>
      key === 'WEBHOOKS_ALLOW_PRIVATE_TARGETS' ? allowPrivate : undefined,
  }) as never;

function reservationEvent(id = EVENT, businessId = BUSINESS): DomainEventEnvelope {
  return {
    id,
    version: 1,
    occurredAt: '2026-09-26T11:59:00.000Z',
    actor: { type: 'system' },
    subject: { type: 'reservation', id: RESERVATION },
    name: 'reservation.updated',
    payload: {
      reservationId: RESERVATION,
      businessId,
      userId: OWNER,
      status: 'confirmed',
      change: 'confirmed',
      source: 'online',
      partySize: 2,
    },
  };
}

/** P101b: which organization each listing is an active location of now. */
class FakeOrganizations {
  readonly locations = new Map<string, string>();
  async organizationOf(): Promise<null> {
    return null;
  }
  async activeOrganizationOf(businessId: string): Promise<string | null> {
    return this.locations.get(businessId) ?? null;
  }
  async activeLocationsOf(): Promise<never[]> {
    return [];
  }
  async organizationsOfBusinessesDuring(): Promise<Map<string, string>> {
    return new Map();
  }
  async locationDaysOf(): Promise<never[]> {
    return [];
  }
  async locationGroupsOf(): Promise<never[]> {
    return [];
  }
}

interface Harness {
  organizations: FakeOrganizations;
  store: FakeStore;
  transport: FakeTransport;
  queues: FakeQueues;
  flags: FakeFlags;
  audit: FakeAudit;
  endpoints: WebhookEndpointService;
  deliveries: WebhookDeliveryService;
}

function harness(options: { allowPrivate?: boolean; production?: boolean } = {}): Harness {
  const store = new FakeStore();
  const transport = new FakeTransport();
  const queues = new FakeQueues();
  const flags = new FakeFlags();
  const audit = new FakeAudit();
  const vault = new FakeVault();
  const config = new FakeConfig();
  const environment = env(options.allowPrivate ?? false, options.production ?? false);
  const organizations = new FakeOrganizations();
  return {
    organizations,
    store,
    transport,
    queues,
    flags,
    audit,
    endpoints: new WebhookEndpointService(
      store as never,
      config as never,
      flags as never,
      audit as never,
      queues as never,
      environment,
      vault as never,
      transport,
    ),
    deliveries: new WebhookDeliveryService(
      store as never,
      config as never,
      flags as never,
      queues as never,
      environment,
      vault as never,
      transport,
      organizations,
    ),
  };
}

const BUSINESS_OWNER = { type: 'business', businessId: BUSINESS } as const;
const PERSON = { userId: OWNER, admin: false };

async function registered(h: Harness, topics: string[] = ['reservation.updated']) {
  return h.endpoints.create(
    BUSINESS_OWNER,
    { url: 'https://hooks.example.com/jeiger', topics },
    PERSON,
  );
}

/* ------------------------------------------------------------ the target */

describe('webhook targets', () => {
  it('refuses every special-purpose address, IPv4, IPv6 and IPv4-mapped', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '64:ff9b::a00:1',
      'not-an-address',
    ]) {
      expect(isForbiddenAddress(address), address).toBe(true);
    }
    for (const address of ['93.184.216.34', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) {
      expect(isForbiddenAddress(address), address).toBe(false);
    }
  });

  it('accepts only https, no credentials, no fragment, no system port but 443', () => {
    expect(checkWebhookUrl('https://hooks.example.com/x?y=1', false).href).toBe(
      'https://hooks.example.com/x?y=1',
    );
    expect(checkWebhookUrl('https://hooks.example.com:8443/x', false).port).toBe('8443');
    const refusals: [string, string][] = [
      ['http://hooks.example.com/', 'insecure_scheme'],
      ['ftp://hooks.example.com/', 'insecure_scheme'],
      ['https://user:pw@hooks.example.com/', 'invalid_url'],
      ['https://hooks.example.com/#x', 'invalid_url'],
      ['https://hooks.example.com:22/', 'forbidden_port'],
      ['https://localhost/', 'forbidden_address'],
      ['https://127.0.0.1/', 'forbidden_address'],
      ['https://[::1]/', 'forbidden_address'],
      ['not a url', 'invalid_url'],
    ];
    for (const [url, code] of refusals) {
      expect(() => checkWebhookUrl(url, false), url).toThrow(WebhookTargetError);
      try {
        checkWebhookUrl(url, false);
      } catch (error) {
        expect((error as WebhookTargetError).code, url).toBe(code);
      }
    }
    // The development override admits a local test receiver.
    expect(checkWebhookUrl('http://127.0.0.1:4010/hook', true).hostname).toBe('127.0.0.1');
  });

  it('names network failures with codes, never messages', () => {
    expect(networkErrorCode(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe(
      'connection_refused',
    );
    expect(networkErrorCode(new Error('timeout after 10 ms'))).toBe('timeout');
    expect(networkErrorCode(Object.assign(new Error('x'), { code: 'CERT_HAS_EXPIRED' }))).toBe(
      'tls_failed',
    );
    expect(networkErrorCode(new WebhookTargetError('forbidden_address', 'x'))).toBe(
      'forbidden_address',
    );
    expect(networkErrorCode('weird')).toBe('network_error');
  });
});

/* ----------------------------------------------------------- endpoints */

describe('WebhookEndpointService', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('shows the secret once, keeps it sealed, and keeps only a hint', async () => {
    const created = await registered(h);
    expect(created.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/u);
    expect(created.endpoint.secretHint).toBe(created.secret.slice(0, 10));
    expect(JSON.stringify(created.endpoint)).not.toContain(created.secret);
    const row = h.store.endpoints.get(created.endpoint.id);
    expect(row?.secretEncrypted.toString()).toBe(`webhook_endpoints.secret|${created.secret}`);
    const [listed] = await h.endpoints.list(BUSINESS_OWNER);
    expect(JSON.stringify(listed)).not.toContain(created.secret);
    // A business's own edit is not an administrator's: nothing is audited.
    expect(h.audit.records).toHaveLength(0);
  });

  it('refuses registration while the flag is off, and nothing else', async () => {
    const created = await registered(h);
    h.flags.on = false;
    await expect(registered(h)).rejects.toMatchObject({ reason: 'flag' });
    // Editing, rotating, listing and deleting what exists still work.
    await h.endpoints.update(BUSINESS_OWNER, created.endpoint.id, { status: 'disabled' }, PERSON);
    await h.endpoints.rotate(BUSINESS_OWNER, created.endpoint.id, PERSON);
    await h.endpoints.remove(BUSINESS_OWNER, created.endpoint.id, PERSON);
    expect(await h.endpoints.list(BUSINESS_OWNER)).toEqual([]);
  });

  it('caps an owner at webhooks.max_endpoints_per_owner', async () => {
    await registered(h);
    await registered(h);
    await expect(registered(h)).rejects.toMatchObject({ reason: 'limit_reached' });
    // Another business has its own allowance.
    await expect(
      h.endpoints.create(
        { type: 'business', businessId: OTHER_BUSINESS },
        { url: 'https://hooks.example.com/b', topics: ['gift.redeemed'] },
        PERSON,
      ),
    ).resolves.toBeDefined();
  });

  it('refuses a URL whose host resolves to any private address, and unknown topics', async () => {
    h.transport.addresses.set('mixed.example.com', [
      PUBLIC_ADDRESS,
      { address: '10.0.0.5', family: 4 },
    ]);
    await expect(
      h.endpoints.create(
        BUSINESS_OWNER,
        { url: 'https://mixed.example.com/', topics: ['gift.redeemed'] },
        PERSON,
      ),
    ).rejects.toMatchObject({
      reason: 'invalid',
      fieldErrors: [{ field: 'url', code: 'forbidden_address' }],
    });
    await expect(
      h.endpoints.create(
        BUSINESS_OWNER,
        { url: 'https://hooks.example.com/', topics: ['gift.redeemed', 'match.created'] },
        PERSON,
      ),
    ).rejects.toMatchObject({ fieldErrors: [{ field: 'topics.1', code: 'unknown_topic' }] });
    await expect(
      h.endpoints.create(
        BUSINESS_OWNER,
        { url: 'http://hooks.example.com/', topics: ['gift.redeemed'] },
        PERSON,
      ),
    ).rejects.toMatchObject({ fieldErrors: [{ field: 'url', code: 'insecure_scheme' }] });
  });

  it('never lifts the address rules in production, whatever the override says', async () => {
    const production = harness({ allowPrivate: true, production: true });
    await expect(
      production.endpoints.create(
        BUSINESS_OWNER,
        { url: 'http://127.0.0.1:4010/', topics: ['gift.redeemed'] },
        PERSON,
      ),
    ).rejects.toBeInstanceOf(WebhookRejectedError);
  });

  it('answers another owner’s endpoint as not found', async () => {
    const created = await registered(h);
    const stranger = { type: 'business', businessId: OTHER_BUSINESS } as const;
    await expect(h.endpoints.rotate(stranger, created.endpoint.id, PERSON)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(h.endpoints.deliveries(stranger, created.endpoint.id, {})).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(
      h.endpoints.update({ type: 'platform' }, created.endpoint.id, { status: 'disabled' }, PERSON),
    ).rejects.toMatchObject({ reason: 'not_found' });
    // The console may reach it.
    await expect(
      h.endpoints.update(
        { type: 'any' },
        created.endpoint.id,
        { status: 'disabled' },
        {
          userId: OWNER,
          admin: true,
        },
      ),
    ).resolves.toMatchObject({ status: 'disabled' });
    expect(h.audit.records.map((record) => record.action)).toEqual(['webhook.update']);
  });

  it('rotates the secret so the old one stops verifying', async () => {
    const created = await registered(h);
    const rotated = await h.endpoints.rotate(BUSINESS_OWNER, created.endpoint.id, PERSON);
    expect(rotated.secret).not.toBe(created.secret);
    await h.deliveries.fanOut(reservationEvent(), NOW);
    const [delivery] = h.store.deliveries.values();
    await h.deliveries.attempt(delivery?.id ?? '', NOW, NOW);
    const [post] = h.transport.posts;
    const header = post?.headers[WEBHOOK_SIGNATURE_HEADER];
    expect(verifyWebhookSignature(rotated.secret, post?.body ?? '', header, new Date())).toBe(true);
    expect(verifyWebhookSignature(created.secret, post?.body ?? '', header, new Date())).toBe(
      false,
    );
  });

  it('audits a platform endpoint without ever writing its secret', async () => {
    const created = await h.endpoints.create(
      { type: 'platform' },
      { url: 'https://bi.example.com/in', topics: ['gift.updated'] },
      { userId: OWNER, admin: true },
    );
    expect(h.audit.records.map((record) => record.action)).toEqual(['webhook.create']);
    expect(JSON.stringify(h.audit.records)).not.toContain(created.secret);
  });
});

/* ------------------------------------------------------------ fan-out */

describe('WebhookDeliveryService.fanOut', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('creates one delivery per endpoint that hears the topic about this business, once', async () => {
    const mine = await registered(h, ['reservation.updated']);
    await registered(h, ['gift.redeemed']);
    const platform = await h.endpoints.create(
      { type: 'platform' },
      { url: 'https://bi.example.com/in', topics: ['reservation.updated'] },
      { userId: OWNER, admin: true },
    );
    await h.endpoints.create(
      { type: 'business', businessId: OTHER_BUSINESS },
      { url: 'https://other.example.com/', topics: ['reservation.updated'] },
      PERSON,
    );

    expect(await h.deliveries.fanOut(reservationEvent(), NOW)).toBe(2);
    // The bus redelivers the same envelope: nothing new.
    expect(await h.deliveries.fanOut(reservationEvent(), NOW)).toBe(0);

    const rows = [...h.store.deliveries.values()];
    expect(rows.map((row) => row.endpointId).toSorted()).toEqual(
      [mine.endpoint.id, platform.endpoint.id].toSorted(),
    );
    for (const row of rows) {
      expect(row.payload).toEqual({
        id: row.id,
        eventId: EVENT,
        topic: 'reservation.updated',
        occurredAt: '2026-09-26T11:59:00.000Z',
        businessId: BUSINESS,
        data: {
          reservationId: RESERVATION,
          status: 'confirmed',
          change: 'confirmed',
          source: 'online',
          partySize: 2,
        },
      });
      expect(JSON.stringify(row.payload)).not.toContain(OWNER);
    }
    expect(h.queues.added.map((job) => job.options.idempotencyKey).toSorted()).toEqual(
      rows.map((row) => webhookDeliverKey(row.id, NOW)).toSorted(),
    );
  });

  /*
   * P101b · ADR-142 §2 — an organization's data feed: every topic about a
   * listing that is its active location as the event is fanned out, signed
   * with the feed's own secret, and nothing once the listing has left.
   */
  it('feeds an organization every location’s events while each is a location, signed', async () => {
    h.organizations.locations.set(BUSINESS, ORGANIZATION);
    const feed = await h.endpoints.create(
      { type: 'organization', organizationId: ORGANIZATION },
      { url: 'https://crm.example.com/jeiger', topics: ['reservation.updated'] },
      PERSON,
    );
    expect(feed.endpoint).toMatchObject({
      ownerType: 'organization',
      organizationId: ORGANIZATION,
      businessId: null,
    });
    // Another organization's feed, and a listing of nobody's: neither hears this one.
    await h.endpoints.create(
      { type: 'organization', organizationId: OTHER_ORGANIZATION },
      { url: 'https://other-crm.example.com/', topics: ['reservation.updated'] },
      PERSON,
    );

    expect(await h.deliveries.fanOut(reservationEvent(), NOW)).toBe(1);
    expect(await h.deliveries.fanOut(reservationEvent(), NOW)).toBe(0); // routed once
    const [row] = [...h.store.deliveries.values()];
    expect(row?.endpointId).toBe(feed.endpoint.id);
    expect(row?.payload.businessId).toBe(BUSINESS);

    h.transport.answers = [200];
    await h.deliveries.attempt(row?.id ?? '', NOW, NOW);
    const [post] = h.transport.posts;
    expect(
      verifyWebhookSignature(
        feed.secret,
        post?.body ?? '',
        post?.headers[WEBHOOK_SIGNATURE_HEADER],
        new Date(),
      ),
    ).toBe(true);

    // The location leaves: its next event reaches no feed.
    h.organizations.locations.delete(BUSINESS);
    expect(await h.deliveries.fanOut(reservationEvent(LATER_EVENT), NOW)).toBe(0);
  });

  it('keeps an organization’s feeds apart from a business sharing its id', async () => {
    // A listing and an organization whose uuids coincide own nothing of each other.
    await h.endpoints.create(
      { type: 'organization', organizationId: BUSINESS },
      { url: 'https://crm.example.com/jeiger', topics: ['reservation.updated'] },
      PERSON,
    );
    expect(await h.endpoints.list({ type: 'business', businessId: BUSINESS })).toEqual([]);
    expect(await h.deliveries.fanOut(reservationEvent(), NOW)).toBe(0);
    await expect(
      h.endpoints.remove(
        { type: 'business', businessId: BUSINESS },
        [...h.store.endpoints.keys()][0] ?? '',
        PERSON,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('sends nothing new while the flag is off, and ignores non-topics', async () => {
    await registered(h);
    h.flags.on = false;
    expect(await h.deliveries.fanOut(reservationEvent(), NOW)).toBe(0);
    h.flags.on = true;
    const other = { ...reservationEvent(), name: 'match.created' as const };
    expect(await h.deliveries.fanOut(other, NOW)).toBe(0);
    expect(h.store.deliveries.size).toBe(0);
  });

  it('has a bus handler for every catalogued topic', () => {
    const reflector = new Reflector();
    const prototype = WebhookFanoutListener.prototype as unknown as Record<string, unknown>;
    const heard = Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== 'constructor')
      .map((name) => reflector.get(DOMAIN_EVENT_DECORATOR, prototype[name] as () => void))
      .filter((value): value is string => typeof value === 'string');
    expect(heard.toSorted()).toEqual([...WEBHOOK_TOPICS].toSorted());
  });
});

/* ------------------------------------------------------------ attempts */

describe('WebhookDeliveryService.attempt', () => {
  let h: Harness;
  let secret: string;
  let deliveryId: string;

  beforeEach(async () => {
    h = harness();
    secret = (await registered(h)).secret;
    await h.deliveries.fanOut(reservationEvent(), NOW);
    deliveryId = [...h.store.deliveries.keys()][0] ?? '';
    h.queues.added.length = 0;
  });

  it('POSTs the stored payload, signed, to the checked address, and marks it delivered', async () => {
    h.transport.answers = [204];
    const result = await h.deliveries.attempt(deliveryId, NOW, NOW);
    expect(result).toMatchObject({ outcome: 'delivered', statusCode: 204 });

    const [post] = h.transport.posts;
    expect(post?.target).toEqual(PUBLIC_ADDRESS);
    expect(post?.headers[WEBHOOK_ID_HEADER]).toBe(deliveryId);
    expect(post?.headers[WEBHOOK_TOPIC_HEADER]).toBe('reservation.updated');
    expect(JSON.parse(post?.body ?? '{}')).toEqual(h.store.deliveries.get(deliveryId)?.payload);
    expect(
      verifyWebhookSignature(
        secret,
        post?.body ?? '',
        post?.headers[WEBHOOK_SIGNATURE_HEADER],
        new Date(),
      ),
    ).toBe(true);

    const row = h.store.deliveries.get(deliveryId);
    expect(row).toMatchObject({ status: 'delivered', attempts: 1, nextAttemptAt: null });
    expect(h.store.attempts).toHaveLength(1);
    expect(h.queues.added).toHaveLength(0);
  });

  it('retries on the schedule, then fails, logging every attempt', async () => {
    h.transport.answers = [500, 'ECONNREFUSED', 503];

    const first = await h.deliveries.attempt(deliveryId, NOW, NOW);
    expect(first).toMatchObject({ outcome: 'retrying', statusCode: 500, errorCode: 'http_500' });
    const secondAt = new Date(NOW.getTime() + SCHEDULE[0] * 1_000);
    expect(h.store.deliveries.get(deliveryId)?.nextAttemptAt).toEqual(secondAt);
    expect(h.queues.added.at(-1)?.options).toEqual({
      idempotencyKey: webhookDeliverKey(deliveryId, secondAt),
      delay: SCHEDULE[0] * 1_000,
    });

    // The first attempt's job, run late, finds a row that disagrees.
    expect(await h.deliveries.attempt(deliveryId, NOW, secondAt)).toEqual({ outcome: 'stale' });

    const second = await h.deliveries.attempt(deliveryId, secondAt, secondAt);
    expect(second).toMatchObject({
      outcome: 'retrying',
      statusCode: null,
      errorCode: 'connection_refused',
    });
    const thirdAt = new Date(secondAt.getTime() + SCHEDULE[1] * 1_000);

    const third = await h.deliveries.attempt(deliveryId, thirdAt, thirdAt);
    expect(third).toMatchObject({ outcome: 'failed', statusCode: 503 });
    expect(h.store.deliveries.get(deliveryId)).toMatchObject({ status: 'failed', attempts: 3 });
    expect(h.store.attempts.map((row) => [row.attempt, row.statusCode, row.errorCode])).toEqual([
      [1, 500, 'http_500'],
      [2, null, 'connection_refused'],
      [3, 503, 'http_503'],
    ]);
    // Three posts: the stale job sent nothing.
    expect(h.transport.posts).toHaveLength(3);
  });

  it('treats a redirect as a failure, and never follows it', async () => {
    h.transport.answers = [302];
    expect(await h.deliveries.attempt(deliveryId, NOW, NOW)).toMatchObject({
      outcome: 'retrying',
      errorCode: 'http_302',
    });
    expect(h.transport.posts).toHaveLength(1);
  });

  it('refuses at the attempt a host that has since moved to a private address', async () => {
    h.transport.addresses.set('hooks.example.com', [{ address: '169.254.169.254', family: 4 }]);
    expect(await h.deliveries.attempt(deliveryId, NOW, NOW)).toMatchObject({
      outcome: 'retrying',
      errorCode: 'forbidden_address',
    });
    expect(h.transport.posts).toHaveLength(0);
  });

  it('abandons a delivery whose endpoint was disabled, sending nothing', async () => {
    const [endpoint] = h.store.endpoints.values();
    await h.endpoints.update(BUSINESS_OWNER, endpoint?.id ?? '', { status: 'disabled' }, PERSON);
    expect(await h.deliveries.attempt(deliveryId, NOW, NOW)).toEqual({
      outcome: 'abandoned',
      code: 'endpoint_disabled',
    });
    expect(h.store.deliveries.get(deliveryId)).toMatchObject({
      status: 'failed',
      lastErrorCode: 'endpoint_disabled',
    });
    expect(h.transport.posts).toHaveLength(0);
  });

  it('resends a failed delivery by hand with a fresh schedule, keeping the attempt numbers', async () => {
    h.transport.answers = [500, 500, 500, 200];
    let at = NOW;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another.
      await h.deliveries.attempt(deliveryId, at, at);
      at = h.store.deliveries.get(deliveryId)?.nextAttemptAt ?? at;
    }
    expect(h.store.deliveries.get(deliveryId)?.status).toBe('failed');
    const [endpoint] = h.store.endpoints.values();

    const later = new Date(NOW.getTime() + 86_400_000);
    const requeued = await h.endpoints.redeliver(
      BUSINESS_OWNER,
      endpoint?.id ?? '',
      deliveryId,
      PERSON,
      later,
    );
    expect(requeued.status).toBe('pending');
    await expect(
      h.endpoints.redeliver(BUSINESS_OWNER, endpoint?.id ?? '', deliveryId, PERSON, later),
    ).rejects.toMatchObject({ reason: 'wrong_state' });

    expect(await h.deliveries.attempt(deliveryId, later, later)).toMatchObject({
      outcome: 'delivered',
    });
    expect(h.store.attempts.map((row) => row.attempt)).toEqual([1, 2, 3, 4]);
    const detail = await h.endpoints.delivery(BUSINESS_OWNER, endpoint?.id ?? '', deliveryId);
    expect(detail.attempts).toHaveLength(4);
    expect(detail.delivery.status).toBe('delivered');
  });

  it('re-enqueues from the sweep a delivery whose job was lost', async () => {
    const result = await h.deliveries.sweep(new Date(NOW.getTime() + 120_000));
    expect(result.requeued).toBe(1);
    expect(h.queues.added[0]?.options.idempotencyKey).toBe(webhookDeliverKey(deliveryId, NOW));
  });
});

/* ------------------------------------------------ the endpoint service, again */

describe('WebhookEndpointService — edits, reads and refusals', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  const ADMIN = { userId: OWNER, admin: true };

  it('lists across owners for the console', async () => {
    await registered(h);
    await h.endpoints.create(
      { type: 'platform' },
      { url: 'https://bi.example.com/in', topics: ['gift.updated'] },
      ADMIN,
    );
    expect(await h.endpoints.listAll({})).toHaveLength(2);
    expect(await h.endpoints.list({ type: 'platform' })).toHaveLength(1);
  });

  it('trims a description, stores an empty one as none, and refuses a long one', async () => {
    const created = await h.endpoints.create(
      BUSINESS_OWNER,
      {
        url: '  https://hooks.example.com/x  ',
        topics: ['gift.redeemed', 'gift.redeemed'],
        description: '  Orders feed  ',
      },
      PERSON,
    );
    expect(created.endpoint).toMatchObject({
      description: 'Orders feed',
      url: 'https://hooks.example.com/x',
      // A repeated topic is one subscription.
      topics: ['gift.redeemed'],
    });
    const blank = await h.endpoints.update(
      BUSINESS_OWNER,
      created.endpoint.id,
      { description: '   ' },
      PERSON,
    );
    expect(blank.description).toBeNull();
    await expect(
      h.endpoints.update(
        BUSINESS_OWNER,
        created.endpoint.id,
        { description: 'x'.repeat(201) },
        PERSON,
      ),
    ).rejects.toMatchObject({ fieldErrors: [{ field: 'description', code: 'too_big' }] });
  });

  it('refuses an empty topic list and a URL over 2,048 characters', async () => {
    await expect(
      h.endpoints.create(BUSINESS_OWNER, { url: 'https://hooks.example.com/', topics: [] }, PERSON),
    ).rejects.toMatchObject({ fieldErrors: [{ field: 'topics', code: 'too_small' }] });
    await expect(
      h.endpoints.create(
        BUSINESS_OWNER,
        { url: `https://hooks.example.com/${'a'.repeat(2_100)}`, topics: ['gift.redeemed'] },
        PERSON,
      ),
    ).rejects.toMatchObject({ fieldErrors: [{ field: 'url', code: 'too_big' }] });
  });

  it('re-checks a changed URL and topics on update, and audits an administrator', async () => {
    const created = await registered(h);
    const updated = await h.endpoints.update(
      { type: 'any' },
      created.endpoint.id,
      { url: 'https://hooks.example.com/v2', topics: ['gift.updated'] },
      ADMIN,
    );
    expect(updated).toMatchObject({
      url: 'https://hooks.example.com/v2',
      topics: ['gift.updated'],
    });
    await expect(
      h.endpoints.update(BUSINESS_OWNER, created.endpoint.id, { url: 'http://x.example/' }, PERSON),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await h.endpoints.rotate({ type: 'any' }, created.endpoint.id, ADMIN);
    await h.endpoints.remove({ type: 'any' }, created.endpoint.id, ADMIN);
    expect(h.audit.records.map((record) => record.action)).toEqual([
      'webhook.update',
      'webhook.rotate_secret',
      'webhook.delete',
    ]);
    // A rotation's audit names the hint, never the secret.
    expect(h.audit.records[1]?.before).toEqual({ secretHint: created.endpoint.secretHint });
    await expect(
      h.endpoints.remove(BUSINESS_OWNER, created.endpoint.id, PERSON),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('resolves the flag off when it cannot be read', async () => {
    Object.assign(h.flags, {
      isOn: async () => {
        throw new Error('flags down');
      },
    });
    await expect(registered(h)).rejects.toMatchObject({ reason: 'flag' });
    Object.assign(h.flags, {
      isOn: () => Promise.reject(new Error('plain')),
    });
    await expect(registered(h)).rejects.toMatchObject({ reason: 'flag' });
    Object.assign(h.flags, {
      isOn: () => Promise.reject('not an error'),
    });
    await expect(registered(h)).rejects.toMatchObject({ reason: 'flag' });
  });

  it('pages deliveries with a cursor made of the last row', async () => {
    const created = await registered(h);
    for (const suffix of ['e1', 'e2', 'e3']) {
      // oxlint-disable-next-line no-await-in-loop -- three events in order.
      await h.deliveries.fanOut(reservationEvent(`${EVENT.slice(0, -2)}${suffix}`), NOW);
    }
    const first = await h.endpoints.deliveries(BUSINESS_OWNER, created.endpoint.id, { limit: 2 });
    expect(first.items).toHaveLength(2);
    const last = first.items[1];
    expect(first.nextCursor).toBe(`${String(NOW.getTime())}.${last?.id ?? ''}`);
    const all = await h.endpoints.deliveries(BUSINESS_OWNER, created.endpoint.id, {
      status: 'pending',
      cursor: 'no-dot',
    });
    expect(all.items).toHaveLength(3);
    expect(all.nextCursor).toBeNull();
    const withCursor = await h.endpoints.deliveries(BUSINESS_OWNER, created.endpoint.id, {
      cursor: first.nextCursor ?? undefined,
    });
    expect(withCursor.items.length).toBeGreaterThan(0);
  });

  it('answers a delivery of another endpoint as not found', async () => {
    const created = await registered(h);
    const other = await registered(h, ['gift.updated']);
    await h.deliveries.fanOut(reservationEvent(), NOW);
    const ownDelivery = [...h.store.deliveries.values()].find(
      (row) => row.endpointId === created.endpoint.id,
    );
    await expect(
      h.endpoints.delivery(BUSINESS_OWNER, other.endpoint.id, ownDelivery?.id ?? ''),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      h.endpoints.redeliver(BUSINESS_OWNER, other.endpoint.id, ownDelivery?.id ?? '', PERSON),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      h.endpoints.delivery(BUSINESS_OWNER, created.endpoint.id, 'missing'),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses to resend through a disabled endpoint', async () => {
    const created = await registered(h);
    await h.deliveries.fanOut(reservationEvent(), NOW);
    const [delivery] = h.store.deliveries.values();
    await h.endpoints.update(BUSINESS_OWNER, created.endpoint.id, { status: 'disabled' }, PERSON);
    await expect(
      h.endpoints.redeliver(BUSINESS_OWNER, created.endpoint.id, delivery?.id ?? '', PERSON),
    ).rejects.toMatchObject({ reason: 'wrong_state' });
  });

  it('keeps a resend when its job cannot be queued, audited for an administrator', async () => {
    const created = await registered(h);
    await h.deliveries.fanOut(reservationEvent(), NOW);
    const [first] = h.store.deliveries.values();
    if (first === undefined) throw new Error('no delivery');
    const id = first.id;
    h.store.deliveries.set(id, { ...first, status: 'failed' });
    for (const failure of [new Error('redis down'), 'not an error']) {
      Object.assign(h.queues, {
        add: () => Promise.reject(failure),
      });
      // oxlint-disable-next-line no-await-in-loop -- one failure shape each.
      const resent = await h.endpoints.redeliver({ type: 'any' }, created.endpoint.id, id, ADMIN);
      expect(resent.status).toBe('pending');
      const now = h.store.deliveries.get(id);
      if (now !== undefined) h.store.deliveries.set(id, { ...now, status: 'failed' });
    }
    expect(h.audit.records.filter((record) => record.action === 'webhook.redeliver')).toHaveLength(
      2,
    );
  });
});
