/**
 * `SRCH-4`'s weights, scales and the one rule (P83c · TASK-083c; ADR-093).
 *
 * Small, because almost all of `SRCH-4` is an OpenSearch query and this package
 * deliberately holds none of it: a copy of the arithmetic here could not be
 * applied to anything and could only ever disagree with the cluster, which is
 * why `scoreMasonryCandidate`'s precedent does *not* extend to this file.
 *
 * What is left is three things that would each be wrong in silence:
 *
 *  - **six terms, `.strict()`.** A seventh weight an administrator believed in
 *    would be a lever that did nothing — `engagement` has no signal in any
 *    document the indexer writes (PRD §12 q572) — and a *partial* save would be
 *    a term silently at zero, which is a ranking change nobody wrote down.
 *  - **no default weights, working default scales.** The asymmetry is the whole
 *    shipped posture: `ranking.weights` absent means no ranking at all, and a
 *    default that leaked in would be an invented ordering on every deployment.
 *  - **`rankingUsesSignals`**, which is what turns "nobody has weighted
 *    anything" into "build no wrapper" rather than "build a wrapper that
 *    multiplies every score by one".
 */

import { describe, expect, it } from 'vitest';

import {
  CONFIG_KEYS,
  CONFIG_KEYS_WITHOUT_DEFAULT,
  DEFAULT_SEARCH_RANKING_SCALES,
  SEARCH_RANKING_TERMS,
  SearchRankingScalesSchema,
  SearchRankingWeightsSchema,
  rankingUsesSignals,
  type SearchRankingWeights,
} from '../src/index.js';

const OFF: SearchRankingWeights = SearchRankingWeightsSchema.parse(
  Object.fromEntries(SEARCH_RANKING_TERMS.map((term) => [term, 0])),
);

describe('SearchRankingWeightsSchema', () => {
  it('names the six terms feature map §5 names, and not the seventh', () => {
    expect([...SEARCH_RANKING_TERMS]).toEqual([
      'location',
      'interest',
      'date',
      'popularity',
      'quality',
      'sponsorship',
    ]);
    // `engagement` is refused rather than accepted and ignored: an
    // administrator who writes it is told the field does not exist, which is
    // the only honest answer while no document carries the signal.
    expect(SearchRankingWeightsSchema.safeParse({ ...OFF, engagement: 5 }).success).toBe(false);
  });

  it('refuses a partial save, because a missing term is a silent zero', () => {
    const { sponsorship: _dropped, ...partial } = OFF;
    expect(SearchRankingWeightsSchema.safeParse(partial).success).toBe(false);
  });

  it('takes whole numbers up to 100, so ratios can be written without normalising', () => {
    expect(SearchRankingWeightsSchema.safeParse({ ...OFF, quality: 100 }).success).toBe(true);
    expect(SearchRankingWeightsSchema.safeParse({ ...OFF, quality: 101 }).success).toBe(false);
    expect(SearchRankingWeightsSchema.safeParse({ ...OFF, quality: -1 }).success).toBe(false);
  });
});

describe('rankingUsesSignals', () => {
  it('is false for nothing set and for everything at zero', () => {
    expect(rankingUsesSignals(null)).toBe(false);
    expect(rankingUsesSignals(OFF)).toBe(false);
  });

  it('is true for any one term, however small', () => {
    for (const term of SEARCH_RANKING_TERMS) {
      expect(rankingUsesSignals({ ...OFF, [term]: 0.1 })).toBe(true);
    }
  });
});

describe('the catalogue entries', () => {
  it('leaves `ranking.weights` without a default, and gives `ranking.scales` one', () => {
    // The asymmetry is the argument, not an oversight: a weight is an invented
    // ordering and a scale cannot change a result while its weight is zero.
    expect(CONFIG_KEYS_WITHOUT_DEFAULT).toContain('ranking.weights');
    expect(CONFIG_KEYS_WITHOUT_DEFAULT).not.toContain('ranking.scales');

    const scales = CONFIG_KEYS.find((entry) => entry.key === 'ranking.scales');
    expect(SearchRankingScalesSchema.parse(scales?.default)).toEqual(DEFAULT_SEARCH_RANKING_SCALES);
  });

  it('scopes both at the region, for `feed.masonry_weights`’ reason', () => {
    // A market with fifty listings wants proximity and recency to count for far
    // less than one with fifty thousand.
    for (const key of ['ranking.weights', 'ranking.scales']) {
      expect(CONFIG_KEYS.find((entry) => entry.key === key)?.scope).toBe('region');
    }
  });

  it('shares "nearby" with the masonry feed rather than answering it twice', () => {
    const proximity = CONFIG_KEYS.find((entry) => entry.key === 'feed.proximity_radius_km');
    expect(DEFAULT_SEARCH_RANKING_SCALES.locationScaleKm).toBe(proximity?.default);
  });
});
