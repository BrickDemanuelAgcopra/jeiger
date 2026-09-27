/**
 * `reviewOfTheDay()` — the three answers the wire can give (P85f · `REV-2`).
 *
 * The one worth a test is the middle one, and it is the defect this file was
 * written for: **Nest serialises a handler that returns `null` as an empty
 * body**, so "the route answers `null`" is true of `ReviewsController.dayReview`
 * and not of the HTTP response. `apiFetch`'s `readJson` turns an empty body
 * into `undefined`, and a reader that only checked for `null` fell through to
 * `safeParse(undefined)`, threw, and error-boundaried the **landing page** on
 * every deployment whose nightly pass had not run — which is every fresh one.
 *
 * Nothing caught it: the API's own suite asserts the handler's return value,
 * and a `.strict()` schema nobody had parsed with had nothing to say. It was
 * found by asking the running API (`status=200 len=0`).
 *
 * The third case is the opposite posture: a *shape* this app does not
 * recognise throws, because a band silently disappearing is how a drifted
 * schema goes unnoticed for five prompts (P51, q630).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();

// P94j: every per-request read forwards the edge headers (PRD §12 q454).
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { reviewOfTheDay } = await import('@/lib/server/content');
const { ApiError } = await import('@/lib/server/api-client');

const PICK = {
  day: '2026-09-22',
  score: null,
  pickedAt: '2026-09-22T04:40:00.000Z',
  review: {
    id: '11111111-2222-4333-8444-555555555555',
    entityType: 'business',
    entityId: '22222222-2222-4333-8444-555555555555',
    userId: '33333333-2222-4333-8444-555555555555',
    rating: 5,
    text: 'The risotto was the best thing on the table.',
    mediaIds: [],
    status: 'published',
    recommended: true,
    helpfulCount: 3,
    feedback: [],
    replies: [],
    createdAt: '2026-09-20T18:00:00.000Z',
    updatedAt: '2026-09-20T18:00:00.000Z',
    editedAt: null,
  },
};

beforeEach(() => {
  apiFetch.mockReset();
});

describe('reviewOfTheDay', () => {
  it('parses the day’s pick', async () => {
    apiFetch.mockResolvedValue(PICK);
    const pick = await reviewOfTheDay();
    expect(pick?.day).toBe('2026-09-22');
    // `null` is the shipped state: every weight is zero, so the seeded draw
    // decided and no surface may print a rank.
    expect(pick?.score).toBeNull();
  });

  it('reads an empty 200 as "no pick", not as a broken shape', async () => {
    // What `readJson` produces for `status=200 len=0`, which is what the route
    // actually sends when nothing has been picked.
    apiFetch.mockResolvedValue(undefined);
    await expect(reviewOfTheDay()).resolves.toBeNull();
  });

  it('reads an explicit null the same way', async () => {
    apiFetch.mockResolvedValue(null);
    await expect(reviewOfTheDay()).resolves.toBeNull();
  });

  it('is a missing band rather than an error when the API is unreachable', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(503, {
        code: 'service_unavailable',
        message: 'The API could not be reached.',
        fieldErrors: [],
      }),
    );
    await expect(reviewOfTheDay()).resolves.toBeNull();
  });

  it('throws on a shape it does not recognise, rather than hiding the drift', async () => {
    apiFetch.mockResolvedValue({ ...PICK, unexpected: true });
    await expect(reviewOfTheDay()).rejects.toThrow(/does not recognise/u);
  });
});
