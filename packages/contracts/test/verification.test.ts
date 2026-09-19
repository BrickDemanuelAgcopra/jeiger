/**
 * Person verification rules (`VER-1`; P70 · TASK-070; ADR-078).
 *
 * The three pure rules that move an attempt — what a compare result means,
 * what a provider's decision means, and whether another attempt may start —
 * as tables, plus the config rows and wire shapes that carry them.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AdminPersonVerificationPageSchema,
  AdminUserVerificationsSchema,
  ageOn,
  configKey,
  DEFAULT_PHOTO_VERIFICATION_RULES,
  idDecisionFromProvider,
  MyVerificationSchema,
  PersonVerificationDecisionSchema,
  photoCompareDecision,
  PhotoVerificationRulesSchema,
  PROVIDER_DECISION_STATUSES,
  StartIdVerificationSchema,
  verificationStartDecision,
  type PhotoVerificationRules,
  type VerificationHistoryEntry,
} from '../src/index.js';

const on: PhotoVerificationRules = {
  autoApproveAt: 0.9,
  autoRejectBelow: 0.4,
  underageBelowYears: 18,
};
const face = (similarity: number, extra: { faces?: number; age?: number | null } = {}) =>
  ({
    available: true,
    similarity,
    faces: extra.faces ?? 1,
    estimatedAgeYears: extra.age === undefined ? 30 : extra.age,
  }) as const;

describe('photoCompareDecision', () => {
  it('sends everything to a person with the shipped rules — no threshold is guessed', () => {
    for (const similarity of [0, 0.2, 0.5, 0.99, 1]) {
      expect(photoCompareDecision(face(similarity), DEFAULT_PHOTO_VERIFICATION_RULES).outcome).toBe(
        'review',
      );
    }
    expect(photoCompareDecision(face(0.9, { faces: 0 }), DEFAULT_PHOTO_VERIFICATION_RULES)).toEqual(
      {
        outcome: 'review',
        rejectionCode: null,
        underage: false,
        reasons: ['no_face'],
      },
    );
  });

  it('reviews when the provider could not compare', () => {
    expect(photoCompareDecision({ available: false }, on)).toMatchObject({
      outcome: 'review',
      reasons: ['compare_unavailable'],
    });
  });

  it.each([
    [0.95, 'approve', null],
    [0.9, 'approve', null],
    [0.89, 'review', null],
    [0.4, 'review', null],
    [0.39, 'reject', 'face_mismatch'],
  ] as const)('similarity %s → %s', (similarity, outcome, code) => {
    const decision = photoCompareDecision(face(similarity), on);
    expect(decision.outcome).toBe(outcome);
    expect(decision.rejectionCode).toBe(code);
  });

  it('rejects no face and several faces only where automatic rejection is on', () => {
    expect(photoCompareDecision(face(0.99, { faces: 0 }), on).rejectionCode).toBe('no_face');
    expect(photoCompareDecision(face(0.99, { faces: 2 }), on).rejectionCode).toBe('multiple_faces');
    expect(
      photoCompareDecision(face(0.99, { faces: 2 }), { ...on, autoRejectBelow: null }).outcome,
    ).toBe('review');
  });

  it('never approves an under-age estimate, whatever the similarity, and flags it', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.integer({ min: 0, max: 17 }),
        (s, age) => {
          const decision = photoCompareDecision(face(s, { age }), on);
          expect(decision.outcome).toBe('review');
          expect(decision.underage).toBe(true);
        },
      ),
    );
    expect(photoCompareDecision(face(0.99, { age: 18 }), on).underage).toBe(false);
    expect(photoCompareDecision(face(0.99, { age: null }), on).outcome).toBe('approve');
  });
});

describe('ageOn', () => {
  it('counts a birthday in UTC, the day before and the day of', () => {
    expect(ageOn('2008-09-18', new Date('2026-09-17T23:59:59Z'))).toBe(17);
    expect(ageOn('2008-09-18', new Date('2026-09-18T00:00:00Z'))).toBe(18);
    expect(ageOn('2008-02-29', new Date('2026-02-28T12:00:00Z'))).toBe(17);
    expect(ageOn('2008-02-29', new Date('2026-03-01T00:00:00Z'))).toBe(18);
  });
});

describe('idDecisionFromProvider', () => {
  const now = new Date('2026-09-18T12:00:00Z');
  const rules = { underageBelowYears: 18 };

  it.each([
    ['approved', 'approved', null],
    ['declined', 'rejected', 'provider_declined'],
    ['resubmission_requested', 'resubmit', 'poor_quality'],
    ['review', 'review', null],
    ['expired', 'expired', null],
    ['abandoned', 'expired', null],
  ] as const)('%s → %s', (provider, status, code) => {
    expect(idDecisionFromProvider(provider, '1990-01-01', now, rules)).toEqual({
      status,
      rejectionCode: code,
      underage: false,
    });
  });

  it('rejects an under-age document whatever the provider decided', () => {
    for (const status of PROVIDER_DECISION_STATUSES) {
      expect(idDecisionFromProvider(status, '2010-05-05', now, rules)).toEqual({
        status: 'rejected',
        rejectionCode: 'underage',
        underage: true,
      });
    }
  });

  it('ignores a missing or malformed birthday rather than guessing an age', () => {
    expect(idDecisionFromProvider('approved', null, now, rules).status).toBe('approved');
    expect(idDecisionFromProvider('approved', '18/09/2010', now, rules).status).toBe('approved');
  });
});

describe('verificationStartDecision', () => {
  const now = new Date('2026-09-18T12:00:00Z');
  const rules = { maxAttempts: 3, windowDays: 30 };
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const entry = (status: VerificationHistoryEntry['status'], days: number) => ({
    status,
    createdAt: daysAgo(days),
  });

  it('allows a first attempt with every retry left', () => {
    expect(verificationStartDecision([], rules, now)).toEqual({ allowed: true, remaining: 3 });
  });

  it('refuses a second open attempt and an account already verified', () => {
    expect(verificationStartDecision([entry('review', 1)], rules, now)).toMatchObject({
      allowed: false,
      reason: 'in_progress',
    });
    expect(verificationStartDecision([entry('approved', 90)], rules, now)).toMatchObject({
      allowed: false,
      reason: 'already_verified',
    });
  });

  it('counts failures inside the window only, and never a revocation', () => {
    const history = [
      entry('rejected', 1),
      entry('resubmit', 2),
      entry('expired', 40),
      entry('revoked', 3),
    ];
    expect(verificationStartDecision(history, rules, now)).toEqual({ allowed: true, remaining: 1 });
  });

  it('says when the oldest counted failure leaves the window', () => {
    const history = [entry('rejected', 1), entry('rejected', 5), entry('expired', 10)];
    const decision = verificationStartDecision(history, rules, now);
    expect(decision).toEqual({
      allowed: false,
      reason: 'retry_limit',
      retryAt: new Date(daysAgo(10).getTime() + 30 * 86_400_000),
    });
  });
});

describe('config rows and wire shapes', () => {
  it('catalogues the rules with null thresholds and the feature map’s document list', () => {
    expect(configKey('verification.photo_rules')?.default).toEqual(
      DEFAULT_PHOTO_VERIFICATION_RULES,
    );
    expect(configKey('verification.id_accepted_documents')?.default).toEqual([
      'PASSPORT',
      'DRIVERS_LICENSE',
      'RESIDENCE_PERMIT',
    ]);
    expect(configKey('verification.id_provider')?.default).toBe('none');
  });

  it('refuses an auto-reject threshold at or above the auto-approve one', () => {
    expect(
      PhotoVerificationRulesSchema.safeParse({
        autoApproveAt: 0.5,
        autoRejectBelow: 0.5,
        underageBelowYears: 18,
      }).success,
    ).toBe(false);
  });

  it('never lets verification selfies become public media', () => {
    const schema = configKey('media.public_owner_types')?.schema;
    expect(schema?.safeParse(['business', 'verification']).success).toBe(false);
    expect(schema?.safeParse(['business']).success).toBe(true);
  });

  it('requires a rejection code and a reason to reject', () => {
    const reason = 'Face does not match the profile photos.';
    expect(PersonVerificationDecisionSchema.safeParse({ decision: 'reject', reason }).success).toBe(
      false,
    );
    expect(
      PersonVerificationDecisionSchema.safeParse({
        decision: 'reject',
        rejectionCode: 'face_mismatch',
        reason,
      }).success,
    ).toBe(true);
    expect(
      PersonVerificationDecisionSchema.safeParse({ decision: 'approve', reason: 'ok' }).success,
    ).toBe(false);
  });

  it('accepts only the provider’s document vocabulary', () => {
    expect(StartIdVerificationSchema.safeParse({ documentType: 'PASSPORT' }).success).toBe(true);
    expect(StartIdVerificationSchema.safeParse({ documentType: 'passport' }).success).toBe(false);
  });

  it('keeps the summary strict', () => {
    const kind = {
      available: true,
      verified: false,
      latest: null,
      canStart: true,
      blockedReason: null,
      retryAt: null,
    };
    const summary = {
      photo: { ...kind, requiredForDateMode: true },
      id: { ...kind, acceptedDocuments: ['PASSPORT'] },
    };
    expect(MyVerificationSchema.safeParse(summary).success).toBe(true);
    expect(MyVerificationSchema.safeParse({ ...summary, dateOfBirth: '1990-01-01' }).success).toBe(
      false,
    );
  });
});

describe('the review console wire shapes (P74)', () => {
  const attempt = {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    userId: 'aaaaaaaa-0000-4000-8000-000000000002',
    kind: 'photo',
    status: 'review',
    provider: 'none',
    compareScore: 0.62,
    underageSuspected: true,
    signals: ['age_estimate'],
    documentType: null,
    documentCountry: null,
    rejectionCode: null,
    note: null,
    decidedBy: null,
    decidedAt: null,
    caseId: null,
    createdAt: '2026-09-18T10:00:00.000Z',
    updatedAt: '2026-09-18T10:00:00.000Z',
  };

  it('parses a queue page with open counts per status, and refuses a status it does not know', () => {
    expect(
      AdminPersonVerificationPageSchema.safeParse({
        items: [attempt],
        total: 1,
        open: { review: 1, processing: 2 },
      }).success,
    ).toBe(true);
    expect(
      AdminPersonVerificationPageSchema.safeParse({ items: [], total: 0, open: { waiting: 1 } })
        .success,
    ).toBe(false);
  });

  it('parses an account history and refuses an extra field', () => {
    expect(AdminUserVerificationsSchema.safeParse({ items: [attempt] }).success).toBe(true);
    expect(AdminUserVerificationsSchema.safeParse({ items: [], total: 0 }).success).toBe(false);
  });
});
