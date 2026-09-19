/**
 * The masonry card actions and the debounced roll-up — PDD §7 step 4,
 * `HOME-3`, `HOME-6`.
 *
 * TASK-020's third acceptance criterion, "action log write + aggregate job",
 * and it has four parts that fail independently:
 *
 * 1. **Both Cassandra tables, in one batch.** `product_actions_by_user` is what
 *    makes `AUTH-6` erasure possible at all, so "the log was written" is only
 *    half the property — a design that wrote one table would pass a naive test
 *    and leave every person's rows undeletable.
 * 2. **A burst enqueues one job.** The debounce is BullMQ refusing a duplicate
 *    job id, not a timer, so the assertion is on the *id* and on the count.
 * 3. **The roll-up is idempotent.** Running it twice must leave the totals
 *    unchanged. BullMQ gives every job five attempts and redelivers a job whose
 *    worker died mid-run, so this is a real case rather than a hypothetical.
 * 4. **The failure policy differs by part, deliberately.** A Cassandra failure
 *    is told to the caller; a queue failure is not, because the action is
 *    already durable and refusing a like over a blinking queue is worse.
 */

import { describe, expect, it } from 'vitest';

import {
  ProductActionService,
  utcDay,
} from '../../../src/modules/business/products/product-action.service.js';
import { ProductStatsProcessor } from '../../../src/modules/business/products/product-stats.processor.js';
import { PRODUCT_STATS_DEBOUNCE_MS } from '../../../src/modules/business/products/product.constants.js';
import { BUSINESS, businessRow, fakeConfig, fakeDataSource } from './support/fakes.js';
import {
  ACTOR,
  ACTOR_PRINCIPAL,
  FakeQuickActions,
  FakeCassandra,
  FakeProductStore,
  FakeQueue,
  FakeRedisCounter,
  productRow,
} from './support/product-fakes.js';

const DAY = utcDay(new Date());

/** A `ProductService` narrowed to the one method `ProductActionService` calls. */
class FakeProducts {
  constructor(private readonly store: FakeProductStore) {}

  async getPublic(id: string) {
    const row = await this.store.findById(id);
    if (row === undefined || row.status !== 'active') {
      throw Object.assign(new Error('No such product.'), { reason: 'not_found' });
    }
    return row;
  }

  /** Any status: a gift counted after its product was archived still happened (P76). */
  async get(id: string) {
    const row = await this.store.findById(id);
    if (row === undefined)
      throw Object.assign(new Error('No such product.'), { reason: 'not_found' });
    return row;
  }
}

class FakeBusinesses {
  listing = businessRow({ id: BUSINESS, website: 'https://joes.test' });

  async get() {
    return this.listing;
  }
}

function build(configOverrides: Record<string, unknown> = {}) {
  const store = new FakeProductStore();
  const cassandra = new FakeCassandra();
  const queue = new FakeQueue();
  const redis = new FakeRedisCounter();
  const businesses = new FakeBusinesses();
  const content = new FakeQuickActions();
  const actions = new ProductActionService(
    cassandra as never,
    queue as never,
    redis as never,
    fakeConfig(configOverrides),
    new FakeProducts(store) as never,
    businesses as never,
    content as never,
  );
  return { store, cassandra, queue, redis, businesses, actions, content };
}

/** The roll-up worker, with a `QueueService` narrowed to the dead-letter call. */
function processor() {
  const store = new FakeProductStore();
  const cassandra = new FakeCassandra();
  const worker = new ProductStatsProcessor(
    { deadLetter: async () => undefined } as never,
    fakeDataSource(),
    cassandra as never,
    store as never,
  );
  return { store, cassandra, worker };
}

/** The slice of a BullMQ `Job` that `JeigerWorkerHost.process` reads. */
const job = (data: unknown) => ({ data, name: 'roll-up', attemptsMade: 0, opts: {} }) as never;

function liveProduct(store: FakeProductStore, overrides = {}) {
  return store.put(productRow({ businessId: BUSINESS, status: 'active', ...overrides }));
}

describe('the action log', () => {
  it('writes both tables in one batch', async () => {
    const { actions, store, cassandra } = build();
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, 'GB');

    expect(cassandra.batches).toHaveLength(1);
    const [batch] = cassandra.batches;
    expect(batch).toHaveLength(2);
    expect(batch?.[0]?.query).toContain('product_action_log');
    expect(batch?.[1]?.query).toContain('product_actions_by_user');
  });

  it('never string-builds CQL: the type, the rating and the ids are all bound', async () => {
    const { actions, store, cassandra } = build();
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'rate', rating: 4 }, ACTOR_PRINCIPAL, 'GB');

    const [batch] = cassandra.batches;
    for (const statement of batch ?? []) {
      expect(statement.query).not.toContain(ACTOR);
      expect(statement.query).not.toContain('rate');
    }
    expect(batch?.[0]?.params).toContain(4);
    expect(batch?.[0]?.params).toContain(ACTOR);
  });

  it('denormalises the business, the category and the region for HOME-6’s charts', async () => {
    const { actions, store, cassandra } = build();
    const product = liveProduct(store, { categoryId: 'category-1' });

    await actions.record(product.id, { type: 'share' }, ACTOR_PRINCIPAL, 'GB');

    const params = cassandra.batches[0]?.[0]?.params ?? [];
    expect(params).toContain(BUSINESS);
    expect(params).toContain('category-1');
    expect(params).toContain('GB');
  });

  it('lets Cassandra generate the timeuuid rather than this process', async () => {
    // Two API replicas with drifting clocks still order consistently inside a
    // partition only if `now()` is server-side.
    const { actions, store, cassandra } = build();
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);

    expect(cassandra.batches[0]?.[0]?.query).toContain('now()');
  });

  it('refuses an action on a product that is not live', async () => {
    const { actions, store } = build();
    store.put(productRow({ id: 'draft', businessId: BUSINESS, status: 'draft' }));

    await expect(
      actions.record('draft', { type: 'like' }, ACTOR_PRINCIPAL, null),
    ).rejects.toThrow();
  });

  it('counts a paid gift for its sender through recordGift (P76), and ignores an unknown product', async () => {
    const { actions, store, cassandra } = build();
    const product = liveProduct(store);

    await actions.recordGift(product.id, ACTOR_PRINCIPAL.id, new Date('2026-09-19T10:00:00.000Z'));
    await actions.recordGift('no-such-product', ACTOR_PRINCIPAL.id);

    expect(cassandra.batches).toHaveLength(1);
    const params = cassandra.batches[0]?.[0]?.params ?? [];
    expect(params).toContain('gift');
    expect(params).toContain(ACTOR_PRINCIPAL.id);
  });

  it('refuses `gift` by name rather than logging a number nobody can pay for', async () => {
    const { actions, store, cassandra } = build();
    const product = liveProduct(store);

    await expect(
      actions.record(product.id, { type: 'gift' }, ACTOR_PRINCIPAL, null),
    ).rejects.toMatchObject({
      reason: 'not_yet',
    });
    expect(cassandra.batches).toHaveLength(0);
  });

  it('tells the caller when the write itself failed', async () => {
    // The record is the point. A client has to be able to retry rather than
    // believe a like landed.
    const { actions, store, cassandra } = build();
    const product = liveProduct(store);
    cassandra.failing = true;

    await expect(
      actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null),
    ).rejects.toThrow();
  });
});

/*
 * P22 · `HOME-3`. The two actions that stopped being only a log line.
 *
 * `ProductActionService` still owns the log and the counters; the *effects* are
 * `modules/content`'s, through a two-method port. What is asserted here is the
 * seam — that the right method is called with the right entity, that the log is
 * still written, and that the ordering holds when content refuses.
 */
describe('the effects', () => {
  it('sends a wishlist to the collections module, and still logs the tap', async () => {
    const { actions, store, content, cassandra } = build();
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'wishlist' }, ACTOR_PRINCIPAL, 'GB');

    expect(content.saved).toEqual([{ entityType: 'product', entityId: product.id, userId: ACTOR }]);
    expect(cassandra.batches).toHaveLength(1);
  });

  it('sends a rating to the reviews module, with the number the client sent', async () => {
    const { actions, store, content } = build();
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'rate', rating: 4 }, ACTOR_PRINCIPAL, 'GB');

    expect(content.rated).toEqual([
      { entityType: 'product', entityId: product.id, userId: ACTOR, rating: 4 },
    ]);
  });

  it('performs nothing for the four actions that are only a log line', async () => {
    const { actions, store, content, cassandra } = build();
    const product = liveProduct(store);

    // Sequentially: each one charges the same daily like counter and appends to
    // the same batch list, and asserting on four in flight at once would be
    // asserting on an ordering nothing promises.
    for (const type of ['like', 'share', 'visit', 'create_event'] as const) {
      // eslint-disable-next-line no-await-in-loop -- see above
      await actions.record(product.id, { type }, ACTOR_PRINCIPAL, 'GB');
    }

    expect(content.saved).toHaveLength(0);
    expect(content.rated).toHaveLength(0);
    expect(cassandra.batches).toHaveLength(4);
  });

  it('does not log a tap the effect refused', async () => {
    // The ordering is the point: a counter that moved for an action the user
    // was told had failed is a number that means nothing.
    const { actions, store, content, cassandra, queue } = build();
    const product = liveProduct(store);
    content.refuse = Object.assign(new Error('That collection is full.'), { reason: 'limit' });

    await expect(
      actions.record(product.id, { type: 'wishlist' }, ACTOR_PRINCIPAL, 'GB'),
    ).rejects.toThrow('That collection is full.');

    expect(cassandra.batches).toHaveLength(0);
    expect(queue.jobs).toHaveLength(0);
  });

  it('lets the refusal through unchanged, so the controller maps it by reason', async () => {
    const { actions, store, content } = build();
    const product = liveProduct(store);
    content.refuse = Object.assign(new Error('A rating is between 1 and 5.'), {
      reason: 'invalid',
    });

    await expect(
      actions.record(product.id, { type: 'rate', rating: 4 }, ACTOR_PRINCIPAL, 'GB'),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('charges the like ceiling before it reaches content', async () => {
    // A `like` performs nothing, so this only pins the order of the two gates:
    // an account past its daily ceiling is refused without anything else being
    // consulted.
    const { actions, store, content } = build({ 'product.likes_per_user_per_day': 0 });
    const product = liveProduct(store);

    await expect(
      actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, 'GB'),
    ).rejects.toMatchObject({ reason: 'rate_limited' });
    expect(content.saved).toHaveLength(0);
  });
});

describe('the debounce', () => {
  it('schedules one delayed roll-up per product and day', async () => {
    const { actions, store, queue } = build();
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);

    expect(queue.jobs).toHaveLength(1);
    expect(queue.jobs[0]).toMatchObject({
      queue: 'product-stats',
      data: { productId: product.id, day: DAY },
      options: {
        idempotencyKey: `product-stats:${product.id}:${DAY}`,
        delay: PRODUCT_STATS_DEBOUNCE_MS,
      },
    });
  });

  it('collapses a burst into that one job', async () => {
    const { actions, store, queue } = build();
    const product = liveProduct(store);

    for (let index = 0; index < 50; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a burst is sequential here on purpose
      await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);
    }

    expect(queue.jobs).toHaveLength(1);
  });

  it('schedules again once the window has closed', async () => {
    const { actions, store, queue } = build();
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);
    queue.drain(); // what running the delayed job does to its id
    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);

    expect(queue.jobs).toHaveLength(2);
  });

  it('keys the debounce per product, so two products do not share a window', async () => {
    const { actions, store, queue } = build();
    const first = liveProduct(store, { id: 'first' });
    const second = liveProduct(store, { id: 'second', slug: 'second' });

    await actions.record(first.id, { type: 'like' }, ACTOR_PRINCIPAL, null);
    await actions.record(second.id, { type: 'like' }, ACTOR_PRINCIPAL, null);

    expect(queue.jobs).toHaveLength(2);
  });

  it('does not fail the action when the queue is unreachable', async () => {
    // The action is already durable; a lost job costs a stale counter until the
    // next action schedules another.
    const { actions, store, queue, cassandra } = build();
    const product = liveProduct(store);
    queue.failing = true;

    await expect(
      actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null),
    ).resolves.toMatchObject({
      recorded: true,
    });
    expect(cassandra.batches).toHaveLength(1);
  });
});

describe('the daily like ceiling', () => {
  it('allows likes up to `product.likes_per_user_per_day`', async () => {
    const { actions, store } = build({ 'product.likes_per_user_per_day': 2 });
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);
    await expect(
      actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null),
    ).resolves.toMatchObject({
      recorded: true,
    });
  });

  it('refuses the one past it', async () => {
    const { actions, store } = build({ 'product.likes_per_user_per_day': 2 });
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);
    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);

    await expect(
      actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null),
    ).rejects.toMatchObject({
      reason: 'rate_limited',
    });
  });

  it('counts per account, not per product', async () => {
    const { actions, store } = build({ 'product.likes_per_user_per_day': 1 });
    const first = liveProduct(store, { id: 'first' });
    const second = liveProduct(store, { id: 'second', slug: 'second' });

    await actions.record(first.id, { type: 'like' }, ACTOR_PRINCIPAL, null);

    await expect(
      actions.record(second.id, { type: 'like' }, ACTOR_PRINCIPAL, null),
    ).rejects.toMatchObject({
      reason: 'rate_limited',
    });
  });

  it('does not charge the other six actions against it', async () => {
    const { actions, store } = build({ 'product.likes_per_user_per_day': 1 });
    const product = liveProduct(store);

    for (const type of ['wishlist', 'share', 'create_event'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, to charge each
      await actions.record(product.id, { type }, ACTOR_PRINCIPAL, null);
    }

    await expect(
      actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null),
    ).resolves.toMatchObject({
      recorded: true,
    });
  });

  it('expires the key, so the window is a day rather than forever', async () => {
    const { actions, store, redis } = build();
    const product = liveProduct(store);

    await actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null);

    expect([...redis.expiries.values()][0]).toBeGreaterThan(24 * 60 * 60);
  });

  it('fails **closed** when Redis is unreachable', async () => {
    // An anti-spam control that opens when its store is away is a control an
    // attacker can arrange to be absent — the `QuotaService` rule.
    const { actions, store, redis, cassandra } = build();
    const product = liveProduct(store);
    redis.failing = true;

    await expect(
      actions.record(product.id, { type: 'like' }, ACTOR_PRINCIPAL, null),
    ).rejects.toMatchObject({
      reason: 'rate_limited',
    });
    expect(cassandra.batches).toHaveLength(0);
  });
});

describe('Visit Site', () => {
  it('answers with the product’s own URL', async () => {
    const { actions, store } = build();
    const product = liveProduct(store, { url: 'https://shop.test/mug' });

    await expect(
      actions.record(product.id, { type: 'visit' }, ACTOR_PRINCIPAL, null),
    ).resolves.toMatchObject({
      url: 'https://shop.test/mug',
    });
  });

  it('falls back to the listing’s website', async () => {
    const { actions, store } = build();
    const product = liveProduct(store, { url: null });

    await expect(
      actions.record(product.id, { type: 'visit' }, ACTOR_PRINCIPAL, null),
    ).resolves.toMatchObject({
      url: 'https://joes.test',
    });
  });

  it('records the click before it answers', async () => {
    const { actions, store, cassandra } = build();
    const product = liveProduct(store, { url: 'https://shop.test/mug' });

    await actions.record(product.id, { type: 'visit' }, ACTOR_PRINCIPAL, null);

    expect(cassandra.batches).toHaveLength(1);
  });

  it('refuses when there is nowhere to go', async () => {
    const { actions, store, businesses } = build();
    businesses.listing = { ...businesses.listing, website: null } as never;
    const product = liveProduct(store, { url: null });

    await expect(
      actions.record(product.id, { type: 'visit' }, ACTOR_PRINCIPAL, null),
    ).rejects.toMatchObject({
      reason: 'no_url',
    });
  });
});

describe('the aggregate job', () => {
  it('counts one day’s partition by action type', async () => {
    const { worker, cassandra, store } = processor();
    cassandra.rowsToReturn = [
      { type: 'like' },
      { type: 'like' },
      { type: 'wishlist' },
      { type: 'create_event' },
      { type: 'visit' },
    ];

    await worker.process(job({ productId: 'p1', day: '2026-06-01' }));

    expect(store.totals.get('p1')).toMatchObject({
      likes: 2,
      wishlists: 1,
      createEvents: 1,
      visits: 1,
      rates: 0,
      gifts: 0,
      shares: 0,
    });
  });

  it('leaves the totals unchanged when it runs twice — the redelivery case', async () => {
    const { worker, cassandra, store } = processor();
    cassandra.rowsToReturn = [{ type: 'like' }, { type: 'like' }];

    await worker.process(job({ productId: 'p1', day: '2026-06-01' }));
    await worker.process(job({ productId: 'p1', day: '2026-06-01' }));

    expect(store.totals.get('p1')?.likes).toBe(2);
  });

  it('adds a second day to the same total', async () => {
    const { worker, cassandra, store } = processor();

    cassandra.rowsToReturn = [{ type: 'like' }, { type: 'like' }];
    await worker.process(job({ productId: 'p1', day: '2026-06-01' }));

    cassandra.rowsToReturn = [{ type: 'like' }];
    await worker.process(job({ productId: 'p1', day: '2026-06-02' }));

    expect(store.totals.get('p1')?.likes).toBe(3);
  });

  it('moves the total **down** when a day is recounted lower', async () => {
    // A day whose rows were lost is written as zeroes rather than left as a
    // number nothing supports.
    const { worker, cassandra, store } = processor();

    cassandra.rowsToReturn = [{ type: 'like' }, { type: 'like' }, { type: 'like' }];
    await worker.process(job({ productId: 'p1', day: '2026-06-01' }));

    cassandra.rowsToReturn = [{ type: 'like' }];
    await worker.process(job({ productId: 'p1', day: '2026-06-01' }));

    expect(store.totals.get('p1')?.likes).toBe(1);
  });

  it('skips a type this build does not know, rather than stalling on a deploy', async () => {
    const { worker, cassandra, store } = processor();
    cassandra.rowsToReturn = [{ type: 'like' }, { type: 'telepathy' }];

    const result = await worker.process(job({ productId: 'p1', day: '2026-06-01' }));

    expect(result).toMatchObject({ counted: 1 });
    expect(store.totals.get('p1')?.likes).toBe(1);
  });

  it('reads exactly one partition', async () => {
    const { worker, cassandra } = processor();

    await worker.process(job({ productId: 'p1', day: '2026-06-01' }));

    expect(cassandra.executed).toHaveLength(1);
    expect(cassandra.executed[0]?.query).toContain('WHERE product_id = ? AND day = ?');
    expect(cassandra.executed[0]?.params).toEqual(['p1', '2026-06-01']);
  });

  it('dead-letters a malformed payload instead of retrying it four more times', async () => {
    const { worker } = processor();

    await expect(worker.process(job({ productId: 'p1', day: 'yesterday' }))).rejects.toThrow(
      /YYYY-MM-DD/u,
    );
  });
});
