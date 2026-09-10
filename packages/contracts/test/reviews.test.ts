/**
 * The review vocabulary and the display-threshold rule (`REV-1`, feature map §16).
 *
 * Two of the four TASK-022 acceptance criteria are properties of *this* file
 * rather than of `apps/api`, and that is why they are asserted here:
 *
 * - **"aggregate hidden below threshold"** is `visibleAggregate`, which the API,
 *   the web card and the mobile card all call. Asserting it against three
 *   renderers would be asserting it three times and still not pinning the rule.
 * - **A rating may stand without words**, which is what lets `HOME-3`'s masonry
 *   star icon do anything at all. It is a schema property, so it belongs where
 *   every surface that validates before sending will read it.
 *
 * The rest pins the closed vocabularies a migration writes `CHECK`s from, and
 * the two bounds that must not be confused: `RATING_CEILING` is what the schema
 * will ever accept, `review.rating_scale_max` is what an operator has chosen.
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_RATING_SCALE_MAX,
  EMPTY_AGGREGATE,
  FEEDBACK_ELIGIBLE_ENTITY_TYPES,
  PUBLIC_REVIEW_STATUSES,
  RATING_CEILING,
  RATING_FLOOR,
  REPLY_VISIBILITIES,
  REVIEW_ENTITY_TYPES,
  REVIEW_FEEDBACK_CATALOGS,
  REVIEW_FEEDBACK_KINDS,
  REVIEW_SORTS,
  REVIEW_STATUSES,
  RatingSchema,
  ReviewQuerySchema,
  ReviewReplyWriteSchema,
  ReviewWriteSchema,
  emptyHistogram,
  isReviewEntityType,
  visibleAggregate,
} from '../src/reviews.js';
import { CONTENT_CATALOGS } from '../src/content-catalogs.js';
import { COLLECTION_ENTITY_TYPES } from '../src/collections.js';

const ID = '11111111-1111-4111-8111-111111111111';

describe('the review vocabularies', () => {
  it('reviews exactly the four entity types REV-1 names', () => {
    expect(REVIEW_ENTITY_TYPES).toEqual(['business', 'product', 'event', 'group']);
    expect(isReviewEntityType('group')).toBe(true);
    expect(isReviewEntityType('profile')).toBe(false);
  });

  it('is wider than the collection vocabulary by exactly `group`', () => {
    // Not decoration: a group is something you belong to and can rate, and not
    // something you save for later. If the two lists were ever merged, saving a
    // group would start being legal without anybody deciding it should be.
    const extra = REVIEW_ENTITY_TYPES.filter(
      (type) => !(COLLECTION_ENTITY_TYPES as readonly string[]).includes(type),
    );
    expect(extra).toEqual(['group']);
  });

  it('publishes only `published`, and keeps a removed review as a row', () => {
    expect(REVIEW_STATUSES).toEqual(['published', 'pending', 'removed']);
    expect(PUBLIC_REVIEW_STATUSES).toEqual(['published']);
  });

  it('offers feature map §16’s four sorts and no more', () => {
    expect(REVIEW_SORTS).toEqual(['default', 'recency', 'highest', 'lowest']);
  });

  it('offers both reply audiences', () => {
    expect(REPLY_VISIBILITIES).toEqual(['public', 'private']);
  });

  it('draws feedback tags from catalogues that exist', () => {
    // The mapping is what stops a tag naming a catalogue nobody curates. A
    // `kind` whose catalogue is absent from `CONTENT_CATALOGS` would be a tag
    // an administrator could never define a vocabulary for.
    for (const kind of REVIEW_FEEDBACK_KINDS) {
      expect(CONTENT_CATALOGS).toContain(REVIEW_FEEDBACK_CATALOGS[kind]);
    }
  });

  it('offers feedback tags on the two entity types feature map §16 assigns them to', () => {
    expect(FEEDBACK_ELIGIBLE_ENTITY_TYPES).toEqual(['event', 'group']);
  });
});

describe('the rating bounds', () => {
  it('accepts the whole schema range and refuses either side of it', () => {
    expect(RatingSchema.safeParse(RATING_FLOOR).success).toBe(true);
    expect(RatingSchema.safeParse(RATING_CEILING).success).toBe(true);
    expect(RatingSchema.safeParse(0).success).toBe(false);
    expect(RatingSchema.safeParse(RATING_CEILING + 1).success).toBe(false);
  });

  it('refuses a fractional rating', () => {
    // A star is a whole star. A half-star arriving from a client would land in
    // `rating_sum` and quietly make every average that entity ever shows wrong.
    expect(RatingSchema.safeParse(4.5).success).toBe(false);
  });

  it('keeps the schema ceiling above the scale REV-1 states', () => {
    // `review.rating_scale_max` is an operator's choice inside this bound, and
    // the migration's CHECK is written from the bound. If the two were the same
    // number, raising the configured scale would need a migration.
    expect(DEFAULT_RATING_SCALE_MAX).toBeLessThanOrEqual(RATING_CEILING);
    expect(DEFAULT_RATING_SCALE_MAX).toBe(5);
  });
});

describe('writing a review', () => {
  it('takes a rating with no words — the masonry card action', () => {
    const parsed = ReviewWriteSchema.safeParse({ rating: 4 });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.text).toBeUndefined();
  });

  it('takes a rating with words, media and feedback tags', () => {
    const parsed = ReviewWriteSchema.safeParse({
      rating: 5,
      text: 'The coffee was excellent and the staff remembered my order.',
      mediaIds: [ID],
      feedback: [{ kind: 'liked', key: 'friendly-staff' }],
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a review with no rating', () => {
    // Feature map §16 row 1 is "1–5 star rating **+** written review". Words
    // with no stars is a comment, and comments are `SOC-4`'s.
    expect(ReviewWriteSchema.safeParse({ text: 'Lovely place, would go again.' }).success).toBe(
      false,
    );
  });

  it('refuses a feedback key that is not a catalogue key', () => {
    for (const key of ['Friendly Staff', 'friendly staff', '-leading', '']) {
      expect(
        ReviewWriteSchema.safeParse({ rating: 3, feedback: [{ kind: 'liked', key }] }).success,
        key,
      ).toBe(false);
    }
  });

  it('refuses an unknown field', () => {
    // `.strict()` everywhere, as CLAUDE.md's `forbidNonWhitelisted` requires of
    // the API. A `status` a client could set would be a way to publish past the
    // moderation posture.
    expect(ReviewWriteSchema.safeParse({ rating: 3, status: 'published' }).success).toBe(false);
  });
});

describe('replying', () => {
  it('requires an audience and a body', () => {
    expect(
      ReviewReplyWriteSchema.safeParse({ visibility: 'private', body: 'Thank you.' }).success,
    ).toBe(true);
    expect(ReviewReplyWriteSchema.safeParse({ body: 'Thank you.' }).success).toBe(false);
    expect(ReviewReplyWriteSchema.safeParse({ visibility: 'public', body: '   ' }).success).toBe(
      false,
    );
  });
});

describe('listing reviews', () => {
  it('refuses a rating range that excludes everything', () => {
    expect(ReviewQuerySchema.safeParse({ minRating: 4, maxRating: 2 }).success).toBe(false);
    expect(ReviewQuerySchema.safeParse({ minRating: 2, maxRating: 4 }).success).toBe(true);
    // One bound alone is the common case and stays legal.
    expect(ReviewQuerySchema.safeParse({ minRating: 4 }).success).toBe(true);
  });
});

describe('paging', () => {
  it('offsets rather than carrying a cursor', () => {
    // The self-review found `cursor` catalogued here and read by nothing —
    // a field a client could send that silently did nothing, on a list that
    // could therefore never go past its first page. `REVIEW_SORTS` offers
    // `highest`, whose key has five distinct values; a keyset cursor over that
    // has to carry the tiebreaker and still cannot skip cheaply.
    expect(ReviewQuerySchema.safeParse({ offset: 20, limit: 20 }).success).toBe(true);
    expect(ReviewQuerySchema.safeParse({ offset: -1 }).success).toBe(false);
    expect(ReviewQuerySchema.safeParse({ cursor: 'abc' }).success).toBe(false);
  });

  it('bounds the page size', () => {
    expect(ReviewQuerySchema.safeParse({ limit: 100 }).success).toBe(true);
    expect(ReviewQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(ReviewQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
  });
});

describe('visibleAggregate — feature map §16’s minimum threshold', () => {
  it('withholds the average below the threshold and keeps the count honest', () => {
    const below = visibleAggregate({ reviewCount: 2, ratingSum: 10 }, 3);
    expect(below).toEqual({ rating: null, reviewCount: 2, displayed: false });
  });

  it('shows the average at the threshold', () => {
    expect(visibleAggregate({ reviewCount: 3, ratingSum: 13 }, 3)).toEqual({
      rating: 4.3,
      reviewCount: 3,
      displayed: true,
    });
  });

  it('answers the empty aggregate for an entity nobody has reviewed', () => {
    expect(visibleAggregate({ reviewCount: 0, ratingSum: 0 }, 3)).toEqual(EMPTY_AGGREGATE);
    expect(visibleAggregate(null, 3)).toEqual(EMPTY_AGGREGATE);
    expect(visibleAggregate(undefined, 0)).toEqual(EMPTY_AGGREGATE);
  });

  it('never displays an entity with no reviews, whatever the threshold', () => {
    // A threshold of 0 means "no minimum", not "average nothing". Without this
    // a fresh listing would render a rating of NaN.
    for (const threshold of [0, 1, 3, 100]) {
      expect(visibleAggregate({ reviewCount: 0, ratingSum: 0 }, threshold).displayed).toBe(false);
    }
  });

  it('displays a single review when the threshold is 0 or 1', () => {
    expect(visibleAggregate({ reviewCount: 1, ratingSum: 5 }, 0)).toEqual({
      rating: 5,
      reviewCount: 1,
      displayed: true,
    });
    expect(visibleAggregate({ reviewCount: 1, ratingSum: 5 }, 1).displayed).toBe(true);
  });

  it('rounds to one decimal place, so every surface shows the same number', () => {
    // 10/3 is 3.3333…; a card that rendered the raw quotient and one that
    // rounded would disagree in public about the same business.
    expect(visibleAggregate({ reviewCount: 3, ratingSum: 10 }, 1).rating).toBe(3.3);
    expect(visibleAggregate({ reviewCount: 3, ratingSum: 11 }, 1).rating).toBe(3.7);
  });

  it('holds the property across the whole range: displayed iff count ≥ max(threshold, 1)', () => {
    for (let count = 0; count <= 12; count += 1) {
      for (let threshold = 0; threshold <= 12; threshold += 1) {
        const aggregate = { reviewCount: count, ratingSum: count * 4 };
        const result = visibleAggregate(aggregate, threshold);

        expect(result.displayed, `count ${count} threshold ${threshold}`).toBe(
          count >= Math.max(threshold, 1),
        );
        // The count is reported whether or not the average is.
        expect(result.reviewCount).toBe(count);
        // And an average is present exactly when it is displayed — never a
        // number the caller has to remember not to render.
        expect(result.rating === null).toBe(!result.displayed);
      }
    }
  });
});

describe('emptyHistogram', () => {
  it('has one bucket per point on the configured scale', () => {
    expect(emptyHistogram(5)).toEqual([0, 0, 0, 0, 0]);
    expect(emptyHistogram(10)).toHaveLength(10);
  });
});
