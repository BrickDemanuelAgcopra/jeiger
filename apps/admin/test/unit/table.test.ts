/**
 * The one sentence every paged list in this console prints.
 *
 * Small, and worth a test for one reason: the two failure modes are both
 * plausible and both misleading. Showing the page size where the total belongs
 * makes an operator think they have seen everything; saying "0 of 0" where "no
 * rows" belongs makes an empty table look like a filter that matched nothing.
 */

import { describe, expect, it } from 'vitest';

import { pageSummary } from '../../src/components/table';

describe('pageSummary', () => {
  it('says there is nothing rather than counting zero', () => {
    expect(pageSummary(0, 0, 'listings')).toBe('No listings.');
  });

  it('states the total alone when the page holds all of it', () => {
    expect(pageSummary(12, 12, 'listings')).toBe('12 listings.');
  });

  it('states both when there is more than one page', () => {
    expect(pageSummary(25, 143, 'listings')).toBe('25 of 143 listings.');
  });

  it('states the total alone when a page over-reports its own length', () => {
    /*
     * Some routes answer a `total` that is the page's own length rather than a
     * count over the table — `/admin/reviews` says so. Rendering "50 of 50"
     * there would be honest arithmetic and a misleading sentence, so the
     * `shown >= total` branch collapses it.
     */
    expect(pageSummary(50, 50, 'reviews on this page')).toBe('50 reviews on this page.');
  });
});
