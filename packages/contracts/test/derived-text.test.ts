/**
 * P84b · `derived-text.ts` — what survives a model's answer when nobody asked
 * it a question.
 *
 * The stakes are higher than P84a's and the tests say so. An event draft is
 * shown to the organizer who asked for it, who reads it before it is
 * published. A business digest is written by a nightly job and rendered on a
 * public page and on every result card, with nobody in between — so every
 * assertion here is about text that would otherwise go out unseen.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AI_REASON_MAX,
  BUSINESS_HIGHLIGHT_COUNT,
  BUSINESS_HIGHLIGHT_MAX,
  BUSINESS_OFFERING_COUNT,
  BUSINESS_SUMMARY_MAX,
  BusinessDigestSchema,
  LEAD_SUMMARY_MAX,
  LISTING_TAG,
  businessDigestAction,
  parseBusinessDigest,
  parseLeadSummary,
  productTag,
  reviewTag,
  type BusinessDigestCandidates,
} from '../src/index.js';

const NOW = new Date('2026-09-20T10:00:00.000Z');
const REVIEW_A = '11111111-1111-4111-8111-111111111111';
const REVIEW_B = '22222222-2222-4222-8222-222222222222';
const PRODUCT_A = '33333333-3333-4333-8333-333333333333';

const candidates: BusinessDigestCandidates = {
  listing: true,
  reviews: [
    { tag: reviewTag(0), value: REVIEW_A },
    { tag: reviewTag(1), value: REVIEW_B },
  ],
  products: [{ tag: productTag(0), value: { productId: PRODUCT_A, name: 'Margherita' } }],
};

const complete = {
  summary: 'A small wood-fired pizzeria that regulars come back to.',
  summaryCitations: ['R1', LISTING_TAG],
  highlights: [{ text: 'the sourdough base', source: 'R1' }],
  offerings: [{ product: 'P1', why: 'Mentioned in most reviews.' }],
};

describe('parseBusinessDigest', () => {
  it('resolves every part against what the model was actually shown', () => {
    const digest = parseBusinessDigest(JSON.stringify(complete), candidates, NOW);

    expect(digest).not.toBeNull();
    expect(digest?.summary).toBe(complete.summary);
    expect(digest?.highlights).toEqual([{ text: 'the sourdough base', reviewId: REVIEW_A }]);
    expect(digest?.offerings).toEqual([
      { productId: PRODUCT_A, name: 'Margherita', why: 'Mentioned in most reviews.' },
    ]);
    expect(digest?.generatedAt).toBe(NOW.toISOString());
    // The wire schema is the contract three surfaces render from.
    expect(BusinessDigestSchema.safeParse(digest).success).toBe(true);
  });

  it('keeps the platform’s product name, never the model’s wording of it', () => {
    // A model that renames "Margherita" to "classic margherita pizza" would put
    // a name on a card that no menu, no search and no order confirmation
    // agrees with. Only the *tag* comes from the model.
    const renamed = {
      ...complete,
      offerings: [{ product: 'P1', why: 'The classic margherita pizza is the one to get.' }],
    };
    const digest = parseBusinessDigest(JSON.stringify(renamed), candidates, NOW);
    expect(digest?.offerings[0]?.name).toBe('Margherita');
  });

  it('drops an offering naming a product that was not offered', () => {
    // The failure this whole tag scheme exists to prevent: an invented dish on
    // a public card reads exactly like a real one, and the reader finds out by
    // ordering it.
    const invented = { ...complete, offerings: [{ product: 'P9', why: 'A house speciality.' }] };
    const digest = parseBusinessDigest(JSON.stringify(invented), candidates, NOW);

    expect(digest?.offerings).toEqual([]);
    // The rest of the answer survives — a model that imagined one dish still
    // wrote a real summary from real reviews.
    expect(digest?.summary).toBe(complete.summary);
    expect(digest?.highlights).toHaveLength(1);
  });

  it('refuses a summary that cites nothing it was shown', () => {
    // A summary grounded in nothing supplied is a summary of the model's
    // training data, wearing this business's name.
    const ungrounded = { ...complete, summaryCitations: ['R7'] };
    expect(parseBusinessDigest(JSON.stringify(ungrounded), candidates, NOW)?.summary).toBeNull();

    const uncited = { ...complete, summaryCitations: [] as string[] };
    expect(parseBusinessDigest(JSON.stringify(uncited), candidates, NOW)?.summary).toBeNull();
  });

  it('refuses a highlight that cites the listing rather than a review', () => {
    // `L1` is the business's own marketing, which the page already renders
    // above the digest. A "review highlight" quoting it is not one.
    const marketing = {
      ...complete,
      highlights: [{ text: 'award-winning', source: LISTING_TAG }],
    };
    expect(parseBusinessDigest(JSON.stringify(marketing), candidates, NOW)?.highlights).toEqual([]);
  });

  it('is null when every part was dropped, so nothing empty is ever stored', () => {
    const nothing = {
      summary: 'Lovely place.',
      summaryCitations: ['R9'],
      highlights: [{ text: 'x', source: 'R9' }],
      offerings: [{ product: 'P9', why: 'y' }],
    };
    expect(parseBusinessDigest(JSON.stringify(nothing), candidates, NOW)).toBeNull();
  });

  it('is null for prose, for the wrong shape and for an empty answer', () => {
    expect(
      parseBusinessDigest('Here is a lovely summary of the bakery!', candidates, NOW),
    ).toBeNull();
    expect(parseBusinessDigest('{"summary": 42}', candidates, NOW)).toBeNull();
    expect(parseBusinessDigest('{}', candidates, NOW)).toBeNull();
  });

  it('refuses an over-long part rather than truncating it', () => {
    // P84a's rule: a paragraph cut mid-sentence goes out under the model's
    // name. The limit is one the prompt is told.
    const long = { ...complete, summary: 'a'.repeat(BUSINESS_SUMMARY_MAX + 1) };
    expect(parseBusinessDigest(JSON.stringify(long), candidates, NOW)?.summary).toBeNull();

    const longHighlight = {
      ...complete,
      highlights: [{ text: 'b'.repeat(BUSINESS_HIGHLIGHT_MAX + 1), source: 'R1' }],
    };
    expect(parseBusinessDigest(JSON.stringify(longHighlight), candidates, NOW)?.highlights).toEqual(
      [],
    );

    const longWhy = {
      ...complete,
      offerings: [{ product: 'P1', why: 'c'.repeat(AI_REASON_MAX + 1) }],
    };
    expect(parseBusinessDigest(JSON.stringify(longWhy), candidates, NOW)?.offerings).toEqual([]);
  });

  it('never repeats a source, and never exceeds the shape three clients render', () => {
    const repeated = {
      ...complete,
      highlights: [
        { text: 'first', source: 'R1' },
        { text: 'second', source: 'R1' },
        { text: 'third', source: 'R2' },
      ],
      offerings: [
        { product: 'P1', why: 'one' },
        { product: 'p1', why: 'two' },
      ],
    };
    const digest = parseBusinessDigest(JSON.stringify(repeated), candidates, NOW);

    expect(digest?.highlights.map((highlight) => highlight.reviewId)).toEqual([REVIEW_A, REVIEW_B]);
    // Case and whitespace are the model's to get wrong; the second `p1` is the
    // same tag, not a second product.
    expect(digest?.offerings).toHaveLength(1);
    expect(digest?.highlights.length).toBeLessThanOrEqual(BUSINESS_HIGHLIGHT_COUNT);
    expect(digest?.offerings.length).toBeLessThanOrEqual(BUSINESS_OFFERING_COUNT);
  });

  it('drops a highlight repeating another’s words under a different tag', () => {
    const duplicated = {
      ...complete,
      highlights: [
        { text: 'the sourdough base', source: 'R1' },
        { text: 'The  Sourdough   Base', source: 'R2' },
      ],
    };
    expect(parseBusinessDigest(JSON.stringify(duplicated), candidates, NOW)?.highlights).toEqual([
      { text: 'the sourdough base', reviewId: REVIEW_A },
    ]);
  });

  it('takes the timestamp from the caller, never from the model', () => {
    const lying = { ...complete, generatedAt: '1999-01-01T00:00:00.000Z' };
    expect(parseBusinessDigest(JSON.stringify(lying), candidates, NOW)?.generatedAt).toBe(
      NOW.toISOString(),
    );
  });

  it('accepts nothing at all when the listing was not supplied either', () => {
    // With `listing: false` the only citable tags are the reviews, so an
    // `L1` citation resolves to nothing.
    const withoutListing: BusinessDigestCandidates = { ...candidates, listing: false };
    const listingOnly = { ...complete, summaryCitations: [LISTING_TAG] };
    expect(
      parseBusinessDigest(JSON.stringify(listingOnly), withoutListing, NOW)?.summary,
    ).toBeNull();
  });
});

describe('businessDigestAction', () => {
  const rules = { minReviews: 5, minIntervalHours: 168, reviewDelta: 5 };
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

  it('writes the first digest once a listing has enough reviews', () => {
    expect(businessDigestAction(null, 5, rules, NOW)).toBe('generate');
    expect(businessDigestAction(null, 4, rules, NOW)).toBe('keep');
  });

  it('withdraws a digest whose reviews have gone', () => {
    // Moderation removed ten, or an erasure took their authors. The paragraph
    // outlives its sources and there is nothing left to check it against —
    // `review.min_reviews_for_display` hides the rating for the same reason.
    const current = { generatedAt: hoursAgo(1_000), sourceReviewCount: 12 };
    expect(businessDigestAction(current, 2, rules, NOW)).toBe('withdraw');
    // And there is nothing to withdraw when there was no digest.
    expect(businessDigestAction(null, 2, rules, NOW)).toBe('keep');
  });

  it('will not pay for a rebuild inside the cooling-off window', () => {
    const fresh = { generatedAt: hoursAgo(1), sourceReviewCount: 5 };
    expect(businessDigestAction(fresh, 500, rules, NOW)).toBe('keep');
  });

  it('rebuilds when the count has moved far enough, in either direction', () => {
    const old = { generatedAt: hoursAgo(200), sourceReviewCount: 20 };
    expect(businessDigestAction(old, 25, rules, NOW)).toBe('generate');
    expect(businessDigestAction(old, 15, rules, NOW)).toBe('generate');
    expect(businessDigestAction(old, 24, rules, NOW)).toBe('keep');
  });

  it('never spends twice inside one interval, whatever the counts', () => {
    // The property that actually bounds the vendor bill. Everything else in
    // this file is about what the text says; this is about what it costs.
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 167 }),
        (reviewCount, sourceReviewCount, elapsed) => {
          const current = { generatedAt: hoursAgo(elapsed), sourceReviewCount };
          const action = businessDigestAction(current, reviewCount, rules, NOW);
          // Either it is left alone, or it is taken down because the floor is
          // no longer met — never rebuilt.
          expect(action).toBe(reviewCount < rules.minReviews ? 'withdraw' : 'keep');
        },
      ),
      { numRuns: 500 },
    );
  });

  it('answers `withdraw` exactly when a digest exists below the floor', () => {
    fc.assert(
      fc.property(
        fc.option(
          fc.record({
            generatedAt: fc.integer({ min: 0, max: 10_000 }).map(hoursAgo),
            sourceReviewCount: fc.integer({ min: 0, max: 5_000 }),
          }),
          { nil: null },
        ),
        fc.integer({ min: 0, max: 5_000 }),
        (current, reviewCount) => {
          const action = businessDigestAction(current, reviewCount, rules, NOW);
          expect(action === 'withdraw').toBe(current !== null && reviewCount < rules.minReviews);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('parseLeadSummary', () => {
  it('takes the summary out of the JSON it asked for', () => {
    expect(parseLeadSummary('{"summary": "Loft conversion,  wants a quote  by June."}')).toBe(
      'Loft conversion, wants a quote by June.',
    );
  });

  it('refuses prose, so “Sure! Here is a summary:” never reaches an inbox', () => {
    expect(parseLeadSummary('Sure! Here is a summary of the project.')).toBeNull();
    expect(parseLeadSummary('{"text": "Loft conversion."}')).toBeNull();
    expect(parseLeadSummary('{"summary": "   "}')).toBeNull();
  });

  it('refuses an over-long summary rather than truncating it', () => {
    expect(
      parseLeadSummary(JSON.stringify({ summary: 'x'.repeat(LEAD_SUMMARY_MAX) })),
    ).not.toBeNull();
    expect(
      parseLeadSummary(JSON.stringify({ summary: 'x'.repeat(LEAD_SUMMARY_MAX + 1) })),
    ).toBeNull();
  });

  it('finds the object inside whatever a model wrapped it in', () => {
    // Fenced JSON is the commonest thing a chat model returns, and refusing it
    // would make the feature fail on a technicality rather than on substance.
    expect(parseLeadSummary('```json\n{"summary": "Rewire a two-bed flat."}\n```')).toBe(
      'Rewire a two-bed flat.',
    );
  });
});
