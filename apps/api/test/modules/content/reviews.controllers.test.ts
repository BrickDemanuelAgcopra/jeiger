/**
 * `ReviewsController` and `AdminReviewsController` below the guards (`REV-1`,
 * feature map §16, §31).
 *
 * `reviews.test.ts` covers the service — the one-per-person rule, the display
 * threshold, the reply visibilities. What only the controllers decide, and what
 * this file covers:
 *
 * 1. **`viewer()` turns an absent principal into `null` rather than a 401.**
 *    The list and summary routes are `@Public()`, so `@CurrentUser()` cannot be
 *    used on them, and the same handler has to serve a logged-out reader and a
 *    signed-in one — the latter being the only one who sees a private reply.
 * 2. **`stripUndefined()` before a `.strict()` zod parse.** A DTO instance
 *    carries *every* optional property, and zod 4's `.strict()` refuses a key
 *    whose value is `undefined` as readily as one with a value — so the
 *    unfiltered query would fail validation for a caller who passed no filters
 *    at all.
 * 3. **`translate()`'s five reasons to five statuses**, including the two that
 *    are not the obvious mapping: `limit` is a **403 carrying
 *    `reason: 'quota'`**, which a client renders as an allowance message, and
 *    `conflict` is a 409 telling two racing tabs to reload and edit.
 * 4. **The moderator's projection is honest about what it did not load.**
 *    `votedHelpful` is false because a moderator is not voting, and `replies`
 *    and `feedback` are empty because the queue does not fetch them — not
 *    because there are none.
 * 5. **The raw aggregate answers `null`, not zero, for an entity with no
 *    reviews.** Zero ratings and a zero-star average are different facts, and
 *    the console exists to show which one is true.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AdminReviewSchema, ReviewSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';

import { AdminReviewsController } from '../../../src/modules/content/reviews/admin-reviews.controller.js';
import { ReviewRejectedError } from '../../../src/modules/content/reviews/review.service.js';
import {
  ReviewsController,
  toReviewResponse,
} from '../../../src/modules/content/reviews/reviews.controller.js';

/** The operator taking every action below. A `Principal`, because the
 *  assertions read `ACTOR.id` — what `as never` would make unreadable. */
const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;
const ENTITY = { entityType: 'business', entityId: 'b1' } as never;

const uuid = (n: number): string => `31200000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const reviewRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'rv1',
  entityType: 'business',
  entityId: 'b1',
  userId: 'u1',
  rating: 4,
  text: 'Good coffee.',
  mediaIds: [],
  status: 'published',
  recommended: true,
  helpfulCount: 2,
  moderationNote: null,
  recommendationKind: null,
  recommendationScore: null,
  recommendationDecidedBy: null,
  recommendationDecidedAt: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  editedAt: null,
  ...over,
});

/**
 * `ReviewOfTheDayService` for the routes that are not about it (P85c).
 *
 * Its own route is covered in `review-recognition.test.ts`, where the service
 * is real and the store is a fake; here it only has to exist.
 */
const dayReviewStub = () => ({ today: async () => null }) as never;

const view = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  review: reviewRow(),
  replies: [],
  feedback: [],
  votedHelpful: false,
  ...over,
});

interface AdminHarness {
  readonly controller: AdminReviewsController;
  readonly audits: Record<string, unknown>[];
}

/**
 * The admin controller with only the collaborators a test needs, and an audit
 * recorder that asserts it was handed the transaction's own manager.
 *
 * The manager check is the point: a row committed outside the transaction would
 * survive a rollback, which is how `admin_audit` ends up describing a change
 * that never happened.
 */
const adminHarness = (parts: {
  store?: Record<string, unknown>;
  reviews?: Record<string, unknown>;
  aggregates?: Record<string, unknown>;
}): AdminHarness => {
  const audits: Record<string, unknown>[] = [];
  const dataSource = {
    transaction: async <T>(fn: (manager: unknown) => Promise<T>): Promise<T> =>
      fn({ marker: 'manager' }),
  };

  return {
    controller: new AdminReviewsController(
      dataSource as never,
      (parts.store ?? {}) as never,
      (parts.reviews ?? {}) as never,
      (parts.aggregates ?? {}) as never,
      {
        record: async (entry: Record<string, unknown>, manager: unknown) => {
          expect(manager).toEqual({ marker: 'manager' });
          audits.push(entry);
        },
      } as never,
    ),
    audits,
  };
};

describe('the public read and its viewer', () => {
  it('passes null for a logged-out reader', async () => {
    const viewers: unknown[] = [];
    const controller = new ReviewsController(
      {
        list: async (_type: unknown, _id: unknown, who: unknown) => {
          viewers.push(who);
          return { items: [], total: 0 };
        },
      } as never,
      dayReviewStub(),
    );

    await controller.list(ENTITY, {} as never, {} as never);

    expect(viewers).toEqual([null]);
  });

  it('passes the principal when the public route was called with a valid token', async () => {
    // `JwtAuthGuard` still attaches one on a `@Public()` route, and it is the
    // only thing that makes a private reply visible to the reviewer.
    const viewers: unknown[] = [];
    const controller = new ReviewsController(
      {
        list: async (_type: unknown, _id: unknown, who: unknown) => {
          viewers.push(who);
          return { items: [], total: 0 };
        },
      } as never,
      dayReviewStub(),
    );

    await controller.list(ENTITY, {} as never, { user: ACTOR } as never);

    expect(viewers).toEqual([ACTOR]);
  });

  it('accepts a DTO carrying every optional key as undefined', async () => {
    // This is the `stripUndefined` case, and it is the *default* request: a
    // `.strict()` schema refuses `{ sort: undefined }`, so without the prune
    // every unfiltered list would be a 400.
    const parsed: unknown[] = [];
    const controller = new ReviewsController(
      {
        list: async (_type: unknown, _id: unknown, _who: unknown, query: unknown) => {
          parsed.push(query);
          return { items: [view()], total: 1 };
        },
      } as never,
      dayReviewStub(),
    );

    const page = await controller.list(
      ENTITY,
      {
        sort: undefined,
        minRating: undefined,
        maxRating: undefined,
        limit: undefined,
        offset: undefined,
      } as never,
      {} as never,
    );

    expect(page.total).toBe(1);
    expect(Object.keys(parsed[0] as object)).not.toContain('sort');
  });

  it('passes the filters it was given through the schema', async () => {
    const parsed: unknown[] = [];
    const controller = new ReviewsController(
      {
        list: async (_type: unknown, _id: unknown, _who: unknown, query: unknown) => {
          parsed.push(query);
          return { items: [], total: 0 };
        },
      } as never,
      dayReviewStub(),
    );

    await controller.list(
      ENTITY,
      { sort: 'highest', minRating: 3, maxRating: 5, limit: 10, offset: 20 } as never,
      {} as never,
    );

    expect(parsed[0]).toMatchObject({ sort: 'highest', minRating: 3, maxRating: 5 });
  });

  it('refuses a rating window that cannot match anything', async () => {
    // The pairing `class-validator` cannot state: each bound is valid alone.
    let listed = false;
    const controller = new ReviewsController(
      {
        list: async () => {
          listed = true;
          return { items: [], total: 0 };
        },
      } as never,
      dayReviewStub(),
    );

    await expect(
      controller.list(ENTITY, { minRating: 5, maxRating: 2 } as never, {} as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(listed).toBe(false);
  });

  it('answers a review with a reply in the shape every client parses', () => {
    // TASK-312: the contract asked for a reply field the API never sent, so one
    // owner reply emptied the phone's whole list.
    const answered = toReviewResponse(
      view({
        review: reviewRow({ id: uuid(1), entityId: uuid(2), userId: uuid(3) }),
        replies: [
          {
            id: uuid(4),
            reviewId: uuid(1),
            authorId: uuid(5),
            visibility: 'public',
            body: 'Thanks!',
            createdAt: new Date('2026-01-03T00:00:00.000Z'),
            editedAt: null,
          },
        ],
      }) as never,
    );
    expect(ReviewSchema.safeParse(answered).error).toBeUndefined();
  });

  it('projects a review with its replies, tags and vote state', async () => {
    const controller = new ReviewsController(
      {
        list: async () => ({
          items: [
            view({
              review: reviewRow({ editedAt: new Date('2026-02-02T00:00:00.000Z') }),
              votedHelpful: true,
              feedback: [{ kind: 'tag', key: 'quiet', extra: 'dropped' }],
              replies: [
                {
                  id: 'rp1',
                  reviewId: 'rv1',
                  authorId: 'u2',
                  visibility: 'public',
                  body: 'Thanks!',
                  createdAt: new Date('2026-01-03T00:00:00.000Z'),
                  editedAt: null,
                },
              ],
            }),
          ],
          total: 1,
        }),
      } as never,
      dayReviewStub(),
    );

    const page = await controller.list(ENTITY, {} as never, {} as never);

    expect(page.items[0]).toMatchObject({
      votedHelpful: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      editedAt: '2026-02-02T00:00:00.000Z',
    });
    // Only `kind` and `key` survive: the projection is a whitelist, not a spread.
    expect(page.items[0]?.feedback).toEqual([{ kind: 'tag', key: 'quiet' }]);
    expect(page.items[0]?.replies[0]).toEqual({
      id: 'rp1',
      reviewId: 'rv1',
      authorId: 'u2',
      visibility: 'public',
      body: 'Thanks!',
      createdAt: '2026-01-03T00:00:00.000Z',
      editedAt: null,
    });
  });

  it('projects the summary’s aggregate and tallies, dropping anything else', async () => {
    const controller = new ReviewsController(
      {
        summaryFor: async (_type: unknown, _id: unknown, who: unknown) => {
          expect(who).toBeNull();
          return {
            aggregate: { rating: null, reviewCount: 2 },
            feedback: [{ kind: 'tag', key: 'quiet', count: 2, internal: 'dropped' }],
          };
        },
      } as never,
      dayReviewStub(),
    );

    const summary = await controller.summary(ENTITY, {} as never);

    expect(summary.aggregate).toEqual({ rating: null, reviewCount: 2 });
    expect(summary.feedback).toEqual([{ kind: 'tag', key: 'quiet', count: 2 }]);
  });
});

describe('my own review', () => {
  it('answers null rather than a 404 when there is none', async () => {
    const controller = new ReviewsController({ mine: async () => null } as never, dayReviewStub());

    expect(await controller.mine(ACTOR, ENTITY)).toBeNull();
  });

  it('projects it when there is one', async () => {
    const controller = new ReviewsController(
      { mine: async () => view() } as never,
      dayReviewStub(),
    );

    expect((await controller.mine(ACTOR, ENTITY))?.id).toBe('rv1');
  });

  it('writes with only the fields the body carried', async () => {
    const calls: unknown[][] = [];
    const controller = new ReviewsController(
      {
        write: async (...args: unknown[]) => {
          calls.push(args);
          return view();
        },
      } as never,
      dayReviewStub(),
    );

    // P85b: the fourth argument is the request, read only for `geo.country`.
    await controller.write(ACTOR, ENTITY, { rating: 5 } as never, {} as never);
    await controller.write(
      ACTOR,
      ENTITY,
      {
        rating: 3,
        text: 'fine',
        mediaIds: ['m1'],
        feedback: [{ kind: 'tag', key: 'quiet' }],
      } as never,
      { geo: { country: 'DE' } } as never,
    );

    expect(calls[0]).toEqual(['business', 'b1', ACTOR, { rating: 5 }, undefined]);
    expect(calls[1]?.[3]).toEqual({
      rating: 3,
      text: 'fine',
      mediaIds: ['m1'],
      feedback: [{ kind: 'tag', key: 'quiet' }],
    });
    /*
     * P85b · `TS-3`. The writer's country reaches the policy scan, and comes
     * from `request.geo` rather than the body — a scan with no country resolves
     * `trust_detectors` **off**, so a deployment with a `countries` targeting
     * would otherwise stop scanning reviews everywhere while still scanning
     * profiles.
     */
    expect(calls[1]?.[4]).toBe('DE');
  });

  it('returns nothing from a delete', async () => {
    const calls: unknown[][] = [];
    const controller = new ReviewsController(
      {
        remove: async (...args: unknown[]) => {
          calls.push(args);
        },
      } as never,
      dayReviewStub(),
    );

    expect(await controller.remove(ACTOR, { reviewId: 'rv1' } as never)).toBeUndefined();
    expect(calls[0]).toEqual(['rv1', ACTOR]);
  });
});

describe('voting, replying and reporting', () => {
  it('answers only the count from a vote, in both directions', async () => {
    const calls: unknown[][] = [];
    const controller = new ReviewsController(
      {
        vote: async (...args: unknown[]) => {
          calls.push(args);
          return args[2] === true ? 3 : 2;
        },
      } as never,
      dayReviewStub(),
    );

    expect(
      await controller.vote(ACTOR, { reviewId: 'rv1' } as never, { helpful: true } as never),
    ).toEqual({ helpfulCount: 3 });
    expect(
      await controller.vote(ACTOR, { reviewId: 'rv1' } as never, { helpful: false } as never),
    ).toEqual({ helpfulCount: 2 });
    expect(calls.map((call) => call[2])).toEqual([true, false]);
  });

  it('passes the visibility and body of a reply, and projects the row', async () => {
    const calls: unknown[][] = [];
    const controller = new ReviewsController(
      {
        reply: async (...args: unknown[]) => {
          calls.push(args);
          return {
            id: 'rp1',
            reviewId: 'rv1',
            authorId: ACTOR.id,
            visibility: 'private',
            body: 'Sorry about that.',
            createdAt: new Date('2026-03-03T00:00:00.000Z'),
            editedAt: new Date('2026-03-04T00:00:00.000Z'),
          };
        },
      } as never,
      dayReviewStub(),
    );

    const reply = await controller.reply(
      ACTOR,
      { reviewId: 'rv1' } as never,
      {
        visibility: 'private',
        body: 'Sorry about that.',
      } as never,
    );

    expect(calls[0]).toEqual(['rv1', ACTOR, { visibility: 'private', body: 'Sorry about that.' }]);
    expect(reply).toMatchObject({
      createdAt: '2026-03-03T00:00:00.000Z',
      editedAt: '2026-03-04T00:00:00.000Z',
    });
  });

  it('sends only the new body when editing a reply, never a visibility', async () => {
    // The audience cannot change: a private note the owner could later publish
    // would be a promise broken after the fact.
    const calls: unknown[][] = [];
    const controller = new ReviewsController(
      {
        editReply: async (...args: unknown[]) => {
          calls.push(args);
          return {
            id: 'rp1',
            reviewId: 'rv1',
            authorId: ACTOR.id,
            visibility: 'public',
            body: 'Fixed.',
            createdAt: new Date('2026-03-03T00:00:00.000Z'),
            editedAt: null,
          };
        },
      } as never,
      dayReviewStub(),
    );

    await controller.editReply(
      ACTOR,
      { replyId: 'rp1' } as never,
      {
        body: 'Fixed.',
        visibility: 'private',
      } as never,
    );

    expect(calls[0]).toEqual(['rp1', ACTOR, 'Fixed.']);
  });

  it('deletes a reply and returns nothing', async () => {
    const calls: unknown[][] = [];
    const controller = new ReviewsController(
      {
        deleteReply: async (...args: unknown[]) => {
          calls.push(args);
        },
      } as never,
      dayReviewStub(),
    );

    expect(await controller.deleteReply(ACTOR, { replyId: 'rp1' } as never)).toBeUndefined();
    expect(calls[0]).toEqual(['rp1', ACTOR]);
  });

  it('omits an absent replyId and detail from a report', async () => {
    const calls: unknown[][] = [];
    const controller = new ReviewsController(
      {
        report: async (...args: unknown[]) => {
          calls.push(args);
        },
      } as never,
      dayReviewStub(),
    );

    await controller.report(ACTOR, { reviewId: 'rv1' } as never, { reason: 'spam' } as never);
    await controller.report(
      ACTOR,
      { reviewId: 'rv1' } as never,
      {
        reason: 'spam',
        replyId: 'rp1',
        detail: 'a link farm',
      } as never,
    );

    expect(calls[0]?.[2]).toEqual({ reason: 'spam' });
    expect(calls[1]?.[2]).toEqual({ reason: 'spam', replyId: 'rp1', detail: 'a link farm' });
  });
});

describe('translate()', () => {
  const run = async (error: Error): Promise<unknown> =>
    new ReviewsController(
      {
        mine: async () => {
          throw error;
        },
      } as never,
      dayReviewStub(),
    ).mine(ACTOR, ENTITY);

  it('maps not_found to 404 and forbidden to 403', async () => {
    await expect(run(new ReviewRejectedError('not_found', 'gone'))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(run(new ReviewRejectedError('forbidden', 'not yours'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('maps a race on the one-per-person index to 409', async () => {
    await expect(
      run(new ReviewRejectedError('conflict', 'already written')),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('maps a spent allowance to a 403 carrying reason `quota`', async () => {
    await expect(
      run(new ReviewRejectedError('limit', 'Three replies a day.')),
    ).rejects.toMatchObject({
      status: 403,
      response: { reason: 'quota', message: 'Three replies a day.' },
    });
  });

  it('maps anything else to 400 and rethrows a non-domain error', async () => {
    await expect(run(new ReviewRejectedError('invalid', 'bad'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const boom = new TypeError('nope');
    await expect(run(boom)).rejects.toBe(boom);
  });
});

/**
 * The keys a strict parse refused, and nothing else.
 *
 * Zod 4 reports an unknown key as one `unrecognized_keys` issue with an
 * **empty `path`** and the offending names in `keys` — so reading `path`
 * here (the first draft) reported `['']` and said nothing about which field
 * broke it.
 */
const refusedKeys = (result: {
  error?: { issues: readonly { code: string; keys?: readonly PropertyKey[] }[] };
}): string[] =>
  (result.error?.issues ?? [])
    .filter((issue) => issue.code === 'unrecognized_keys')
    .flatMap((issue) => (issue.keys ?? []).map(String));

/**
 * The keys a strict parse found **missing**.
 *
 * The opposite failure from {@link refusedKeys} and a different issue shape:
 * an absent field is an ordinary path-carrying issue, not an
 * `unrecognized_keys` one. Both are asserted below, because "the admin
 * response has one field more" and "the consumer response has one field
 * fewer" are the two halves of the same claim.
 */
const missingKeys = (result: {
  error?: { issues: readonly { code: string; path: readonly PropertyKey[] }[] };
}): string[] =>
  (result.error?.issues ?? [])
    .filter((issue) => issue.code !== 'unrecognized_keys')
    .map((issue) => issue.path.map(String).join('.'));

describe('what the queue actually answers, parsed with the shipped schema', () => {
  /*
   * P85e, found by building the first caller of this route.
   *
   * P85c widened `GET /admin/reviews` from `ReviewResponse` to
   * `AdminReviewResponse` — the review plus its `recommendation` — and wrote no
   * wire schema for the result. `apps/admin` parses this queue with
   * `ReviewSchema`, which is `.strict()`, so **from the moment P85c shipped,
   * every request to Content ▸ Reviews failed to parse** and the console
   * rendered "could not be read" where the queue should be. Nothing caught it:
   * the API's own tests assert fields, and a strict schema nobody parses with
   * is a schema nobody finds out has drifted (P51, fifth sighting).
   *
   * These use real uuids rather than the file's `b1`/`r1` fixture, because the
   * assertion is about **one** key and a fixture that also fails three id
   * formats would pass this test for the wrong reason — which is what the first
   * draft of it did.
   */
  const IDS = {
    id: '11111111-1111-4111-8111-111111111111',
    entityId: '22222222-2222-4222-8222-222222222222',
    userId: '33333333-3333-4333-8333-333333333333',
  };

  it('sends a row that AdminReviewSchema accepts', async () => {
    const { controller } = adminHarness({
      store: { listByStatus: async () => [reviewRow(IDS)] },
    });

    const page = await controller.list({} as never);

    const parsed = AdminReviewSchema.safeParse(page.items[0]);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it('sends a row the consumer ReviewSchema refuses, and refuses it over exactly one key', async () => {
    const { controller } = adminHarness({
      store: { listByStatus: async () => [reviewRow(IDS)] },
    });

    const page = await controller.list({} as never);

    // The finding kind and the confidence that turned a review down are
    // admin-only: a score beside somebody's name is an accusation, and
    // `.strict()` is what keeps it off the consumer response. Asserting *which*
    // key is refused is what stops this passing because of an unrelated break.
    const refused = ReviewSchema.safeParse(page.items[0]);
    expect(refused.success).toBe(false);
    expect(refusedKeys(refused)).toEqual(['recommendation']);
    expect(page.items[0]).toHaveProperty('recommendation');
  });

  it('sends the consumer shape from the public read, which AdminReviewSchema then refuses', async () => {
    const controller = new ReviewsController(
      { list: async () => ({ items: [view({ review: reviewRow(IDS) })], total: 1 }) } as never,
      dayReviewStub(),
    );

    const page = await controller.list(ENTITY, {} as never, {} as never);

    const accepted = ReviewSchema.safeParse(page.items[0]);
    expect(accepted.success, JSON.stringify(accepted.error?.issues)).toBe(true);
    // The mirror: a reader who parsed the public route with the admin schema
    // would be asking for a field the consumer response must never carry.
    const refused = AdminReviewSchema.safeParse(page.items[0]);
    expect(refused.success).toBe(false);
    expect(missingKeys(refused)).toEqual(['recommendation']);
  });
});

describe('the moderation queue', () => {
  it('defaults to the pending queue, fifty at a time', async () => {
    const calls: unknown[][] = [];
    const { controller } = adminHarness({
      store: {
        listByStatus: async (...args: unknown[]) => {
          calls.push(args);
          return [];
        },
      },
    });

    await controller.list({} as never);

    // `pending` is the one somebody is waiting on, which is why it is the default
    // rather than "everything". The fourth argument is P55's `entityType`, and
    // `undefined` is every kind — the Content ▸ Reviews screen's question.
    expect(calls[0]).toEqual(['pending', 50, 0, undefined]);
  });

  it('passes the status, limit and offset it was given', async () => {
    const calls: unknown[][] = [];
    const { controller } = adminHarness({
      store: {
        listByStatus: async (...args: unknown[]) => {
          calls.push(args);
          return [reviewRow({ status: 'removed' })];
        },
      },
    });

    const page = await controller.list({ status: 'removed', limit: 5, offset: 10 } as never);

    expect(calls[0]).toEqual(['removed', 5, 10, undefined]);
    expect(page.total).toBe(1);
  });

  it('narrows to one kind of subject, which is §40’s Groups ▸ Group Reviews', async () => {
    const calls: unknown[][] = [];
    const { controller } = adminHarness({
      store: {
        listByStatus: async (...args: unknown[]) => {
          calls.push(args);
          return [];
        },
      },
    });

    // P55: the same queue and the same `permission.review.moderate`, filtered —
    // not a second console, which would be a second place for a decision to be
    // recorded.
    await controller.list({ entityType: 'group' } as never);
    expect(calls[0]).toEqual(['pending', 50, 0, 'group']);
  });

  it('says plainly that it loaded no replies, votes or tags', async () => {
    const { controller } = adminHarness({
      store: {
        listByStatus: async () => [reviewRow({ editedAt: new Date('2026-04-04T00:00:00.000Z') })],
      },
    });

    const page = await controller.list({} as never);

    expect(page.items[0]).toMatchObject({
      votedHelpful: false,
      feedback: [],
      replies: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      editedAt: '2026-04-04T00:00:00.000Z',
    });
  });

  it('answers null for every raw field of an entity with no reviews', async () => {
    const { controller } = adminHarness({
      aggregates: {
        detailFor: async () => ({ raw: null, visible: { rating: null, reviewCount: 0 } }),
      },
    });

    expect(await controller.aggregate(ENTITY)).toEqual({
      ratingSum: null,
      reviewCount: null,
      histogram: null,
      recommendedCount: null,
      visible: { rating: null, reviewCount: 0 },
    });
  });

  it('answers the stored aggregate beside what the threshold shows', async () => {
    const { controller } = adminHarness({
      aggregates: {
        detailFor: async () => ({
          raw: {
            ratingSum: 8,
            reviewCount: 2,
            histogram: { 4: 2 },
            recommendedCount: 2,
          },
          // Below `review.min_reviews_for_display`, so the public rating is null
          // while the count is the honest number. Seeing both is the point of
          // the route.
          visible: { rating: null, reviewCount: 2 },
        }),
      },
    });

    expect(await controller.aggregate(ENTITY)).toEqual({
      ratingSum: 8,
      reviewCount: 2,
      histogram: { 4: 2 },
      recommendedCount: 2,
      visible: { rating: null, reviewCount: 2 },
    });
  });

  it('records the before and after status inside the transaction', async () => {
    const calls: unknown[][] = [];
    const { controller, audits } = adminHarness({
      store: { findById: async () => reviewRow({ status: 'pending', moderationNote: null }) },
      reviews: {
        moderate: async (...args: unknown[]) => {
          calls.push(args);
          return reviewRow({ status: 'removed', moderationNote: 'off topic' });
        },
      },
    });

    const decided = await controller.moderate(
      ACTOR,
      { reviewId: 'rv1' } as never,
      {
        status: 'removed',
        note: 'off topic',
      } as never,
    );

    expect(calls[0]?.slice(0, 3)).toEqual([
      'rv1',
      ACTOR.id,
      { status: 'removed', note: 'off topic' },
    ]);
    expect(audits[0]).toMatchObject({
      actorId: ACTOR.id,
      action: 'review.moderate',
      entityType: 'review',
      entityId: 'rv1',
      before: { status: 'pending', moderationNote: null },
      after: { status: 'removed', moderationNote: 'off topic' },
    });
    expect(decided.status).toBe('removed');
  });

  it('sends a null note when the decision carried none', async () => {
    const calls: unknown[][] = [];
    const { controller } = adminHarness({
      store: { findById: async () => reviewRow() },
      reviews: {
        moderate: async (...args: unknown[]) => {
          calls.push(args);
          return reviewRow({ status: 'published' });
        },
      },
    });

    await controller.moderate(
      ACTOR,
      { reviewId: 'rv1' } as never,
      {
        status: 'published',
      } as never,
    );

    expect(calls[0]?.[2]).toEqual({ status: 'published', note: null });
  });

  it('404s a review that is not there, and records nothing', async () => {
    const { controller, audits } = adminHarness({
      store: { findById: async () => null },
      reviews: {
        moderate: async () => {
          throw new Error('must not be reached');
        },
      },
    });

    await expect(
      controller.moderate(ACTOR, { reviewId: 'rv1' } as never, { status: 'published' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(audits).toEqual([]);
  });
});
