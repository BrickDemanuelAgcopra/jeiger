/**
 * The columns of feature map §29's matrix (`PLAN-2`).
 *
 * The grid derives its rows from `FEATURE_KEY_META` rather than from a list
 * this app keeps, and these are the two properties that makes worth having: an
 * audience is offered exactly the keys it may be granted, and the *quota* view
 * is a filter of the same set rather than a second list.
 *
 * The failure this guards against is silent in both directions. A key offered
 * to the wrong audience is a grant the resolver ignores — a plan that appears
 * to sell something and does not. A key missing from an audience is a
 * capability nobody can sell at all.
 */

import { describe, expect, it } from 'vitest';
import {
  BooleanEntitlementSchema,
  FEATURE_KEY_META,
  LimitEntitlementSchema,
  QuotaEntitlementSchema,
  type FeatureKey,
  type FeatureKind,
} from '@jeiger/contracts';

import {
  ENTITLEMENT_TEMPLATES,
  keysForAudience,
  quotaKeys,
} from '../../src/lib/entitlement-matrix';

describe('keysForAudience', () => {
  it('offers exactly the keys the catalogue says that audience may hold', () => {
    for (const audience of ['consumer', 'business', 'organizer'] as const) {
      const offered = new Set(keysForAudience(audience).map((entry) => entry.key));
      const expected = new Set(
        Object.entries(FEATURE_KEY_META)
          .filter(([, meta]) => meta.audience.includes(audience))
          .map(([key]) => key as FeatureKey),
      );

      expect(offered).toEqual(expected);
    }
  });

  it('gives every audience something to sell', () => {
    // An empty column set would render an empty grid, which reads as a broken
    // screen rather than as a plan with nothing in it.
    for (const audience of ['consumer', 'business', 'organizer'] as const) {
      expect(keysForAudience(audience).length).toBeGreaterThan(0);
    }
  });

  it('offers groups.max on a consumer plan, as a limit (q1233)', () => {
    // The owner's Free save writes {"limit":1} here (docs/launch-meetup/RUNBOOK.md);
    // with the key on organizers alone the row was not on the screen at all.
    expect(keysForAudience('consumer').find((entry) => entry.key === 'groups.max')).toMatchObject({
      kind: 'limit',
    });
  });

  it('carries each key’s kind, which is what decides the value’s shape', () => {
    for (const entry of keysForAudience('consumer')) {
      expect(entry.kind).toBe(FEATURE_KEY_META[entry.key].kind);
      expect(['boolean', 'limit', 'quota']).toContain(entry.kind);
    }
  });

  it('offers a key to more than one audience when the catalogue says so', () => {
    // `support.priority` is sold to all three. If this ever became audience-
    // exclusive the grid would silently lose a column, so it is asserted.
    const shared = keysForAudience('business').filter((entry) => entry.audience.length > 1);
    expect(shared.length).toBeGreaterThan(0);
  });
});

describe('quotaKeys', () => {
  it('is the quota-kind subset of the same audience’s keys', () => {
    for (const audience of ['consumer', 'business', 'organizer'] as const) {
      const quotas = quotaKeys(audience);
      const all = keysForAudience(audience);

      expect(quotas.every((entry) => entry.kind === 'quota')).toBe(true);
      expect(quotas).toEqual(all.filter((entry) => entry.kind === 'quota'));
    }
  });

  it('excludes limits, which are checked rather than consumed', () => {
    /*
     * The distinction is the whole of §40's Quotas node: a `limit` is a
     * standing ceiling (`groups.max`) and a `quota` is a periodic allowance
     * that the scheduler resets. Showing a limit on the quota screen would
     * imply an allowance that refills and never does.
     */
    const keys = quotaKeys('organizer').map((entry) => entry.key);
    expect(keys).not.toContain('groups.max');
    expect(keys).not.toContain('attendees.max');
  });

  it('includes a capability that is genuinely periodic', () => {
    expect(quotaKeys('consumer').map((entry) => entry.key)).toContain('dating.superswipe');
  });
});

describe('ENTITLEMENT_TEMPLATES (TASK-124b)', () => {
  // The placeholder is copied into a cell: if it does not parse with its
  // kind's schema, the save is refused. The quota's said "month" and was.
  const SCHEMA_OF = {
    boolean: BooleanEntitlementSchema,
    limit: LimitEntitlementSchema,
    quota: QuotaEntitlementSchema,
  } as const satisfies Record<FeatureKind, unknown>;

  it.each(Object.entries(ENTITLEMENT_TEMPLATES))('the %s placeholder parses', (kind, text) => {
    const parsed = SCHEMA_OF[kind as FeatureKind].safeParse(JSON.parse(text));
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it('has a placeholder for every kind a key can have', () => {
    const kinds = new Set(Object.values(FEATURE_KEY_META).map((meta) => meta.kind));
    for (const kind of kinds) expect(ENTITLEMENT_TEMPLATES[kind]).toBeDefined();
  });
});
