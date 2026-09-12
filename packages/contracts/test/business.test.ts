/**
 * The business vocabulary and the two engines that are rules rather than shapes
 * (`BIZ-1`, `BIZ-2`, `BIZ-4`, `BIZ-7`, `VER-2`).
 *
 * The **duplicate-detection test** is P19's second acceptance criterion. It is
 * here rather than in `apps/api` for the reason the hours engine is: the
 * decision is pure, and the service around it does nothing but fetch
 * candidates and read the thresholds out of `config`.
 *
 * What each block is actually pinning:
 *
 * - **Folding** — that "The Bakery Ltd." and "Bakery" are one shop, and that
 *   the folding does not quietly mangle a script it was not designed for.
 * - **Scoring** — that name and proximity are a *conjunction*. A common name in
 *   another city is not a duplicate; an unrelated shop next door is not a
 *   duplicate; the two together are. An implementation that added the signals
 *   instead of attenuating one by the other would pass a "same name, same
 *   place" test and fail both of those.
 * - **Coordinate validation** — that `(0, 0)` is refused. It is what a form
 *   submits when the map never loaded, and it would otherwise put a shop in the
 *   Gulf of Guinea and into every "near me" search run from a browser with no
 *   location.
 * - **Badges** — that a badge nothing measures is not awarded, which is the
 *   whole content of the response-quality placeholder.
 */

import { describe, expect, it } from 'vitest';

import {
  BUSINESS_STATUSES,
  BUSINESS_SUBMISSION_KINDS,
  BusinessSubmissionPayloadSchema,
  computeBusinessBadges,
  DuplicateSuggestionSchema,
  DuplicateThresholdsSchema,
  EMAIL_VERIFIED_SUBMISSION_KINDS,
  foldBusinessName,
  haversineMetres,
  MyBusinessSchema,
  MyBusinessesSchema,
  nameSimilarity,
  PUBLIC_BUSINESS_STATUSES,
  reportQueueOf,
  scoreBusinessDuplicate,
  strongestDuplicate,
  validateBusinessCoordinates,
  VenueCapabilityWriteSchema,
  type DuplicateThresholds,
} from '../src/business.js';
import { configKey } from '../src/config-keys.js';

/** The catalogued default, read from the catalogue rather than restated here. */
const THRESHOLDS = DuplicateThresholdsSchema.parse(
  configKey('business.duplicate_thresholds')?.default,
) satisfies DuplicateThresholds;

const SHOREDITCH = { latitude: 51.5265, longitude: -0.0785 };
/** Roughly 40 m away — the shop next door. */
const NEXT_DOOR = { latitude: 51.5265, longitude: -0.078 };
/** Manchester: same name, another city. */
const MANCHESTER = { latitude: 53.4808, longitude: -2.2426 };

describe('name folding', () => {
  it('strips case, punctuation and legal forms', () => {
    expect(foldBusinessName('The Bakery Ltd.')).toBe('bakery');
    expect(foldBusinessName('BAKERY')).toBe('bakery');
    expect(foldBusinessName("Joe's Bakery, Inc")).toBe('joes bakery');
  });

  it('strips diacritics without transliterating', () => {
    expect(foldBusinessName('Café Crème')).toBe('cafe creme');
    // A non-Latin name is compared as written, which is the only thing that can
    // be right without a per-script transliteration table.
    expect(foldBusinessName('寿司 太郎')).toBe('寿司 太郎');
  });

  it('collapses whitespace', () => {
    expect(foldBusinessName('  Blue   Bottle  ')).toBe('blue bottle');
  });

  it('scores an identical fold as a perfect match', () => {
    expect(nameSimilarity('The Bakery Ltd.', 'Bakery')).toBe(1);
    expect(nameSimilarity('Blue Bottle', 'Green Bottle')).toBeLessThan(1);
  });

  it('scores a name against nothing as zero rather than throwing', () => {
    expect(nameSimilarity('Bakery', '   ')).toBe(0);
    expect(nameSimilarity('Ltd', 'Inc')).toBe(0);
  });
});

describe('distance', () => {
  it('measures the shop next door in tens of metres', () => {
    const metres = haversineMetres(SHOREDITCH, NEXT_DOOR);
    expect(metres).toBeGreaterThan(20);
    expect(metres).toBeLessThan(60);
  });

  it('measures London to Manchester in hundreds of kilometres', () => {
    expect(haversineMetres(SHOREDITCH, MANCHESTER) / 1000).toBeGreaterThan(200);
  });

  it('is zero for a point against itself', () => {
    expect(haversineMetres(SHOREDITCH, SHOREDITCH)).toBe(0);
  });
});

describe('duplicate detection', () => {
  const existing = { name: 'The Bakery Ltd.', coordinates: SHOREDITCH, phone: '+442071234567' };

  it('calls the same name 40 m away a duplicate', () => {
    const score = scoreBusinessDuplicate(
      { name: 'Bakery', coordinates: NEXT_DOOR, phone: null },
      existing,
      THRESHOLDS,
    );
    expect(score.verdict).toBe('duplicate');
    expect(score.signals.nameSimilarity).toBe(1);
    expect(score.signals.distanceM).toBeLessThan(60);
  });

  it('tolerates a typo in a name at the same address', () => {
    const score = scoreBusinessDuplicate(
      { name: 'The Bakerry', coordinates: SHOREDITCH, phone: null },
      existing,
      THRESHOLDS,
    );
    expect(score.verdict).not.toBe('distinct');
  });

  it('calls the same name in another city distinct — that is a branch', () => {
    const score = scoreBusinessDuplicate(
      { name: 'The Bakery', coordinates: MANCHESTER, phone: null },
      existing,
      THRESHOLDS,
    );
    expect(score.verdict).toBe('distinct');
    expect(score.score).toBe(0);
  });

  it('calls an unrelated shop next door distinct — a street has many shops', () => {
    const score = scoreBusinessDuplicate(
      { name: 'Shoreditch Barbers', coordinates: NEXT_DOOR, phone: null },
      existing,
      THRESHOLDS,
    );
    expect(score.verdict).toBe('distinct');
  });

  it('treats a shared phone number as decisive whatever the name', () => {
    const score = scoreBusinessDuplicate(
      { name: 'Completely Different', coordinates: MANCHESTER, phone: '+442071234567' },
      existing,
      THRESHOLDS,
    );
    expect(score.verdict).toBe('duplicate');
    expect(score.score).toBe(1);
    expect(score.signals.phoneMatches).toBe(true);
  });

  it('does not match two listings that both lack a phone number', () => {
    const score = scoreBusinessDuplicate(
      { name: 'Shoreditch Barbers', coordinates: MANCHESTER, phone: null },
      { name: 'Other Shop', coordinates: SHOREDITCH, phone: null },
      THRESHOLDS,
    );
    expect(score.signals.phoneMatches).toBe(false);
    expect(score.verdict).toBe('distinct');
  });

  it('sends a name-only match to review and never to an automatic refusal', () => {
    const score = scoreBusinessDuplicate(
      { name: 'The Bakery', coordinates: null, phone: null },
      existing,
      THRESHOLDS,
    );
    expect(score.verdict).toBe('review');
    expect(score.score).toBeLessThan(THRESHOLDS.autoRejectScore);
    expect(score.signals.distanceM).toBeNull();
  });

  it('scores a match across the car park below one next door', () => {
    const near = scoreBusinessDuplicate(
      { name: 'Bakery', coordinates: NEXT_DOOR, phone: null },
      existing,
      THRESHOLDS,
    );
    const farther = scoreBusinessDuplicate(
      { name: 'Bakery', coordinates: { latitude: 51.5265, longitude: -0.0765 } },
      existing,
      THRESHOLDS,
    );
    expect(farther.score).toBeLessThan(near.score);
  });

  it('picks the strongest of several candidates and ignores the distinct ones', () => {
    const best = strongestDuplicate(
      { name: 'Bakery', coordinates: NEXT_DOOR, phone: null },
      [
        { id: 'far', name: 'The Bakery', coordinates: MANCHESTER, phone: null },
        { id: 'near', ...existing },
        { id: 'unrelated', name: 'Barbers', coordinates: NEXT_DOOR, phone: null },
      ],
      THRESHOLDS,
    );
    expect(best?.match.id).toBe('near');
  });

  it('finds nothing when nothing reaches review', () => {
    expect(
      strongestDuplicate(
        { name: 'Entirely New Shop', coordinates: NEXT_DOOR, phone: null },
        [{ id: 'near', ...existing }],
        THRESHOLDS,
      ),
    ).toBeUndefined();
  });

  it('refuses thresholds whose auto-reject sits below its review cut-off', () => {
    expect(
      DuplicateThresholdsSchema.safeParse({
        nameSimilarity: 0.8,
        distanceM: 100,
        autoRejectScore: 0.5,
        reviewScore: 0.9,
      }).success,
    ).toBe(false);
  });
});

describe('coordinate validation', () => {
  it('accepts a real pin', () => {
    expect(validateBusinessCoordinates(SHOREDITCH)).toBeNull();
  });

  it('refuses Null Island — the pin a form submits when the map never loaded', () => {
    expect(validateBusinessCoordinates({ latitude: 0, longitude: 0 })).toBe('null_island');
  });

  it('refuses a pin outside the range of the earth', () => {
    expect(validateBusinessCoordinates({ latitude: 200, longitude: 0 })).toBe('out_of_range');
    expect(validateBusinessCoordinates({ latitude: 0, longitude: -181 })).toBe('out_of_range');
    expect(validateBusinessCoordinates({ latitude: Number.NaN, longitude: 0 })).toBe(
      'out_of_range',
    );
  });

  it('accepts a pin on the equator that is not also on the prime meridian', () => {
    expect(validateBusinessCoordinates({ latitude: 0, longitude: 32.58 })).toBeNull();
  });
});

describe('badges', () => {
  const base = {
    createdAt: new Date('2026-06-01T00:00:00Z'),
    claimedAt: null,
    verifiedAt: null,
    licenseVerifiedAt: null,
    hotAndNewDays: 90,
  };

  it('awards Hot & New inside the window and drops it after', () => {
    expect(computeBusinessBadges(base, new Date('2026-07-01T00:00:00Z'))).toContain('hot_and_new');
    expect(computeBusinessBadges(base, new Date('2026-10-01T00:00:00Z'))).not.toContain(
      'hot_and_new',
    );
  });

  it('derives the status badges from the row rather than storing them', () => {
    const badges = computeBusinessBadges(
      {
        ...base,
        claimedAt: new Date('2026-06-02T00:00:00Z'),
        verifiedAt: new Date('2026-06-03T00:00:00Z'),
        licenseVerifiedAt: new Date('2026-06-04T00:00:00Z'),
      },
      new Date('2026-10-01T00:00:00Z'),
    );
    expect(badges).toEqual(['claimed', 'verified', 'verified_license']);
  });

  it('awards no response-quality badge while nothing measures a response', () => {
    // The placeholder, asserted: P24 builds the inbox that supplies these two
    // numbers, and until it does the badge must be absent rather than assumed.
    expect(
      computeBusinessBadges(
        { ...base, responseQuality: { minRatePct: 90, maxMedianMinutes: 240 } },
        new Date('2026-10-01T00:00:00Z'),
      ),
    ).not.toContain('response_quality');
  });

  it('awards it once both numbers clear the thresholds', () => {
    expect(
      computeBusinessBadges(
        {
          ...base,
          responseQuality: { minRatePct: 90, maxMedianMinutes: 240 },
          responseRatePct: 95,
          responseMedianMinutes: 30,
        },
        new Date('2026-10-01T00:00:00Z'),
      ),
    ).toContain('response_quality');
  });

  it('withholds it when only one of the two clears', () => {
    expect(
      computeBusinessBadges(
        {
          ...base,
          responseQuality: { minRatePct: 90, maxMedianMinutes: 240 },
          responseRatePct: 95,
          responseMedianMinutes: 600,
        },
        new Date('2026-10-01T00:00:00Z'),
      ),
    ).not.toContain('response_quality');
  });
});

describe('vocabularies', () => {
  it('publishes exactly one status', () => {
    expect(PUBLIC_BUSINESS_STATUSES).toEqual(['published']);
    for (const status of PUBLIC_BUSINESS_STATUSES) {
      expect(BUSINESS_STATUSES).toContain(status);
    }
  });

  it('routes reports to the queue feature map §8 names', () => {
    expect(reportQueueOf('suggested_edit')).toBe('edit_review');
    expect(reportQueueOf('duplicate')).toBe('investigation');
    expect(reportQueueOf('fraud')).toBe('investigation');
  });

  it('requires an email proof on exactly the two kinds that create or take a listing', () => {
    expect(EMAIL_VERIFIED_SUBMISSION_KINDS).toEqual(['add', 'claim']);
    for (const kind of EMAIL_VERIFIED_SUBMISSION_KINDS) {
      expect(BUSINESS_SUBMISSION_KINDS).toContain(kind);
    }
  });

  it('parses every submission kind through the discriminated union', () => {
    const parsed = BusinessSubmissionPayloadSchema.safeParse({
      kind: 'add',
      name: 'Bakery',
      categoryIds: ['1e2d3c4b-5a69-4788-9900-aabbccddeeff'],
      address: { line1: '1 High Street', country: 'GB' },
      coordinates: SHOREDITCH,
      contactEmail: 'owner@example.com',
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a claim with no evidence statement', () => {
    expect(
      BusinessSubmissionPayloadSchema.safeParse({
        kind: 'claim',
        businessId: '1e2d3c4b-5a69-4788-9900-aabbccddeeff',
        contactEmail: 'owner@example.com',
        evidenceMediaIds: [],
      }).success,
    ).toBe(false);
  });
});

describe('venue capability', () => {
  it('refuses a venue-capable listing with no capacity', () => {
    expect(VenueCapabilityWriteSchema.safeParse({ venueCapable: true }).success).toBe(false);
    expect(
      VenueCapabilityWriteSchema.safeParse({ venueCapable: true, venueCapacity: 0 }).success,
    ).toBe(false);
  });

  it('accepts turning the capability off without one', () => {
    expect(VenueCapabilityWriteSchema.safeParse({ venueCapable: false }).success).toBe(true);
  });

  it('accepts a room hire and a head charge together', () => {
    const parsed = VenueCapabilityWriteSchema.safeParse({
      venueCapable: true,
      venueCapacity: 80,
      venuePricing: { currency: 'GBP', flat: 25_000, perPerson: 3_500, depositPct: 20 },
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a fractional price — money is minor units', () => {
    expect(
      VenueCapabilityWriteSchema.safeParse({
        venueCapable: true,
        venueCapacity: 80,
        venuePricing: { currency: 'GBP', flat: 250.5 },
      }).success,
    ).toBe(false);
  });
});

describe('DuplicateSuggestionSchema', () => {
  const suggestion = {
    businessId: '33333333-3333-4333-8333-333333333333',
    name: 'Joe’s Bakery',
    slug: 'joes-bakery',
    status: 'published',
    score: 0.87,
    verdict: 'review',
    nameSimilarity: 0.91,
    distanceM: 40,
    phoneMatches: false,
    recordedAtIntake: true,
  } as const;

  it('accepts a scored candidate with its three signals', () => {
    expect(DuplicateSuggestionSchema.safeParse(suggestion).success).toBe(true);
  });

  it('accepts a candidate neither side has a pin for', () => {
    // `scoreBusinessDuplicate` scores name-only matches at two thirds, so this
    // is a real row rather than an edge case — and it is exactly the one an
    // operator has to judge by hand.
    expect(DuplicateSuggestionSchema.safeParse({ ...suggestion, distanceM: null }).success).toBe(
      true,
    );
  });

  it('refuses a score outside the unit interval', () => {
    expect(DuplicateSuggestionSchema.safeParse({ ...suggestion, score: 1.4 }).success).toBe(false);
  });

  it('refuses a status that is not a business status', () => {
    expect(DuplicateSuggestionSchema.safeParse({ ...suggestion, status: 'live' }).success).toBe(
      false,
    );
  });

  it('carries every verdict scoreBusinessDuplicate can produce', () => {
    // The three are the scorer's own union. A suggestion the scorer emits but
    // this schema refuses would be a candidate the console silently drops.
    for (const verdict of ['distinct', 'review', 'duplicate'] as const) {
      expect(DuplicateSuggestionSchema.safeParse({ ...suggestion, verdict }).success).toBe(true);
    }
  });
});

/**
 * `MyBusinessSchema` — one row of `GET /me/businesses` (`CFG-2`, `TASK-033`).
 *
 * Shape only. The *resolution* — which grants a listing gets, and what they
 * confer there — is `MeBusinessesController`'s, and is tested where the
 * decision is made. What matters here is that the wire shape cannot carry
 * something a dashboard would misread.
 */
describe('MyBusinessSchema', () => {
  const row = {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'joes-bakery',
    name: "Joe's Bakery",
    status: 'published',
    locality: 'Shoreditch',
    region: 'London',
    country: 'GB',
    venueCapable: false,
    claimedAt: '2026-01-01T00:00:00.000Z',
    verifiedAt: null,
    licenseVerifiedAt: null,
    roles: ['business.manager'],
    permissions: ['permission.business.edit'],
    isOwner: false,
  };

  it('accepts a membership', () => {
    expect(MyBusinessSchema.safeParse(row).success).toBe(true);
  });

  it('is strict, so a field nobody declared cannot ride along', () => {
    expect(MyBusinessSchema.safeParse({ ...row, ownerUserId: row.id }).success).toBe(false);
  });

  it('refuses a status that is not a business status', () => {
    expect(MyBusinessSchema.safeParse({ ...row, status: 'live' }).success).toBe(false);
  });

  it('allows an unclaimed, unverified listing — a draft somebody just added', () => {
    const draft = { ...row, status: 'draft', claimedAt: null, roles: [], permissions: [] };
    expect(MyBusinessSchema.safeParse(draft).success).toBe(true);
  });

  it('keeps `isOwner` separate from holding the owner role', () => {
    // The two legitimately disagree mid-transfer, so neither may be derived
    // from the other by a client.
    const parsed = MyBusinessSchema.parse({ ...row, roles: ['business.owner'], isOwner: false });
    expect(parsed.isOwner).toBe(false);
    expect(parsed.roles).toEqual(['business.owner']);
  });

  it('wraps rows in `items`, so the list can gain a cursor without a breaking change', () => {
    expect(MyBusinessesSchema.safeParse({ items: [row] }).success).toBe(true);
    expect(MyBusinessesSchema.safeParse([row]).success).toBe(false);
  });
});
