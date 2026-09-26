/**
 * TASK-092i · the value-driver and finance-analytics consoles — the decisions a
 * test can hold still (ADR-126, ADR-127).
 *
 * 1. **the window is the console's**: Analytics ▸ Revenue's `?days=` preset,
 *    ending yesterday, as the finance routes' `[from, to)`;
 * 2. **unmeasured is a dash**: a `null` rate never reads 0%;
 * 3. **a support move is drawn exactly where the service accepts it** — swept
 *    against `SUPPORT_REQUEST_TRANSITIONS` for every status;
 * 4. **boost terms are both or neither**, and the action's result is what
 *    `AdminCreateConsumableSkuSchema` accepts (a Spotlight) or refuses (anything
 *    else);
 * 5. **every label and note names a catalogued key**, in both directions where
 *    the catalogue is closed;
 * 6. **a query value is checked**, never trusted.
 */

import { describe, expect, it } from 'vitest';
import {
  AD_PLACEMENTS,
  AdminCreateConsumableSkuSchema,
  FEATURE_KEYS,
  SUPPORT_REQUEST_STATUSES,
  SUPPORT_REQUEST_TRANSITIONS,
  analyticsRangeOf,
} from '@jeiger/contracts';

import { ENTITLEMENT_KEY_NOTES } from '@/lib/entitlement-matrix';
import {
  AD_PLACEMENT_LABELS,
  LABELLED_PLACEMENTS,
  SUPPORT_MOVE_LABELS,
  SUPPORT_OUTCOMES,
  adMarketLabel,
  adPlacementLabel,
  cohortOffsets,
  cohortRangeOf,
  conversionRateText,
  earlyAccessFlagKeys,
  financeWindowForPreset,
  readBoostTerms,
  supportConsoleHref,
  supportMoves,
  supportStatusFilterOf,
  trendDirection,
} from '@/lib/value-driver-consoles';

const NOW = new Date('2026-09-26T14:30:00.000Z');

describe('the finance window', () => {
  it('is the analytics range as [from, to): N UTC days ending yesterday', () => {
    const window = financeWindowForPreset(30, NOW);
    const range = analyticsRangeOf(30, NOW);
    expect(window.from).toBe(range.from);
    expect(window.to).toBe('2026-09-25');
    expect(window.fromIso).toBe('2026-08-27T00:00:00.000Z');
    // Exclusive upper bound: the day after `to`, so yesterday is whole.
    expect(window.toIso).toBe('2026-09-26T00:00:00.000Z');
    expect(window.adjusted).toBe(false);
  });

  it('follows the preset', () => {
    expect(financeWindowForPreset(7, NOW).from).toBe('2026-09-19');
    expect(financeWindowForPreset(90, NOW).from).toBe('2026-06-28');
  });

  it('reads the last six UTC months of cohorts, across a year boundary', () => {
    expect(cohortRangeOf(NOW)).toEqual({ from: '2026-04', to: '2026-09', asOf: '2026-09' });
    expect(cohortRangeOf(new Date('2027-02-01T00:00:00Z'))).toEqual({
      from: '2026-09',
      to: '2027-02',
      asOf: '2027-02',
    });
  });

  it('gives every cohort row the longest cohort’s columns', () => {
    expect(cohortOffsets([])).toEqual([]);
    expect(cohortOffsets([{ months: [1, 2] }, { months: [1, 2, 3, 4] }])).toEqual([0, 1, 2, 3]);
  });
});

describe('figures', () => {
  it('writes an unmeasured rate as a dash and a measured zero as 0.00%', () => {
    expect(conversionRateText(null)).toBe('—');
    expect(conversionRateText(0)).toBe('0.00%');
    // One upgrade in two hundred impressions — a whole percent would say 1%.
    expect(conversionRateText(0.005)).toBe('0.50%');
  });

  it('names every catalogued placement, and the uncatalogued sentinel', () => {
    expect(Object.keys(AD_PLACEMENT_LABELS).toSorted()).toEqual(
      [...LABELLED_PLACEMENTS].toSorted(),
    );
    expect(LABELLED_PLACEMENTS).toEqual([...AD_PLACEMENTS, 'unknown']);
    expect(adPlacementLabel('home_masonry')).toBe('Home feed');
    expect(adPlacementLabel('something_new')).toBe('something_new');
  });

  it('says which way a trend goes, and nothing without one', () => {
    expect(trendDirection(null)).toBeNull();
    expect(trendDirection(-25)).toBe('falling');
    expect(trendDirection(12)).toBe('rising');
    expect(trendDirection(0.2)).toBe('flat');
  });

  it('names a market, and spend confined to none', () => {
    expect(adMarketLabel('GB')).toBe('GB');
    expect(adMarketLabel(null)).toBe('No region');
  });
});

describe('the support queue', () => {
  it.each(SUPPORT_REQUEST_STATUSES)('draws exactly the service’s moves from %s', (status) => {
    expect(supportMoves(status)).toEqual(SUPPORT_REQUEST_TRANSITIONS[status]);
    for (const to of supportMoves(status)) {
      expect(SUPPORT_MOVE_LABELS[to].length).toBeGreaterThan(0);
      expect(SUPPORT_OUTCOMES[to].length).toBeGreaterThan(0);
    }
  });

  it('offers a closed request nothing — it is re-filed, never re-opened', () => {
    expect(supportMoves('closed')).toEqual([]);
  });

  it('reads the filter from a closed list and ignores anything else', () => {
    expect(supportStatusFilterOf('in_progress')).toBe('in_progress');
    expect(supportStatusFilterOf('overdue')).toBeUndefined();
    expect(supportStatusFilterOf(['open'])).toBeUndefined();
    expect(supportStatusFilterOf(undefined)).toBeUndefined();
  });

  it('redirects to the console with the outcome, keeping the filter', () => {
    expect(supportConsoleHref('closed')).toBe('/system/support-console?moved=closed');
    expect(supportConsoleHref('in_progress', 'open')).toBe(
      '/system/support-console?moved=in_progress&status=open',
    );
  });
});

describe('boost terms', () => {
  const base = { code: 'spotlight-3', quantity: 3, expiryDays: null };

  it('are the region’s when both fields are empty', () => {
    expect(readBoostTerms(undefined, undefined)).toEqual({ ok: true, boost: null });
  });

  it('refuse half a set of terms, naming the missing field', () => {
    expect(readBoostTerms('60', undefined)).toMatchObject({ ok: false, field: 'boostMultiplier' });
    expect(readBoostTerms(undefined, '2')).toMatchObject({ ok: false, field: 'boostMinutes' });
  });

  it('are what the API accepts on a Spotlight and refuses on anything else', () => {
    const read = readBoostTerms('120', '2.5');
    expect(read).toEqual({ ok: true, boost: { minutes: 120, multiplier: 2.5 } });
    if (!read.ok) return;
    expect(
      AdminCreateConsumableSkuSchema.safeParse({ ...base, kind: 'spotlight', boost: read.boost })
        .success,
    ).toBe(true);
    expect(
      AdminCreateConsumableSkuSchema.safeParse({ ...base, kind: 'superswipe', boost: read.boost })
        .success,
    ).toBe(false);
  });

  it('leave the bounds to the API’s schema — a multiplier of 1 is refused there', () => {
    const read = readBoostTerms('60', '1');
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(
      AdminCreateConsumableSkuSchema.safeParse({ ...base, kind: 'spotlight', boost: read.boost })
        .success,
    ).toBe(false);
  });
});

describe('early access', () => {
  it('lists the flags targeted at early access and no others', () => {
    expect(
      earlyAccessFlagKeys([
        { key: 'a', targeting: { earlyAccess: true } },
        { key: 'b', targeting: {} },
        { key: 'c', targeting: { earlyAccess: true, countries: ['GB'] } },
      ]),
    ).toEqual(['a', 'c']);
  });

  it('explains only catalogued feature keys', () => {
    const catalogue = new Set<string>(FEATURE_KEYS);
    for (const key of Object.keys(ENTITLEMENT_KEY_NOTES)) expect(catalogue.has(key)).toBe(true);
    expect(ENTITLEMENT_KEY_NOTES.early_access).toContain('earlyAccess');
  });
});
