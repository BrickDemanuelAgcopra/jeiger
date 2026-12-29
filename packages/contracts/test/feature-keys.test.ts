import { describe, expect, it } from 'vitest';
import {
  FEATURE_KEYS,
  FEATURE_KEY_META,
  FeatureKeySchema,
  featureKeysFor,
  isFeatureKey,
} from '../src/feature-keys.js';

describe('FEATURE_KEYS', () => {
  // TASK-003 acceptance criterion.
  it('contains no duplicates', () => {
    const seen = new Map<string, number>();
    for (const key of FEATURE_KEYS) seen.set(key, (seen.get(key) ?? 0) + 1);
    const duplicates = [...seen.entries()].filter(([, count]) => count > 1).map(([key]) => key);

    expect(duplicates).toEqual([]);
    expect(new Set(FEATURE_KEYS).size).toBe(FEATURE_KEYS.length);
  });

  it('covers the 53 capabilities named in PDD §6 and feature map §29, plus P43’s six event kinds, P65’s ethnicity filter, TASK-092g’s early access and P97a’s Guest Manager', () => {
    // P43 · `EVT-1` added `event.create.{standard,network,fundraising,template,
    // community,elite_only}`; see `EVENT_TYPE_RULES` and ADR-051. P65 ·
    // `DATE-2` added `filters.ethnicity` (feature map §15 "ethnicity (US/CA)").
    // TASK-092g · `PLAN-2` added `early_access` (feature map §39 "Premium value
    // drivers … early access", the entitlement half of its early-access flags).
    // P97a · `RST-2` added `guest_manager` (PRD PLAN-1's "Guest Manager" plan;
    // feature map §22 "Entitlement (Guest Manager plan)"; PRD §12 q867).
    // P101b · `ADS-3` added `enterprise.routing` and `enterprise.feeds` (§27 row 1).
    // P101c · `ADS-3` added `enterprise.ads` (§26 row 4).
    // TASK-177 · `EVT-18` added `canva.design`; TASK-171 · `EVT-14` added `event.cohosts` (PDD §8.13).
    // TASK-210 · `PAY-2` added `wallet.purchase`.
    // TASK-172 · `EVT-15` added `event.invitation_style.custom` (PDD §8.13).
    // TASK-174 · `NOT-3`, `NOT-4` added `event.guest_import` and `event.blast`.
    // TASK-176 · `EVT-17` added `greeting_card.create`.
    // TASK-244b · `TRN-1` added the five tournament keys (PDD §8.14, ADR-182).
    // TASK-326 · `PAGE-2` added `page.no_competitor_ads` (the Enhanced profile).
    expect(FEATURE_KEYS).toHaveLength(82);
    expect(FEATURE_KEY_META['tournaments.per_month']).toEqual({
      kind: 'quota',
      audience: ['organizer'],
    });
    expect(FEATURE_KEY_META['event.cohosts']).toEqual({
      kind: 'boolean',
      audience: ['consumer', 'organizer'],
    });
    expect(FEATURE_KEY_META.guest_manager).toEqual({ kind: 'boolean', audience: ['business'] });
    expect(FEATURE_KEY_META.early_access).toEqual({
      kind: 'boolean',
      audience: ['consumer', 'business', 'organizer'],
    });
    expect(FEATURE_KEYS).toContain('filters.ethnicity');
    expect(FEATURE_KEY_META['filters.ethnicity']).toEqual({
      kind: 'boolean',
      audience: ['consumer'],
    });
  });

  it('names the eight keys PDD §6 spells out verbatim', () => {
    for (const key of [
      'event.create.meetup',
      'event.create.date',
      'rps.challenge',
      'gift.send',
      'dating.likes.unlimited',
      'filters.advanced',
      'venue.book',
      'masonry.featured.buy',
    ]) {
      expect(FEATURE_KEYS).toContain(key);
    }
  });

  it('uses lower-case dotted segments throughout', () => {
    for (const key of FEATURE_KEYS) {
      expect(key, `${key} is not a valid namespaced key`).toMatch(
        /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/u,
      );
    }
  });
});

describe('FeatureKeySchema', () => {
  it('accepts every catalogued key', () => {
    for (const key of FEATURE_KEYS) {
      expect(FeatureKeySchema.parse(key)).toBe(key);
    }
  });

  it('rejects a key that is not in the catalogue', () => {
    // Deny-by-default: an unknown key must never resolve to "allowed".
    expect(FeatureKeySchema.safeParse('event.create.wedding').success).toBe(false);
    expect(isFeatureKey('event.create.wedding')).toBe(false);
  });
});

describe('FEATURE_KEY_META', () => {
  it('describes exactly the keys in the enum — no more, no fewer', () => {
    expect(Object.keys(FEATURE_KEY_META).toSorted()).toEqual(FEATURE_KEYS.toSorted());
  });

  it('gives every key at least one audience', () => {
    for (const key of FEATURE_KEYS) {
      expect(FEATURE_KEY_META[key].audience.length, key).toBeGreaterThan(0);
    }
  });

  it('classifies the count-bearing keys as limits or quotas, not booleans', () => {
    // Feature map §29 states these as numbers; treating them as booleans would
    // make the plan builder unable to express "5 groups".
    expect(FEATURE_KEY_META['groups.max'].kind).toBe('limit');
    expect(FEATURE_KEY_META['attendees.max'].kind).toBe('limit');
    expect(FEATURE_KEY_META['events.per_month'].kind).toBe('quota');
    expect(FEATURE_KEY_META['dating.superswipe'].kind).toBe('quota');
    expect(FEATURE_KEY_META['dating.incognito'].kind).toBe('boolean');
  });
});

describe('featureKeysFor', () => {
  it('partitions by audience without losing a key', () => {
    const consumer = featureKeysFor('consumer');
    const business = featureKeysFor('business');
    const organizer = featureKeysFor('organizer');
    const union = new Set([...consumer, ...business, ...organizer]);

    expect(union.size).toBe(FEATURE_KEYS.length);
    expect(consumer).toContain('dating.superswipe');
    expect(consumer).not.toContain('menu_vision');
    expect(business).toContain('menu_vision');
    // TASK-326 · the Enhanced profile is a business's to buy, and nobody else's.
    expect(business).toContain('page.no_competitor_ads');
    expect(consumer).not.toContain('page.no_competitor_ads');
    expect(organizer).toContain('groups.max');
  });

  it('sells groups.max to consumers as well as organizers (q1233)', () => {
    // Every account registers as a consumer; without this the Free plan's
    // matrix has no column for it and nobody on prod can create a group.
    expect(featureKeysFor('consumer')).toContain('groups.max');
    expect(featureKeysFor('organizer')).toContain('groups.max');
  });
});
