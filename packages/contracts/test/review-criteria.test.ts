/**
 * TASK-243h (`REV-4`; PRD §12 q1350, ADR-181 §5): which sport criteria a review
 * may rate, and the write's refusal.
 */

import { describe, expect, it } from 'vitest';

import {
  BOWLING_REVIEW_CRITERIA,
  GOLF_REVIEW_CRITERIA,
  REVIEW_CRITERIA,
  ReviewSchema,
  ReviewWriteSchema,
  SERVICE_REVIEW_CRITERIA,
  reviewCriteriaFor,
  reviewCriteriaRefusal,
} from '../src/reviews.js';

describe('sport review criteria (TASK-243h)', () => {
  it('golf and bowling rate the research’s seven each, all in the vocabulary', () => {
    expect(GOLF_REVIEW_CRITERIA).toEqual([
      'course_condition',
      'greens',
      'pace_of_play',
      'staff',
      'facilities',
      'booking_accuracy',
      'value',
    ]);
    expect(BOWLING_REVIEW_CRITERIA).toEqual([
      'lanes_equipment',
      'scoring',
      'cleanliness',
      'staff',
      'atmosphere',
      'booking_accuracy',
      'value',
    ]);
    const vocabulary = new Set<string>(REVIEW_CRITERIA);
    expect(vocabulary.size).toBe(REVIEW_CRITERIA.length);
    expect(new Set([...GOLF_REVIEW_CRITERIA, ...BOWLING_REVIEW_CRITERIA])).toEqual(vocabulary);
  });

  it('a played booking opens the sport’s set, a cancelled one only its service criteria', () => {
    expect(reviewCriteriaFor('golf-course', true)).toEqual(GOLF_REVIEW_CRITERIA);
    expect(reviewCriteriaFor('bowling-center', true)).toEqual(BOWLING_REVIEW_CRITERIA);
    expect(reviewCriteriaFor('golf-course', false)).toEqual([...SERVICE_REVIEW_CRITERIA]);
    expect(reviewCriteriaFor('bowling-center', false)).toEqual([...SERVICE_REVIEW_CRITERIA]);
  });

  it('a type without criteria, or none, opens nothing', () => {
    expect(reviewCriteriaFor('basketball-court', true)).toEqual([]);
    expect(reviewCriteriaFor(null, true)).toEqual([]);
    expect(reviewCriteriaFor(undefined, false)).toEqual([]);
  });

  it('refuses a repeated or unopened criterion and accepts the rest', () => {
    expect(reviewCriteriaRefusal([{ key: 'greens' }, { key: 'value' }], GOLF_REVIEW_CRITERIA)).toBe(
      null,
    );
    expect(reviewCriteriaRefusal([], [])).toBeNull();
    expect(
      reviewCriteriaRefusal([{ key: 'greens' }, { key: 'greens' }], GOLF_REVIEW_CRITERIA),
    ).toMatch(/twice/u);
    expect(reviewCriteriaRefusal([{ key: 'scoring' }], GOLF_REVIEW_CRITERIA)).toMatch(/not/u);
  });

  it('the wire schemas take criteria, strictly', () => {
    expect(
      ReviewWriteSchema.safeParse({ rating: 4, criteria: [{ key: 'greens', rating: 5 }] }).success,
    ).toBe(true);
    expect(
      ReviewWriteSchema.safeParse({ rating: 4, criteria: [{ key: 'putting', rating: 5 }] }).success,
    ).toBe(false);
    expect(
      ReviewWriteSchema.safeParse({ rating: 4, criteria: [{ key: 'greens', rating: 0 }] }).success,
    ).toBe(false);
    const review = {
      id: '11111111-1111-4111-8111-111111111111',
      entityType: 'business',
      entityId: '22222222-2222-4222-8222-222222222222',
      userId: '33333333-3333-4333-8333-333333333333',
      rating: 4,
      text: null,
      mediaIds: [],
      status: 'published',
      recommended: true,
      helpfulCount: 0,
      feedback: [],
      replies: [],
      criteria: [{ key: 'lanes_equipment', rating: 3 }],
      createdAt: '2026-11-24T10:00:00.000Z',
      updatedAt: '2026-11-24T10:00:00.000Z',
      editedAt: null,
    };
    expect(ReviewSchema.safeParse(review).success).toBe(true);
  });
});
