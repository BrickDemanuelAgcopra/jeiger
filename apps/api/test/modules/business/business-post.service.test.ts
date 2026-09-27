/**
 * `BusinessPostService` — the lifecycle rules around a post (P82 · `PAGE-1`).
 *
 * The SQL of the conditional claims runs in `business-page.integration.test.ts`;
 * here an in-memory store restates the two claims' conditions (scheduled +
 * approved + the same instant; published + the same expiry) so the service's
 * decisions can be walked branch by branch: what status a create lands in, when
 * an edit reschedules or re-reviews, what `settle` does when publish and expiry
 * coincide, and that a failure to enqueue or announce never fails the write.
 */

import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { BusinessPostStatus } from '@jeiger/contracts';

import type { BusinessPostRow } from '../../../src/modules/business/posts/business-post.entity.js';
import {
  BusinessPostService,
  PostRejectedError,
  type PostWrite,
} from '../../../src/modules/business/posts/business-post.service.js';
import {
  POST_EXPIRE_JOB,
  POST_PROMOTE_JOB,
  POST_PUBLISH_JOB,
} from '../../../src/modules/business/posts/business-post.jobs.js';
import { BUSINESS, OTHER_BUSINESS, OWNER } from './support/fakes.js';
import { recordingManager } from './support/recording-manager.js';

const fakeDataSource = () => recordingManager().dataSource;

const POST = 'aaaaaaaa-1111-4111-8111-111111111111';
const HOUR = 3_600_000;

function postRow(overrides: Partial<BusinessPostRow> = {}): BusinessPostRow {
  return {
    id: POST,
    businessId: BUSINESS,
    kind: 'update',
    status: 'draft',
    reviewStatus: 'approved',
    reviewNote: null,
    reviewedBy: null,
    reviewedAt: null,
    title: 'Hello',
    body: 'Body',
    mediaIds: [],
    cta: null,
    productId: null,
    publishAt: null,
    expiresAt: null,
    publishedAt: null,
    promoteFollowers: false,
    promotedCount: null,
    removalReason: null,
    removedBy: null,
    removedAt: null,
    createdBy: OWNER,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  } as BusinessPostRow;
}

class FakePostStore {
  readonly rows = new Map<string, BusinessPostRow>();
  live = 0;
  failClaim = false;
  due: { publish: BusinessPostRow[]; expire: BusinessPostRow[] } = { publish: [], expire: [] };

  seed(row: BusinessPostRow): BusinessPostRow {
    this.rows.set(row.id, { ...row });
    return row;
  }

  async insert(row: Partial<BusinessPostRow>): Promise<BusinessPostRow> {
    const saved = postRow({ ...row, id: POST });
    this.rows.set(saved.id, saved);
    return { ...saved };
  }

  async find(id: string): Promise<BusinessPostRow | null> {
    const row = this.rows.get(id);
    return row === undefined ? null : { ...row };
  }

  async lock(id: string): Promise<BusinessPostRow | null> {
    const row = this.rows.get(id);
    return row === undefined ? null : { ...row };
  }

  async update(id: string, patch: Partial<BusinessPostRow>): Promise<void> {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch });
  }

  async countLive(): Promise<number> {
    return this.live;
  }

  async claimForPublish(id: string, publishAt: Date | null, now: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (row === undefined || this.failClaim) return false;
    if (row.status !== 'scheduled' || row.reviewStatus !== 'approved') return false;
    if ((row.publishAt?.getTime() ?? null) !== (publishAt?.getTime() ?? null)) return false;
    this.rows.set(id, { ...row, status: 'published', publishedAt: now });
    return true;
  }

  async claimForExpiry(id: string, expiresAt: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (row === undefined || row.status !== 'published') return false;
    if (row.expiresAt?.getTime() !== expiresAt.getTime()) return false;
    this.rows.set(id, { ...row, status: 'expired' });
    return true;
  }

  async listForBusiness(
    businessId: string,
    statuses: readonly BusinessPostStatus[],
  ): Promise<{ items: BusinessPostRow[]; total: number }> {
    const items = [...this.rows.values()].filter(
      (row) => row.businessId === businessId && statuses.includes(row.status),
    );
    return { items, total: items.length };
  }

  async listForReview(reviewStatus: string): Promise<{ items: BusinessPostRow[]; total: number }> {
    const items = [...this.rows.values()].filter((row) => row.reviewStatus === reviewStatus);
    return { items, total: items.length };
  }

  async duePublish(): Promise<BusinessPostRow[]> {
    return this.due.publish;
  }

  async dueExpiry(): Promise<BusinessPostRow[]> {
    return this.due.expire;
  }
}

class FakeQueues {
  readonly added: { name: string; data: unknown; options: { idempotencyKey: string } }[] = [];
  readonly removed: string[] = [];
  fail = false;

  async add(
    _queue: string,
    name: string,
    data: unknown,
    options: { idempotencyKey: string },
  ): Promise<void> {
    if (this.fail) throw new Error('redis down');
    this.added.push({ name, data, options });
  }

  queueFor() {
    return {
      remove: async (id: string) => {
        this.removed.push(id);
      },
    };
  }
}

interface Setup {
  readonly service: BusinessPostService;
  readonly store: FakePostStore;
  readonly queues: FakeQueues;
  readonly events: { name: string; actor: unknown }[];
}

function setup(
  options: {
    reviewMode?: 'auto' | 'manual';
    maxLive?: number;
    queues?: boolean;
    eventsFail?: boolean;
    missingListing?: boolean;
  } = {},
): Setup {
  const store = new FakePostStore();
  const queues = new FakeQueues();
  const events: { name: string; actor: unknown }[] = [];
  const config = {
    get: async (key: string) =>
      ({
        'business.post_review_mode': options.reviewMode ?? 'auto',
        'business.posts_max_live': options.maxLive ?? 10,
        'business.post_max_schedule_days': 30,
        'business.post_max_live_days': 60,
      })[key],
  };
  const businesses = {
    getByIdOrSlug: async () => {
      if (options.missingListing === true) throw new NotFoundException();
      return { locationId: 'loc' };
    },
    configContext: async (locationId: string | null) => ({ region: locationId ?? undefined }),
  };
  const bus = {
    publish: async (event: { name: string; actor: unknown }) => {
      if (options.eventsFail === true) throw new Error('bus down');
      events.push(event);
    },
  };
  const flags = { isOn: async () => true };
  const service = new BusinessPostService(
    store as never,
    businesses as never,
    config as never,
    fakeDataSource(),
    bus as never,
    flags as never,
    options.queues === false ? null : (queues as never),
  );
  return { service, store, queues, events };
}

function write(overrides: Partial<PostWrite> = {}): PostWrite {
  return {
    kind: 'update',
    title: 'Hello',
    body: 'Body',
    mediaIds: [],
    cta: null,
    productId: null,
    publishAt: null,
    expiresAt: null,
    promoteFollowers: false,
    ...overrides,
  };
}

describe('the flag', () => {
  it('answers the flag, and off when it cannot be read', async () => {
    const { service } = setup();
    expect(await service.flagOn({})).toBe(true);

    const broken = new BusinessPostService(
      {} as never,
      {} as never,
      {} as never,
      fakeDataSource(),
      {} as never,
      {
        isOn: async () => {
          throw new Error('flags down');
        },
      } as never,
    );
    expect(await broken.flagOn({})).toBe(false);
  });

  it('refuses in the can() denial shape when off', () => {
    const { service } = setup();
    expect(() => service.assertFlagOn(true)).not.toThrow();
    try {
      service.assertFlagOn(false);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ reason: 'flag' });
    }
  });
});

describe('create', () => {
  it('saves a draft when no instant is given, and announces nothing', async () => {
    const { service, events, queues } = setup();
    const row = await service.create(BUSINESS, write(), OWNER);
    expect(row.status).toBe('draft');
    expect(row.publishedAt).toBeNull();
    expect(events).toEqual([]);
    expect(queues.added).toEqual([]);
  });

  it('publishes now for an instant already past, announces, and promotes when asked', async () => {
    const { service, events, queues } = setup();
    const row = await service.create(
      BUSINESS,
      write({
        publishAt: new Date(Date.now() - HOUR),
        expiresAt: new Date(Date.now() + HOUR),
        promoteFollowers: true,
      }),
      OWNER,
    );
    expect(row.status).toBe('published');
    expect(row.publishedAt).toBeInstanceOf(Date);
    expect(events.map((event) => event.name)).toEqual(['business.post_published']);
    expect(events[0]?.actor).toEqual({ type: 'user', id: OWNER });
    expect(queues.added.map((job) => job.name).toSorted()).toEqual(
      [POST_EXPIRE_JOB, POST_PROMOTE_JOB].toSorted(),
    );
  });

  it('schedules a future instant and enqueues its publish job keyed by the instant', async () => {
    const { service, queues } = setup();
    const at = new Date(Date.now() + 2 * HOUR);
    const row = await service.create(BUSINESS, write({ publishAt: at }), OWNER);
    expect(row.status).toBe('scheduled');
    expect(queues.added[0]?.options.idempotencyKey).toBe(
      `business-post:${POST}:publish:${at.toISOString()}`,
    );
  });

  it('holds a live request as scheduled while the review is manual', async () => {
    const { service, events } = setup({ reviewMode: 'manual' });
    const row = await service.create(
      BUSINESS,
      write({ publishAt: new Date(Date.now() - HOUR) }),
      OWNER,
    );
    expect(row.status).toBe('scheduled');
    expect(row.reviewStatus).toBe('pending');
    expect(events).toEqual([]);
  });

  it('refuses beyond the live cap', async () => {
    const { service, store } = setup({ maxLive: 2 });
    store.live = 2;
    await expect(service.create(BUSINESS, write(), OWNER)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses a schedule its bounds forbid, with the field errors', async () => {
    const { service } = setup();
    const error = await service
      .create(BUSINESS, write({ publishAt: new Date(Date.now() + 90 * 24 * HOUR) }), OWNER)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PostRejectedError);
    expect((error as PostRejectedError).fieldErrors[0]?.code).toBe('publish_at_too_far');
  });

  it('resolves config with no context for a listing it cannot read', async () => {
    const { service } = setup({ missingListing: true });
    expect((await service.create(BUSINESS, write(), OWNER)).status).toBe('draft');
  });

  it('survives an event bus and a queue that both fail', async () => {
    const { service, queues } = setup({ eventsFail: true });
    queues.fail = true;
    const row = await service.create(
      BUSINESS,
      write({
        publishAt: new Date(Date.now() - HOUR),
        expiresAt: new Date(Date.now() + HOUR),
        promoteFollowers: true,
      }),
      OWNER,
    );
    expect(row.status).toBe('published');
  });

  it('schedules nothing where no queue exists', async () => {
    const { service } = setup({ queues: false });
    const row = await service.create(
      BUSINESS,
      write({ publishAt: new Date(Date.now() + HOUR), promoteFollowers: true }),
      OWNER,
    );
    expect(row.status).toBe('scheduled');
  });
});

describe('update', () => {
  it('404s an unknown post, and refuses a removed one', async () => {
    const { service, store } = setup();
    await expect(service.update(POST, write(), OWNER)).rejects.toBeInstanceOf(NotFoundException);

    store.seed(postRow({ status: 'removed' }));
    await expect(service.update(POST, write(), OWNER)).rejects.toBeInstanceOf(ConflictException);
  });

  it('reschedules a draft given a future instant and clears publishedAt', async () => {
    const { service, store, queues } = setup();
    store.seed(postRow({ status: 'expired', publishedAt: new Date(0) }));
    const at = new Date(Date.now() + HOUR);
    const row = await service.update(POST, write({ publishAt: at }), OWNER);
    expect(row.status).toBe('scheduled');
    expect(row.publishedAt).toBeNull();
    expect(queues.added.some((job) => job.name === POST_PUBLISH_JOB)).toBe(true);
  });

  it('re-reviews an unpublished edit under manual review, but not a live one', async () => {
    const { service, store } = setup({ reviewMode: 'manual' });
    store.seed(postRow({ status: 'draft', reviewStatus: 'approved' }));
    expect((await service.update(POST, write(), OWNER)).reviewStatus).toBe('pending');

    store.seed(postRow({ status: 'published', reviewStatus: 'approved', publishedAt: new Date() }));
    expect((await service.update(POST, write({ title: 'Typo' }), OWNER)).reviewStatus).toBe(
      'approved',
    );
  });

  it('cancels the jobs for the old instants', async () => {
    const { service, store, queues } = setup();
    const oldPublish = new Date(Date.now() + HOUR);
    const oldExpiry = new Date(Date.now() + 5 * HOUR);
    store.seed(postRow({ status: 'scheduled', publishAt: oldPublish, expiresAt: oldExpiry }));
    await service.update(POST, write({ publishAt: new Date(Date.now() + 2 * HOUR) }), OWNER);
    expect(queues.removed).toHaveLength(2);
  });

  it('publishes now when a scheduled post is moved into the past', async () => {
    const { service, store, events } = setup();
    store.seed(postRow({ status: 'scheduled', publishAt: new Date(Date.now() + HOUR) }));
    const row = await service.update(
      POST,
      write({ publishAt: new Date(Date.now() - HOUR) }),
      OWNER,
    );
    expect(row.status).toBe('published');
    expect(events).toHaveLength(1);
  });
});

describe('publishNow', () => {
  it('refuses a post in review, and one the lifecycle forbids', async () => {
    const { service, store } = setup();
    store.seed(postRow({ status: 'draft', reviewStatus: 'pending' }));
    await expect(service.publishNow(POST)).rejects.toMatchObject({
      response: { code: 'post_in_review' },
    });

    store.seed(postRow({ status: 'published' }));
    await expect(service.publishNow(POST)).rejects.toMatchObject({
      response: { code: 'post_status' },
    });
  });

  it('publishes a draft through the conditional claim, and announces as system when the author is gone', async () => {
    const { service, store, events } = setup();
    store.seed(postRow({ status: 'draft', createdBy: null }));
    const row = await service.publishNow(POST);
    expect(row.status).toBe('published');
    expect(events[0]?.actor).toEqual({ type: 'system' });
  });

  it('answers 409 when the claim is lost to a concurrent publish', async () => {
    const { service, store } = setup();
    store.seed(postRow({ status: 'draft' }));
    store.failClaim = true;
    await expect(service.publishNow(POST)).rejects.toMatchObject({
      response: { code: 'post_status' },
    });
  });

  it('answers 409 when the row changed or vanished under the lock', async () => {
    const vanished = setup();
    vanished.store.seed(postRow({ status: 'draft' }));
    vanished.store.lock = async () => null;
    await expect(vanished.service.publishNow(POST)).rejects.toBeInstanceOf(ConflictException);

    const changed = setup();
    changed.store.seed(postRow({ status: 'draft' }));
    changed.store.lock = async () => postRow({ status: 'removed' });
    await expect(changed.service.publishNow(POST)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('remove', () => {
  it('tombstones a post and cancels its jobs', async () => {
    const { service, store, queues } = setup();
    store.seed(postRow({ status: 'scheduled', publishAt: new Date(Date.now() + HOUR) }));
    expect(await service.remove(POST, 'spam', OWNER)).toBe(true);
    const row = await store.find(POST);
    expect(row).toMatchObject({ status: 'removed', body: null, removalReason: 'spam' });
    expect(queues.removed).toHaveLength(1);
  });

  it('is idempotent, and false for an unknown post', async () => {
    const { service, store } = setup();
    expect(await service.remove(POST, null, null)).toBe(false);
    store.seed(postRow({ status: 'removed' }));
    expect(await service.remove(POST, null, null)).toBe(false);
  });

  it('removes no jobs when the row is gone by the time it looks, or no queue exists', async () => {
    const { service, store, queues } = setup();
    store.seed(postRow({ status: 'draft' }));
    const find = store.find.bind(store);
    let reads = 0;
    store.find = async (id: string) => {
      reads += 1;
      return reads === 1 ? null : find(id);
    };
    expect(await service.remove(POST, null, null)).toBe(true);
    expect(queues.removed).toEqual([]);

    const bare = setup({ queues: false });
    bare.store.seed(postRow({ status: 'draft', publishAt: new Date() }));
    expect(await bare.service.remove(POST, null, null)).toBe(true);
  });
});

describe('settle', () => {
  const now = new Date('2026-06-01T12:00:00Z');

  it('does nothing for an unknown post', async () => {
    const { service } = setup();
    expect(await service.settle(POST, { publishAt: null }, now)).toBe('nothing');
  });

  it('publishes a due post and schedules its expiry', async () => {
    const { service, store, events, queues } = setup();
    const at = new Date('2026-06-01T11:00:00Z');
    store.seed(
      postRow({ status: 'scheduled', publishAt: at, expiresAt: new Date(Date.now() + HOUR) }),
    );
    expect(await service.settle(POST, { publishAt: at }, now)).toBe('published');
    expect(events).toHaveLength(1);
    expect(queues.added.map((job) => job.name)).toEqual([POST_EXPIRE_JOB]);
  });

  it('publishes and expires at once when both instants coincide, announcing nothing', async () => {
    const { service, store, events } = setup();
    const at = new Date('2026-06-01T11:00:00Z');
    store.seed(postRow({ status: 'scheduled', publishAt: at, expiresAt: at }));
    expect(await service.settle(POST, { publishAt: at, expiresAt: at }, now)).toBe(
      'published_and_expired',
    );
    expect(events).toEqual([]);
  });

  it('is stale when the row moved its instant', async () => {
    const { service, store } = setup();
    store.seed(postRow({ status: 'scheduled', publishAt: new Date('2026-06-02T00:00:00Z') }));
    expect(await service.settle(POST, { publishAt: new Date('2026-06-01T00:00:00Z') }, now)).toBe(
      'nothing',
    );
  });

  it('leaves a due post that is still in review scheduled', async () => {
    const { service, store } = setup();
    store.seed(postRow({ status: 'scheduled', reviewStatus: 'pending', publishAt: null }));
    expect(await service.settle(POST, { publishAt: null }, now)).toBe('nothing');
    store.seed(postRow({ status: 'scheduled', reviewStatus: 'pending', publishAt: now }));
    expect(await service.settle(POST, { publishAt: now }, now)).toBe('nothing');
    store.seed(postRow({ status: 'published', reviewStatus: 'pending' }));
    expect(await service.settle(POST, { publishAt: null }, now)).toBe('nothing');
  });

  it('expires a live post whose instant arrived, using the row’s own when the job has none', async () => {
    const { service, store } = setup();
    store.seed(postRow({ status: 'published', expiresAt: new Date('2026-06-01T11:00:00Z') }));
    expect(await service.settle(POST, { expiresAt: null }, now)).toBe('expired');

    store.seed(postRow({ status: 'published', expiresAt: new Date('2026-06-02T00:00:00Z') }));
    expect(await service.settle(POST, { expiresAt: new Date('2026-06-02T00:00:00Z') }, now)).toBe(
      'nothing',
    );
    store.seed(postRow({ status: 'published', expiresAt: null }));
    expect(await service.settle(POST, { expiresAt: null }, now)).toBe('nothing');
  });
});

describe('sweep', () => {
  it('counts what it published and what it expired', async () => {
    const { service, store } = setup();
    const now = new Date('2026-06-01T12:00:00Z');
    const at = new Date('2026-06-01T11:00:00Z');
    const toPublish = store.seed(postRow({ status: 'scheduled', publishAt: at }));
    const toExpire = postRow({ id: 'expire-me', status: 'published', expiresAt: at });
    store.seed(toExpire);
    const already = postRow({ id: 'gone', status: 'expired', expiresAt: at });
    store.seed(already);
    store.due = { publish: [toPublish], expire: [toExpire, already] };

    expect(await service.sweep(now, 10)).toEqual({ published: 1, expired: 1 });
  });
});

describe('reads', () => {
  it('404s a post under another listing', async () => {
    const { service, store } = setup();
    store.seed(postRow());
    expect((await service.assertBelongsTo(POST, BUSINESS)).id).toBe(POST);
    await expect(service.assertBelongsTo(POST, OTHER_BUSINESS)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.require('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists the owner’s chosen statuses, the public page and the review queue', async () => {
    const { service, store } = setup();
    store.seed(postRow({ status: 'draft', reviewStatus: 'pending' }));
    const page = { limit: 10, offset: 0 };
    expect((await service.listForOwner(BUSINESS, ['draft'], page)).total).toBe(1);
    expect((await service.listPublic(BUSINESS, page)).total).toBe(0);
    expect((await service.listForReview('pending', page)).total).toBe(1);
  });
});

describe('review', () => {
  it('404s, refuses a removed post, and records the decision', async () => {
    const { service, store, queues } = setup();
    await expect(service.review(POST, 'approved', null, OWNER)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    store.seed(postRow({ status: 'removed' }));
    await expect(service.review(POST, 'approved', null, OWNER)).rejects.toBeInstanceOf(
      ConflictException,
    );

    store.seed(
      postRow({
        status: 'scheduled',
        reviewStatus: 'pending',
        publishAt: new Date(Date.now() + HOUR),
      }),
    );
    const approved = await service.review(POST, 'approved', 'ok', OWNER);
    expect(approved).toMatchObject({ reviewStatus: 'approved', reviewNote: 'ok' });
    expect(queues.added).toHaveLength(1);

    const rejected = await service.review(POST, 'rejected', 'no', OWNER);
    expect(rejected.reviewStatus).toBe('rejected');
    expect(queues.added).toHaveLength(1);
  });

  it('404s when the row vanished after the write', async () => {
    const { service, store } = setup();
    store.seed(postRow());
    store.find = async () => null;
    await expect(service.review(POST, 'approved', null, OWNER)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
