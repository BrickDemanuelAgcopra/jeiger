/**
 * The "Verified bookings only" filter (TASK-241g, `REV-4`) rides every link on
 * the review list — the sort chips and the next page — so choosing a sort or
 * paging never drops it, and turning it off leaves the rest as it was.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/reviews/review-card', () => ({ ReviewCard: () => null }));

const { reviewListHref } = await import('@/components/reviews/review-list');

describe('reviewListHref', () => {
  const base = '/biz/blue-bottle/reviews';

  it('is the bare path for the default view', () => {
    expect(reviewListHref(base, 'default', 0, false)).toBe(base);
  });

  it('keeps the filter with a sort and an offset', () => {
    expect(reviewListHref(base, 'recency', 20, true)).toBe(
      `${base}?sort=recency&offset=20&verified=1`,
    );
    expect(reviewListHref(base, 'default', 0, true)).toBe(`${base}?verified=1`);
  });

  it('drops only the filter when it is turned off', () => {
    expect(reviewListHref(base, 'recency', 0, false)).toBe(`${base}?sort=recency`);
  });
});
