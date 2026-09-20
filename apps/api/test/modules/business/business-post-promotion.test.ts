/**
 * The post promotion's fan-out (P82 · `PAGE-1`; ADR-090 §6).
 *
 * Unit rather than integration because none of it is about a lock: what it is
 * about is how many people one page addresses, when the walk stops, and what
 * the idempotency key is built from.
 */

import { describe, expect, it, vi } from 'vitest';

import { BusinessPostPromotionService } from '../../../src/modules/business/posts/business-post-promotion.service.js';
import type { PostPromoteJob } from '../../../src/modules/business/posts/business-post.jobs.js';

/** Only what these assertions read, so the mock's calls are typed rather than cast. */
interface TriggerShape {
  readonly recipients: readonly { readonly userId: string }[];
  readonly variables: Readonly<Record<string, string>>;
  readonly idempotencyKey: string;
}

const POST = 'pppppppp-0000-4000-8000-00000000000a';
const BUSINESS = 'bbbbbbbb-0000-4000-8000-00000000000b';

const CONFIG = {
  get: async (key: string) =>
    ({
      'business.post_promotion_page_size': 3,
      'business.post_promotion_max_recipients': 5,
    })[key],
};

const LISTING = {
  getByIdOrSlug: async () => ({
    id: BUSINESS,
    slug: 'joes-bakery',
    name: "Joe's Bakery",
    locationId: null,
  }),
  configContext: async () => ({}),
};

function published(overrides: Record<string, unknown> = {}) {
  return {
    id: POST,
    businessId: BUSINESS,
    status: 'published',
    kind: 'update',
    title: 'Closed on Monday',
    ...overrides,
  };
}

/** A follower list that pages in threes. */
function audience(ids: readonly string[]) {
  return {
    countFollowers: async () => ids.length,
    followerPage: vi.fn(
      async (_type: string, _id: string, cursor: string | null, limit: number) => {
        const start = cursor === null ? 0 : Number(cursor);
        const page = ids.slice(start, start + limit);
        const next = start + limit;
        return { ids: page, nextCursor: page.length < limit ? null : String(next) };
      },
    ),
  };
}

function build(followers: readonly string[], post: Record<string, unknown> = published()) {
  const notifications = {
    trigger: vi.fn(async (_trigger: TriggerShape) => ({ notificationId: 'n' })),
  };
  const store = { find: async () => post, update: vi.fn(async () => undefined) };
  const service = new BusinessPostPromotionService(
    store as never,
    LISTING as never,
    CONFIG as never,
    notifications as never,
    audience(followers) as never,
  );
  return { service, notifications, store };
}

const JOB: PostPromoteJob = { postId: POST, cursor: null, page: 0, sent: 0 };

describe('one trigger per page, not per recipient', () => {
  it('addresses a whole page with one trigger', async () => {
    const { service, notifications } = build(['u1', 'u2', 'u3', 'u4']);
    const result = await service.promotePage(JOB);

    expect(result.addressed).toBe(3);
    expect(notifications.trigger).toHaveBeenCalledTimes(1);
    expect(notifications.trigger.mock.calls[0]?.[0]?.recipients).toEqual([
      { userId: 'u1' },
      { userId: 'u2' },
      { userId: 'u3' },
    ]);
  });

  it('keys on the page index, not the cursor — a cursor shifts between attempts', async () => {
    const { service, notifications } = build(['u1', 'u2', 'u3', 'u4']);
    // `sent` stays under the ceiling, or the page returns before it triggers.
    await service.promotePage({ ...JOB, cursor: '0', page: 2, sent: 1 });

    expect(notifications.trigger.mock.calls[0]?.[0]?.idempotencyKey).toBe(
      `business-post:${POST}:promote:2`,
    );
  });

  it('carries the deep link’s parts, never a URL (q541)', async () => {
    const { service, notifications } = build(['u1']);
    await service.promotePage(JOB);

    const variables = notifications.trigger.mock.calls[0]?.[0]?.variables ?? {};
    expect(variables['businessSlug']).toBe('joes-bakery');
    expect(variables['postId']).toBe(POST);
    expect(Object.values(variables).some((value) => value.startsWith('http'))).toBe(false);
  });
});

describe('where the walk stops', () => {
  it('asks for another page while there is one', async () => {
    const { service } = build(['u1', 'u2', 'u3', 'u4', 'u5']);
    const result = await service.promotePage(JOB);
    expect(result.next).toMatchObject({ postId: POST, page: 1, sent: 3 });
  });

  it('stops at the end of the followers', async () => {
    const { service } = build(['u1', 'u2']);
    expect((await service.promotePage(JOB)).next).toBeNull();
  });

  it('stops at the ceiling, and records what it reached', async () => {
    // Five allowed, three sent already — the next page takes two and stops.
    const { service, store } = build(['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7']);
    const result = await service.promotePage({ ...JOB, cursor: '3', page: 1, sent: 3 });

    expect(result.addressed).toBe(2);
    expect(result.next).toBeNull();
    expect(store.update).toHaveBeenCalledWith(POST, { promotedCount: 5 });
  });

  it('tells nobody once the ceiling is already met', async () => {
    const { service, notifications } = build(['u1', 'u2', 'u3']);
    const result = await service.promotePage({ ...JOB, page: 2, sent: 5 });

    expect(result.addressed).toBe(0);
    expect(notifications.trigger).not.toHaveBeenCalled();
  });

  it('stops when the post came down between pages', async () => {
    // The rest of its followers would be told about a page that no longer
    // shows it.
    const { service, notifications } = build(
      ['u1', 'u2', 'u3', 'u4'],
      published({ status: 'removed' }),
    );
    const result = await service.promotePage(JOB);

    expect(result).toEqual({ addressed: 0, next: null });
    expect(notifications.trigger).not.toHaveBeenCalled();
  });

  it('stops when the post expired between pages', async () => {
    const { service } = build(['u1', 'u2', 'u3', 'u4'], published({ status: 'expired' }));
    expect((await service.promotePage(JOB)).next).toBeNull();
  });
});

describe('failures', () => {
  it('does not swallow a failed follower read — a silent nobody is worse than a retry', async () => {
    const angry = {
      countFollowers: async () => 0,
      followerPage: async () => {
        throw new Error('the database is unreachable');
      },
    };
    const service = new BusinessPostPromotionService(
      { find: async () => published(), update: async () => undefined } as never,
      LISTING as never,
      CONFIG as never,
      { trigger: async () => ({ notificationId: 'n' }) } as never,
      angry as never,
    );

    await expect(service.promotePage(JOB)).rejects.toThrow('the database is unreachable');
  });

  it('survives a failed trigger — the post is live and the engine has its own retries', async () => {
    const service = new BusinessPostPromotionService(
      { find: async () => published(), update: async () => undefined } as never,
      LISTING as never,
      CONFIG as never,
      {
        trigger: async () => {
          throw new Error('the notification queue is full');
        },
      } as never,
      audience(['u1', 'u2', 'u3', 'u4']) as never,
    );

    const result = await service.promotePage(JOB);
    // It still moves on: a page that could not be sent is a promotion that
    // under-reached, not a walk that stops halfway.
    expect(result.next).toMatchObject({ page: 1 });
  });

  it('does nothing in a process with no follower port at all', async () => {
    const service = new BusinessPostPromotionService(
      { find: async () => published(), update: async () => undefined } as never,
      LISTING as never,
      CONFIG as never,
      { trigger: async () => ({ notificationId: 'n' }) } as never,
      null,
    );

    expect(await service.promotePage(JOB)).toEqual({ addressed: 0, next: null });
  });
});
