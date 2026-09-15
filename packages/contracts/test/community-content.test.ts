/**
 * P50 · `EVT-9`, `SOC-4`, `GRP-4` — the vocabulary and the pure rules shared by
 * event comments, group discussions and organizer reputation. The API's
 * property tests (`apps/api/test/modules/group/organizer-reputation.test.ts`)
 * walk the score with random signals; this file pins fixed vectors.
 */

import { describe, expect, it } from 'vitest';

import {
  canReplyAt,
  CommunityReportWriteSchema,
  configKey,
  DiscussionUpdateSchema,
  EMPTY_ORGANIZER_SIGNALS,
  EventCommentWriteSchema,
  FeaturedOrganizerCriteriaSchema,
  isDiscussionOpenTo,
  isPastRetention,
  ReportInputSchema,
  ReputationScoringSchema,
  REVIEW_COMPOSER_REASONS,
  SuperOrganizerCriteriaSchema,
  addOrganizerSignals,
  decideRecognition,
  scoreOrganizer,
  visibleBody,
  type OrganizerSignals,
  type ReputationScoring,
} from '../src/index.js';

const SCORING = configKey('group.reputation_scoring')?.default as ReputationScoring;
const CRITERIA = {
  superOrganizer: SuperOrganizerCriteriaSchema.parse(
    configKey('group.super_organizer_criteria')?.default,
  ),
  featured: FeaturedOrganizerCriteriaSchema.parse(
    configKey('group.featured_organizer_criteria')?.default,
  ),
};

function signals(overrides: Partial<OrganizerSignals>): OrganizerSignals {
  return { ...EMPTY_ORGANIZER_SIGNALS, ...overrides };
}

describe('threading', () => {
  it('allows a reply only while the new depth is within the maximum', () => {
    expect(canReplyAt(0, 2)).toBe(true);
    expect(canReplyAt(1, 2)).toBe(true);
    expect(canReplyAt(2, 2)).toBe(false);
    expect(canReplyAt(0, 0)).toBe(false);
  });

  it('shows a body only on a published post', () => {
    expect(visibleBody('published', 'hello')).toBe('hello');
    expect(visibleBody('deleted', 'hello')).toBeNull();
    expect(visibleBody('removed', 'hello')).toBeNull();
  });

  it('closes a locked or unpublished discussion to members but not to moderators', () => {
    expect(isDiscussionOpenTo({ status: 'published', locked: false }, false)).toBe(true);
    expect(isDiscussionOpenTo({ status: 'published', locked: true }, false)).toBe(false);
    expect(isDiscussionOpenTo({ status: 'published', locked: true }, true)).toBe(true);
    expect(isDiscussionOpenTo({ status: 'removed', locked: false }, true)).toBe(false);
  });

  it('refuses unknown fields and empty bodies', () => {
    expect(EventCommentWriteSchema.safeParse({ body: '  ' }).success).toBe(false);
    expect(EventCommentWriteSchema.safeParse({ body: 'hi', authorId: 'x' }).success).toBe(false);
    expect(DiscussionUpdateSchema.safeParse({}).success).toBe(false);
  });

  it('bounds a community report exactly as trust bounds the report it is forwarded as', () => {
    const long = { reason: 'r'.repeat(120), note: 'n'.repeat(2000) };
    expect(CommunityReportWriteSchema.safeParse(long).success).toBe(true);
    expect(
      ReportInputSchema.safeParse({
        entityType: 'comment',
        entityId: '00000000-0000-4000-8000-000000000001',
        ...long,
      }).success,
    ).toBe(true);
    expect(CommunityReportWriteSchema.safeParse({ reason: 'r'.repeat(121) }).success).toBe(false);
  });
});

describe('retention', () => {
  const ended = new Date('2026-01-01T12:00:00Z');

  it('keeps everything when no period is configured', () => {
    expect(isPastRetention(ended, null, new Date('2099-01-01T00:00:00Z'))).toBe(false);
  });

  it('deletes once the period after the end has elapsed, and not a moment before', () => {
    expect(isPastRetention(ended, 30, new Date('2026-01-31T11:59:59Z'))).toBe(false);
    expect(isPastRetention(ended, 30, new Date('2026-01-31T12:00:00Z'))).toBe(true);
  });

  it('ships no retention period for comments or chat', () => {
    expect(configKey('event.comment_retention_days')?.default).toBeUndefined();
    expect(configKey('event.chat_retention_days')?.default).toBeUndefined();
  });
});

describe('review composer', () => {
  it('names disabled as a reason, which is what a flag-off event page renders', () => {
    expect(REVIEW_COMPOSER_REASONS).toContain('disabled');
  });
});

describe('organizer reputation', () => {
  it('ships defaults its own schemas accept', () => {
    expect(ReputationScoringSchema.parse(SCORING)).toEqual(SCORING);
  });

  it('refuses a revoke threshold above the award threshold, and all-zero weights', () => {
    expect(
      SuperOrganizerCriteriaSchema.safeParse({
        minScore: 60,
        revokeBelowScore: 70,
        minEventsHeld: 1,
        minReviews: 1,
      }).success,
    ).toBe(false);
    expect(
      ReputationScoringSchema.safeParse({
        ...SCORING,
        weights: { rating: 0, activity: 0, reliability: 0, community: 0 },
      }).success,
    ).toBe(false);
  });

  it('scores a fixed vector exactly', () => {
    // rating 0.9 (45/50), activity 6/12 = 0.5, reliability 6/8 = 0.75, community 50/100 = 0.5
    // (40·0.9 + 25·0.5 + 25·0.75 + 10·0.5) ÷ 100 = 0.7225 → 72
    const scored = scoreOrganizer(
      signals({
        eventsHeld: 6,
        eventsCancelled: 2,
        ratingFractionSum: 45,
        ratingCount: 50,
        activeMembers: 50,
      }),
      SCORING,
    );
    expect(scored.components).toEqual({
      rating: 0.9,
      activity: 0.5,
      reliability: 0.75,
      community: 0.5,
    });
    expect(scored.score).toBe(72);
  });

  it('leaves out a rating with too few reviews rather than scoring it zero', () => {
    const scored = scoreOrganizer(
      signals({ eventsHeld: 12, ratingFractionSum: 0.2, ratingCount: 1, activeMembers: 100 }),
      SCORING,
    );
    expect(scored.components.rating).toBeNull();
    // activity 1, reliability 1, community 1 over weights 25+25+10 → 100.
    expect(scored.score).toBe(100);
  });

  it('scores an organizer with nothing at all as zero', () => {
    expect(scoreOrganizer(EMPTY_ORGANIZER_SIGNALS, SCORING).score).toBe(0);
  });

  it('adds sources field by field', () => {
    expect(
      addOrganizerSignals(signals({ eventsHeld: 2, ratingCount: 3 }), {
        eventsHeld: 1,
        activeMembers: 7,
      }),
    ).toEqual(signals({ eventsHeld: 3, ratingCount: 3, activeMembers: 7 }));
  });

  describe('Super Organizer and Featured Organizer', () => {
    const strong = signals({ eventsHeld: 12, ratingFractionSum: 19, ratingCount: 20 });
    const none = { superOrganizer: false, featured: false, suppressed: false };

    it('awards at the criteria', () => {
      expect(
        decideRecognition({ score: 80, components: {} as never }, strong, CRITERIA, none),
      ).toEqual({ superOrganizer: true, featured: false });
      expect(
        decideRecognition({ score: 95, components: {} as never }, strong, CRITERIA, none),
      ).toEqual({ superOrganizer: true, featured: true });
    });

    it('does not award without enough events or reviews, whatever the score', () => {
      const few = signals({ eventsHeld: 5, ratingCount: 20 });
      const unreviewed = signals({ eventsHeld: 12, ratingCount: 9 });
      for (const candidate of [few, unreviewed]) {
        expect(
          decideRecognition({ score: 100, components: {} as never }, candidate, CRITERIA, none)
            .superOrganizer,
        ).toBe(false);
      }
    });

    it('keeps a held badge between the revoke and award thresholds, and revokes below', () => {
      const held = { superOrganizer: true, featured: false, suppressed: false };
      const between = decideRecognition(
        { score: 75, components: {} as never },
        strong,
        CRITERIA,
        held,
      );
      expect(between.superOrganizer).toBe(true);
      const notYet = decideRecognition(
        { score: 75, components: {} as never },
        strong,
        CRITERIA,
        none,
      );
      expect(notYet.superOrganizer).toBe(false);
      const below = decideRecognition(
        { score: 69, components: {} as never },
        strong,
        CRITERIA,
        held,
      );
      expect(below.superOrganizer).toBe(false);
    });

    it('never recognises a suppressed organizer', () => {
      expect(
        decideRecognition({ score: 100, components: {} as never }, strong, CRITERIA, {
          superOrganizer: true,
          featured: true,
          suppressed: true,
        }),
      ).toEqual({ superOrganizer: false, featured: false });
    });
  });
});
