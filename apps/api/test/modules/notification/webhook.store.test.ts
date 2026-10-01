/**
 * `WebhookStore` over a fake manager (P91c · `INT-1`): which statement each
 * method chooses, the parameters it binds, and how a raw row is mapped. The
 * SQL itself runs against PostgreSQL in `webhooks.integration.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';

import { WebhookStore } from '../../../src/modules/notification/webhooks/webhook.store.js';

interface Call {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** A manager whose `query` records the call and answers the next canned result. */
function harness(answers: unknown[][] = []) {
  const calls: Call[] = [];
  const manager = {
    query: async (sql: string, params: readonly unknown[] = []) => {
      calls.push({ sql, params });
      return answers.shift() ?? [];
    },
  };
  const dataSource = {
    manager,
    transaction: async <T>(work: (m: typeof manager) => Promise<T>) => work(manager),
  };
  const store = new WebhookStore(dataSource as Partial<DataSource> as DataSource);
  return { store, calls, manager: manager as never };
}

const CREATED = new Date('2026-09-26T10:00:00.000Z');

const ENDPOINT = {
  id: 'ep-1',
  owner_type: 'business',
  business_id: 'b-1',
  url: 'https://hooks.example.com/',
  description: null,
  topics: ['gift.redeemed'],
  status: 'active',
  secret_encrypted: Buffer.from('sealed'),
  secret_hint: 'whsec_abcd',
  created_by: 'u-1',
  updated_by: null,
  last_delivered_at: '2026-09-26T11:00:00.000Z',
  last_failed_at: null,
  created_at: CREATED,
  updated_at: '2026-09-26T10:30:00.000Z',
};

const DELIVERY = {
  id: 'd-1',
  endpoint_id: 'ep-1',
  event_id: 'ev-1',
  topic: 'gift.redeemed',
  payload: { id: 'ev-1' },
  status: 'pending',
  attempts: '2',
  cycle_attempts: 1,
  next_attempt_at: CREATED,
  last_status_code: '500',
  last_error_code: 'http_500',
  delivered_at: null,
  finished_at: null,
  created_at: '2026-09-26T09:00:00.000Z',
};

describe('WebhookStore — endpoints', () => {
  it('maps a raw endpoint row, strings and Dates alike', async () => {
    const h = harness([[ENDPOINT, { ...ENDPOINT, topics: null, description: 'Feed' }]]);
    const [row, other] = await h.store.endpointsOf({ ownerType: 'business', businessId: 'b-1' });
    expect(row).toMatchObject({
      id: 'ep-1',
      ownerType: 'business',
      businessId: 'b-1',
      description: null,
      topics: ['gift.redeemed'],
      createdBy: 'u-1',
      updatedBy: null,
      lastFailedAt: null,
    });
    expect(row?.lastDeliveredAt?.toISOString()).toBe('2026-09-26T11:00:00.000Z');
    expect(row?.createdAt).toBe(CREATED);
    expect(row?.updatedAt.toISOString()).toBe('2026-09-26T10:30:00.000Z');
    // A column that is not an array reads as no topics.
    expect(other?.topics).toEqual([]);
    expect(other?.description).toBe('Feed');
    expect(h.calls[0]?.params).toEqual(['b-1']);
  });

  it('lists the platform’s endpoints with no parameter', async () => {
    const h = harness([[]]);
    expect(await h.store.endpointsOf({ ownerType: 'platform' })).toEqual([]);
    expect(h.calls[0]?.params).toEqual([]);
    expect(h.calls[0]?.sql).toContain(`owner_type = 'platform'`);
  });

  it('builds the console filter from whichever fields are given', async () => {
    const h = harness();
    await h.store.allEndpoints({});
    await h.store.allEndpoints({ ownerType: 'business', businessId: 'b-1' });
    await h.store.allEndpoints({ businessId: 'b-2' });
    expect(h.calls[0]?.sql).not.toContain('WHERE');
    expect(h.calls[0]?.params).toEqual([]);
    expect(h.calls[1]?.params).toEqual(['business', 'b-1']);
    expect(h.calls[1]?.sql).toContain('owner_type = $1 AND business_id = $2');
    expect(h.calls[2]?.sql).toContain('business_id = $1');
  });

  it('reads one endpoint, locking only inside a transaction that asks', async () => {
    const h = harness([[ENDPOINT], []]);
    expect((await h.store.endpoint('ep-1', h.manager, true))?.id).toBe('ep-1');
    expect(await h.store.endpoint('missing')).toBeNull();
    expect(h.calls[0]?.sql).toContain('FOR UPDATE');
    expect(h.calls[1]?.sql).not.toContain('FOR UPDATE');
  });

  it('counts an owner’s endpoints, reading an empty answer as zero', async () => {
    const h = harness([[{ n: 3 }], []]);
    expect(await h.store.countOf({ ownerType: 'platform' }, h.manager)).toBe(3);
    expect(await h.store.countOf({ ownerType: 'business', businessId: 'b-1' }, h.manager)).toBe(0);
    expect(h.calls[1]?.sql).toContain(`owner_type = 'business' AND business_id = $1`);
  });

  it('locks the owner by a namespaced key', async () => {
    const h = harness();
    await h.store.lockOwner({ ownerType: 'business', businessId: 'b-1' }, h.manager);
    expect(h.calls[0]?.params).toEqual(['webhooks:b-1']);
    // P101b: an organization's key names its type, so it never shares a business's lock.
    await h.store.lockOwner({ ownerType: 'organization', organizationId: 'b-1' }, h.manager);
    expect(h.calls[1]?.params).toEqual(['webhooks:organization:b-1']);
  });

  it('inserts, updates, rotates and deletes', async () => {
    const h = harness([[ENDPOINT], [ENDPOINT], [ENDPOINT], [ENDPOINT], []]);
    const sealed = Buffer.from('x');
    await h.store.insertEndpoint(
      {
        ownerType: 'business',
        businessId: 'b-1',
        organizationId: null,
        url: 'https://hooks.example.com/',
        description: null,
        topics: ['gift.redeemed'],
        secretEncrypted: sealed,
        secretHint: 'whsec_abcd',
        actorId: 'u-1',
      },
      h.manager,
    );
    expect(h.calls[0]?.params).toEqual([
      'business',
      'b-1',
      'https://hooks.example.com/',
      null,
      ['gift.redeemed'],
      sealed,
      'whsec_abcd',
      'u-1',
      null, // P101b: organization_id, $9
    ]);

    await h.store.updateEndpoint('ep-1', {}, null, h.manager);
    // Nothing given: every COALESCE keeps the column, and the description is untouched.
    expect(h.calls[1]?.params).toEqual(['ep-1', null, false, null, null, null, null]);
    await h.store.updateEndpoint(
      'ep-1',
      { url: 'https://x/', description: null, topics: ['gift.updated'], status: 'disabled' },
      'u-2',
      h.manager,
    );
    expect(h.calls[2]?.params).toEqual([
      'ep-1',
      'https://x/',
      true,
      null,
      ['gift.updated'],
      'disabled',
      'u-2',
    ]);

    await h.store.rotateSecret('ep-1', sealed, 'whsec_efgh', 'u-2', h.manager);
    expect(h.calls[3]?.params).toEqual(['ep-1', sealed, 'whsec_efgh', 'u-2']);
    await h.store.deleteEndpoint('ep-1', h.manager);
    expect(h.calls[4]?.sql).toContain('DELETE FROM webhook_endpoints');
  });

  it('finds subscribers and records an endpoint’s last outcome in the right column', async () => {
    const h = harness([[ENDPOINT]]);
    expect(await h.store.subscribers('gift.redeemed', 'b-1', 'o-1')).toHaveLength(1);
    expect(h.calls[0]?.params).toEqual(['gift.redeemed', 'b-1', 'o-1']);
    const at = new Date();
    await h.store.markEndpointOutcome('ep-1', true, at);
    await h.store.markEndpointOutcome('ep-1', false, at);
    expect(h.calls[1]?.sql).toContain('last_delivered_at');
    expect(h.calls[2]?.sql).toContain('last_failed_at');
  });

  it('detaches an erased actor and lists what they created', async () => {
    const h = harness([[{ n: 2 }], [], [ENDPOINT]]);
    expect(await h.store.detachActor('u-1')).toBe(2);
    expect(await h.store.detachActor('u-1')).toBe(0);
    expect(await h.store.createdBy('u-1')).toHaveLength(1);
  });
});

describe('WebhookStore — deliveries', () => {
  const INPUT = {
    id: 'd-1',
    endpointId: 'ep-1',
    eventId: 'ev-1',
    topic: 'gift.redeemed' as const,
    payload: { id: 'ev-1' } as never,
    nextAttemptAt: CREATED,
  };

  it('answers an inserted delivery, and null for a redelivered event', async () => {
    const h = harness([[DELIVERY], []]);
    const row = await h.store.insertDelivery(INPUT);
    expect(row).toMatchObject({
      id: 'd-1',
      attempts: 2,
      cycleAttempts: 1,
      lastStatusCode: 500,
      lastErrorCode: 'http_500',
      deliveredAt: null,
      finishedAt: null,
    });
    expect(row?.nextAttemptAt).toBe(CREATED);
    expect(row?.createdAt.toISOString()).toBe('2026-09-26T09:00:00.000Z');
    expect(h.calls[0]?.params[4]).toBe(JSON.stringify({ id: 'ev-1' }));
    expect(await h.store.insertDelivery(INPUT)).toBeNull();
  });

  it('reads, claims and requeues one delivery, null when nothing matched', async () => {
    const h = harness([
      [{ ...DELIVERY, last_status_code: null, last_error_code: null, next_attempt_at: null }],
      [],
      [DELIVERY],
      [],
      [DELIVERY],
      [],
    ]);
    const read = await h.store.delivery('d-1', h.manager, true);
    expect(read).toMatchObject({ lastStatusCode: null, lastErrorCode: null, nextAttemptAt: null });
    expect(h.calls[0]?.sql).toContain('FOR UPDATE');
    expect(await h.store.delivery('missing')).toBeNull();
    expect(h.calls[1]?.sql).not.toContain('FOR UPDATE');

    const lease = new Date(CREATED.getTime() + 60_000);
    expect((await h.store.claim('d-1', CREATED, lease, h.manager))?.id).toBe('d-1');
    expect(h.calls[2]?.params).toEqual(['d-1', CREATED, lease]);
    expect(await h.store.claim('d-1', CREATED, lease, h.manager)).toBeNull();

    expect((await h.store.requeue('d-1', CREATED, h.manager))?.id).toBe('d-1');
    expect(await h.store.requeue('d-1', CREATED, h.manager)).toBeNull();
  });

  it('records an attempt and moves the delivery by its outcome', async () => {
    const h = harness();
    const delivery = {
      id: 'd-1',
      endpointId: 'ep-1',
      eventId: 'ev-1',
      topic: 'gift.redeemed' as const,
      payload: { id: 'ev-1' } as never,
      status: 'pending' as const,
      attempts: 3,
      cycleAttempts: 1,
      nextAttemptAt: null,
      lastStatusCode: null,
      lastErrorCode: null,
      deliveredAt: null,
      finishedAt: null,
      createdAt: CREATED,
    };
    const at = new Date('2026-09-26T12:00:00.000Z');
    const later = new Date('2026-09-26T12:05:00.000Z');
    await h.store.recordAttempt(delivery, {
      attemptedAt: at,
      statusCode: 200,
      errorCode: null,
      durationMs: 12,
      next: { status: 'delivered' },
    });
    await h.store.recordAttempt(delivery, {
      attemptedAt: at,
      statusCode: 500,
      errorCode: 'http_500',
      durationMs: 12,
      next: { status: 'pending', at: later },
    });
    await h.store.recordAttempt(delivery, {
      attemptedAt: at,
      statusCode: null,
      errorCode: 'timeout',
      durationMs: 5_000,
      next: { status: 'failed' },
    });
    expect(h.calls[0]?.params).toEqual(['d-1', 3, at, 200, null, 12]);
    // delivered: no next attempt, delivered and finished now.
    expect(h.calls[1]?.params).toEqual(['d-1', 'delivered', null, at, at, 200, null]);
    // pending: the next instant, neither delivered nor finished.
    expect(h.calls[3]?.params).toEqual(['d-1', 'pending', later, null, null, 500, 'http_500']);
    // failed: finished, never delivered.
    expect(h.calls[5]?.params).toEqual(['d-1', 'failed', null, null, at, null, 'timeout']);
  });

  it('abandons a pending delivery with its code', async () => {
    const h = harness();
    await h.store.abandon('d-1', 'endpoint_disabled', CREATED, h.manager);
    expect(h.calls[0]?.params).toEqual(['d-1', 'endpoint_disabled', CREATED]);
  });

  it('pages deliveries, adding a status and a keyset only when given', async () => {
    const h = harness([[DELIVERY], []]);
    expect(await h.store.deliveriesOf('ep-1', { limit: 5 })).toHaveLength(1);
    expect(h.calls[0]?.params).toEqual(['ep-1', 5]);
    expect(h.calls[0]?.sql).toContain('LIMIT $2');
    await h.store.deliveriesOf('ep-1', {
      status: 'failed',
      before: { at: CREATED, id: 'd-9' },
      limit: 10,
    });
    expect(h.calls[1]?.params).toEqual(['ep-1', 'failed', CREATED, 'd-9', 10]);
    expect(h.calls[1]?.sql).toContain('($3::timestamptz, $4::uuid)');
    expect(h.calls[1]?.sql).toContain('LIMIT $5');
  });

  it('maps attempts, the overdue list and the prune count', async () => {
    const h = harness([
      [
        {
          delivery_id: 'd-1',
          attempt: '1',
          attempted_at: CREATED,
          status_code: '502',
          error_code: null,
          duration_ms: '40',
        },
        {
          delivery_id: 'd-1',
          attempt: 2,
          attempted_at: '2026-09-26T10:01:00.000Z',
          status_code: null,
          error_code: 'timeout',
          duration_ms: 5000,
        },
      ],
      [{ id: 'd-1', next_attempt_at: '2026-09-26T10:05:00.000Z' }],
      [{ n: 4 }],
      [],
    ]);
    const attempts = await h.store.attemptsOf('d-1');
    expect(attempts).toEqual([
      {
        deliveryId: 'd-1',
        attempt: 1,
        attemptedAt: CREATED,
        statusCode: 502,
        errorCode: null,
        durationMs: 40,
      },
      {
        deliveryId: 'd-1',
        attempt: 2,
        attemptedAt: new Date('2026-09-26T10:01:00.000Z'),
        statusCode: null,
        errorCode: 'timeout',
        durationMs: 5000,
      },
    ]);
    expect(await h.store.overdue(CREATED, 10)).toEqual([
      { id: 'd-1', nextAttemptAt: new Date('2026-09-26T10:05:00.000Z') },
    ]);
    expect(await h.store.prune(CREATED, 100)).toBe(4);
    expect(await h.store.prune(CREATED, 100)).toBe(0);
  });

  it('runs a unit of work in a transaction', async () => {
    const h = harness();
    expect(await h.store.transaction(async () => 'done')).toBe('done');
  });
});
