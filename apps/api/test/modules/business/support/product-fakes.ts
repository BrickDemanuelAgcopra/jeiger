/**
 * In-memory stand-ins for what `products/` reaches outside itself.
 *
 * Beside `fakes.ts` rather than inside it, because the two sets answer for
 * different collaborators and a single 900-line file would hide which service
 * grew a dependency. `FakeConfigStore`, `FakeAudit`, `FakeEventBus`,
 * `fakeDataSource` and `businessRow` are shared and imported from there — a
 * second `FakeConfigStore` resolving its own defaults would be the drift these
 * fakes exist to prevent.
 *
 * Every one of these is a narrow port in production too: `ProductStore`'s few
 * methods, `MediaLookupPort`'s three, `CassandraKeyspaceClient`'s `execute`,
 * `rows` and `batch`, `QueueService.add`. That is what makes each a few lines
 * rather than a Testcontainers boot; the integration suite covers the SQL and
 * the CQL, and these cover the rules.
 */

import { PRODUCT_COUNTER_FIELDS } from '../../../../src/modules/business/products/product.constants.js';
import type { DailyCounts } from '../../../../src/modules/business/products/product.store.js';
import type { ProductRow } from '../../../../src/modules/business/products/entities/product.entity.js';

export const PRODUCT = 'aaaaaaaa-2222-4333-8444-555555555555';
export const OTHER_PRODUCT = 'bbbbbbbb-2222-4333-8444-555555555555';
export const MEDIA = 'cccccccc-2222-4333-8444-555555555555';
export const OTHER_MEDIA = 'dddddddd-2222-4333-8444-555555555555';
export const ACTOR = 'eeeeeeee-2222-4333-8444-555555555555';

/**
 * The whole principal `ProductActionService.record` now takes.
 *
 * P22 widened that parameter from a user id: the two card actions that *do*
 * something go through `CONTENT_QUICK_ACTIONS`, whose methods end in a
 * visibility question `ContentSubjectRegistry` answers about a viewer.
 */
export const ACTOR_PRINCIPAL = {
  id: ACTOR,
  userType: 'consumer',
  status: 'active',
  emailVerified: true,
  phoneVerified: false,
  sessionId: 'session-1',
  roles: [],
} as unknown as import('../../../../src/modules/identity/identity.types.js').Principal;

/**
 * A `CONTENT_QUICK_ACTIONS` that records what it was asked to do.
 *
 * Narrow in production too — two methods and no reads — so the double is the
 * whole port. `refuse` makes the next call throw, which is how the "a refusal
 * from content is not logged as a tap" test is written.
 */
export class FakeQuickActions {
  readonly saved: { entityType: string; entityId: string; userId: string }[] = [];
  readonly rated: { entityType: string; entityId: string; userId: string; rating: number }[] = [];
  refuse: Error | undefined;
  /** What each person's Wishlist holds now — `userId:entityId` (TASK-181). */
  readonly wishlist = new Set<string>();
  /** TASK-294: the combination each wish names — `userId:entityId` → variant. */
  readonly wishedVariants = new Map<string, { id: string; label: string }>();

  async save(
    principal: { id: string },
    entityType: string,
    entityId: string,
    variant?: { id: string; label: string },
  ): Promise<boolean> {
    if (this.refuse) throw this.refuse;
    this.saved.push({ entityType, entityId, userId: principal.id });
    if (variant !== undefined) this.wishedVariants.set(`${principal.id}:${entityId}`, variant);
    const key = `${principal.id}:${entityId}`;
    if (this.wishlist.has(key)) return false;
    this.wishlist.add(key);
    return true;
  }

  async unsave(principal: { id: string }, _entityType: string, entityId: string): Promise<boolean> {
    if (this.refuse) throw this.refuse;
    return this.wishlist.delete(`${principal.id}:${entityId}`);
  }

  async wishedAmong(
    principal: { id: string },
    _entityType: string,
    entityIds: readonly string[],
  ): Promise<Set<string>> {
    return new Set(entityIds.filter((id) => this.wishlist.has(`${principal.id}:${id}`)));
  }

  async wishlistCount(_entityType: string, entityId: string): Promise<number> {
    return [...this.wishlist].filter((key) => key.endsWith(`:${entityId}`)).length;
  }

  async ratingsAmong(
    principal: { id: string },
    _entityType: string,
    entityIds: readonly string[],
  ): Promise<Map<string, number>> {
    const mine = new Map<string, number>();
    for (const entry of this.rated) {
      if (entry.userId === principal.id && entityIds.includes(entry.entityId)) {
        mine.set(entry.entityId, entry.rating);
      }
    }
    return mine;
  }

  async rate(
    principal: { id: string },
    entityType: string,
    entityId: string,
    rating: number,
  ): Promise<void> {
    if (this.refuse) throw this.refuse;
    this.rated.push({ entityType, entityId, userId: principal.id, rating });
  }
}

/**
 * `ProductLikeStore` over a set of `productId:userId`, with a transaction that
 * **rolls back** — so "a refused charge leaves no like behind" is a rule these
 * tests can see, as Postgres would enforce it.
 */
export class FakeLikeStore {
  readonly rows = new Map<string, Date>();

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    const before = new Map(this.rows);
    try {
      return await work(undefined as never);
    } catch (error) {
      this.rows.clear();
      for (const [key, at] of before) this.rows.set(key, at);
      throw error;
    }
  }

  async like(productId: string, userId: string): Promise<boolean> {
    const key = `${productId}:${userId}`;
    if (this.rows.has(key)) return false;
    this.rows.set(key, new Date('2026-06-02T00:00:00Z'));
    return true;
  }

  async unlike(productId: string, userId: string): Promise<boolean> {
    return this.rows.delete(`${productId}:${userId}`);
  }

  async count(productId: string): Promise<number> {
    return [...this.rows.keys()].filter((key) => key.startsWith(`${productId}:`)).length;
  }

  async likedAmong(userId: string, productIds: readonly string[]): Promise<Set<string>> {
    return new Set(productIds.filter((id) => this.rows.has(`${id}:${userId}`)));
  }

  async likesBy(userId: string) {
    return [...this.rows]
      .filter(([key]) => key.endsWith(`:${userId}`))
      .map(([key, createdAt]) => ({ productId: key.split(':')[0] ?? '', userId, createdAt }));
  }

  async deleteLikesBy(userId: string): Promise<number> {
    let removed = 0;
    // Deleting the entry being visited is safe in a Map's iteration.
    for (const key of this.rows.keys()) {
      if (key.endsWith(`:${userId}`)) {
        this.rows.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

/** A product with the defaults a fresh row has, overridable per test. */
export function productRow(overrides: Partial<ProductRow> = {}): ProductRow {
  return {
    id: PRODUCT,
    businessId: '44444444-2222-4333-8444-555555555555',
    slug: 'house-blend',
    name: 'House Blend',
    description: null,
    priceMinor: '1999',
    currency: 'GBP',
    categoryId: null,
    tags: [],
    images: [],
    stockStatus: 'in_stock',
    url: null,
    featured: false,
    status: 'active',
    moderationNote: null,
    createdAt: new Date('2026-06-01T00:00:00Z'),
    updatedAt: new Date('2026-06-01T00:00:00Z'),
    ...overrides,
  } as ProductRow;
}

/**
 * A `ProductStore` that is a pair of `Map`s.
 *
 * Only the methods the services under test call, which is the point of a fake
 * over a mock: adding a method here means a service started needing it, and
 * that is a change worth noticing in review.
 *
 * `applyDailyCounts` reproduces the **delta** arithmetic the real statement
 * does, because that arithmetic is the thing the aggregate tests are about.
 * A fake that just stored the counts would pass an idempotency test the
 * production statement could still fail.
 */
export class FakeProductStore {
  readonly products = new Map<string, ProductRow>();
  readonly totals = new Map<string, Record<string, number>>();
  readonly daily = new Map<string, Record<string, number>>();
  /** What `search` answers with, so the search tests drive the service not SQL. */
  searchRows: Record<string, unknown>[] = [];

  private sequence = 0;

  put(row: ProductRow): ProductRow {
    this.products.set(row.id, row);
    return row;
  }

  async findById(id: string): Promise<ProductRow | undefined> {
    return this.products.get(id);
  }

  /* ------------------------------------------- P21's batch read and walk */

  async findManyByIds(ids: readonly string[]): Promise<Map<string, ProductRow>> {
    const found = new Map<string, ProductRow>();
    for (const id of ids) {
      const row = this.products.get(id);
      if (row !== undefined) found.set(id, row);
    }
    return found;
  }

  /** Ordered by id, as the keyset walk is — a stable order is what the sweep needs. */
  async scanIds(after: string | null, limit: number): Promise<string[]> {
    const all = [...this.products.keys()].toSorted();
    const start = after === null ? 0 : all.findIndex((id) => id > after);
    return start === -1 ? [] : all.slice(start, start + limit);
  }

  async findBySlug(businessId: string, slug: string): Promise<ProductRow | undefined> {
    return [...this.products.values()].find(
      (row) => row.businessId === businessId && row.slug === slug,
    );
  }

  async slugTaken(businessId: string, slug: string, exceptId?: string): Promise<boolean> {
    return [...this.products.values()].some(
      (row) => row.businessId === businessId && row.slug === slug && row.id !== exceptId,
    );
  }

  async countForBusiness(businessId: string): Promise<number> {
    return [...this.products.values()].filter(
      (row) => row.businessId === businessId && row.status !== 'archived',
    ).length;
  }

  async countFeatured(businessId: string, exceptId?: string): Promise<number> {
    return [...this.products.values()].filter(
      (row) => row.businessId === businessId && row.featured && row.id !== exceptId,
    ).length;
  }

  async insert(row: Partial<ProductRow>): Promise<ProductRow> {
    this.sequence += 1;
    const created = productRow({
      ...row,
      id: `product-${String(this.sequence).padStart(4, '0')}`,
    });
    this.products.set(created.id, created);
    return created;
  }

  async update(id: string, patch: Partial<ProductRow>): Promise<ProductRow | undefined> {
    const existing = this.products.get(id);
    if (existing === undefined) return undefined;
    const updated = { ...existing, ...patch, updatedAt: new Date() };
    this.products.set(id, updated);
    return updated;
  }

  async list(): Promise<{ items: ProductRow[]; total: number }> {
    const items = [...this.products.values()];
    return { items, total: items.length };
  }

  async search(_query: unknown, limit: number, offset: number): Promise<Record<string, unknown>[]> {
    return this.searchRows.slice(offset, offset + limit);
  }

  async statsFor(productId: string): Promise<Record<string, unknown> | undefined> {
    const totals = this.totals.get(productId);
    return totals === undefined
      ? undefined
      : { productId, ...totals, lastAggregatedAt: '2026-06-01T00:00:00.000Z' };
  }

  async dailyFor(productId: string, day: string): Promise<DailyCounts | undefined> {
    return this.daily.get(`${productId}:${day}`) as DailyCounts | undefined;
  }

  /** The production statement's arithmetic, reproduced — see the class header. */
  async applyDailyCounts(productId: string, day: string, counts: DailyCounts): Promise<void> {
    const key = `${productId}:${day}`;
    const previous = this.daily.get(key) ?? zero();
    const totals = this.totals.get(productId) ?? zero();

    for (const field of PRODUCT_COUNTER_FIELDS) {
      const delta = counts[field] - (previous[field] ?? 0);
      totals[field] = Math.max((totals[field] ?? 0) + delta, 0);
    }

    this.daily.set(key, { ...counts });
    this.totals.set(productId, totals);
  }
}

function zero(): Record<string, number> {
  return Object.fromEntries(PRODUCT_COUNTER_FIELDS.map((field) => [field, 0]));
}

/** `MediaLookupPort` — the ownership answer `products.images` is checked against. */
export class FakeMediaLookup {
  readonly owned = new Map<string, string[]>();

  give(ownerType: string, ownerId: string, ids: string[]): void {
    this.owned.set(`${ownerType}:${ownerId}`, ids);
  }

  async countFor(): Promise<number> {
    return 0;
  }

  async profileMediaIds(): Promise<string[]> {
    return [];
  }

  async mediaIdsFor(ownerType: string, ownerId: string): Promise<string[]> {
    return this.owned.get(`${ownerType}:${ownerId}`) ?? [];
  }
}

/** One statement a fake Cassandra client was asked to run. */
export interface RecordedCql {
  readonly query: string;
  readonly params: readonly unknown[];
}

/**
 * A `CassandraService` whose keyspace client records what it was asked.
 *
 * `batch` is recorded as a batch rather than flattened, because "both rows in
 * **one** batch" is a property the action tests assert: two separate `execute`
 * calls would be a different design with a different failure mode.
 */
export class FakeCassandra {
  readonly executed: RecordedCql[] = [];
  readonly batches: RecordedCql[][] = [];
  /** What the next `rows()` answers with, newest set wins. */
  rowsToReturn: Record<string, unknown>[] = [];
  /** Set to throw from every call, for the failure-path tests. */
  failing = false;

  for(_keyspace: string) {
    return {
      execute: async (query: string, params: readonly unknown[] = []) => {
        if (this.failing) throw new Error('cassandra is away');
        this.executed.push({ query, params });
        return { rows: [] };
      },
      rows: async (query: string, params: readonly unknown[] = []) => {
        if (this.failing) throw new Error('cassandra is away');
        this.executed.push({ query, params });
        return this.rowsToReturn.map((row) => ({
          get: (name: string) => row[name],
        }));
      },
      batch: async (statements: RecordedCql[]) => {
        if (this.failing) throw new Error('cassandra is away');
        this.batches.push(statements);
        return { rows: [] };
      },
    };
  }
}

/** One job a fake `QueueService` was asked to enqueue. */
export interface RecordedJob {
  readonly queue: string;
  readonly name: string;
  readonly data: unknown;
  readonly options: { idempotencyKey?: string; delay?: number };
}

/**
 * A `QueueService` that reproduces BullMQ's **job-id** semantics.
 *
 * That is the whole point: the debounce is not a timer, it is BullMQ refusing a
 * second job with an id that already exists. A fake that appended every call
 * would let a broken debounce pass, so this one keeps a set of live ids and
 * silently no-ops a repeat, exactly as `Queue.add` does.
 */
export class FakeQueue {
  readonly jobs: RecordedJob[] = [];
  private readonly live = new Set<string>();
  /** Set to throw from `add`, for the "a lost job never fails the action" test. */
  failing = false;

  async add(
    queue: string,
    name: string,
    data: unknown,
    options: { idempotencyKey?: string; delay?: number } = {},
  ): Promise<unknown> {
    if (this.failing) throw new Error('redis is away');

    const id = options.idempotencyKey;
    if (id !== undefined && this.live.has(id)) return { id };
    if (id !== undefined) this.live.add(id);

    this.jobs.push({ queue, name, data, options });
    return { id };
  }

  /** What running a delayed job would do: free its id for the next window. */
  drain(): void {
    this.live.clear();
  }
}

/** A `RedisCounter` that is one `Map`. Fixed-window, like the real key. */
export class FakeRedisCounter {
  readonly counts = new Map<string, number>();
  readonly expiries = new Map<string, number>();
  failing = false;

  async incr(key: string): Promise<number> {
    if (this.failing) throw new Error('redis is away');
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    if (this.failing) throw new Error('redis is away');
    this.expiries.set(key, seconds);
    return 1;
  }

  async pttl(): Promise<number> {
    return -1;
  }
}

/**
 * The slice of `CategoryService` that `ProductService` asks: `get`, with the
 * real one's refusal for an id it does not hold. `cat` is the active product
 * category the older tests file under; the business twin and the disabled one
 * are what TASK-257's refusal is about.
 */
export class FakeCategories {
  readonly rows = new Map<
    string,
    { id: string; name: string; kind: string; status: string; parentId: string | null }
  >([
    ['cat', { id: 'cat', name: 'Cat', kind: 'product', status: 'active', parentId: null }],
    [
      'business-cat',
      { id: 'business-cat', name: 'Biz', kind: 'business', status: 'active', parentId: null },
    ],
    [
      'disabled-cat',
      { id: 'disabled-cat', name: 'Off', kind: 'product', status: 'disabled', parentId: null },
    ],
    // TASK-257b: a root with one active kind, and that kind.
    [
      'root-cat',
      { id: 'root-cat', name: 'Food & Drink', kind: 'product', status: 'active', parentId: null },
    ],
    [
      'kind-cat',
      { id: 'kind-cat', name: 'Drinks', kind: 'product', status: 'active', parentId: 'root-cat' },
    ],
  ]);

  async get(id: string) {
    const row = this.rows.get(id);
    if (row === undefined) throw new Error(`No category ${id}.`);
    return row;
  }

  async list(filter: { parentId?: string | null; status?: string }) {
    return [...this.rows.values()].filter(
      (row) =>
        (filter.parentId === undefined || row.parentId === filter.parentId) &&
        (filter.status === undefined || row.status === filter.status),
    );
  }
}
