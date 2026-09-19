/**
 * Person verification (`VER-1`; P70) at its edges — the companion to
 * `person-verification.test.ts`.
 *
 * What a person is told (the summary's `retryAt`, the rejection notice's
 * "try again in N days"), what a vendor or a store failing does to an attempt
 * (a provider that cannot open a session costs no retry; a store error that is
 * not the open-attempt index is not disguised as one), what the compare job
 * does with a score it cannot trust, and what the console is shown for an
 * attempt with evidence missing.
 */

import { describe, expect, it, vi } from 'vitest';

import { FakeConfig } from '../identity/support/fakes.js';
import { OpenAttemptExistsError } from '../../../src/modules/trust/verification/person-verification.store.js';
import { flagContextOf } from '../../../src/modules/trust/verification/person-verification.service.js';
import { IdProviderError } from '../../../src/modules/trust/verification/providers/id-verification.js';
import { VerificationRefusedError } from '../../../src/modules/trust/verification/verification-errors.js';
import {
  actor,
  buildVerification,
  PHOTO_1,
  REVIEWER,
  SELFIE,
  USER,
} from './verification-support.js';

const DAY_MS = 86_400_000;

async function refusal(work: Promise<unknown>): Promise<VerificationRefusedError> {
  const error = await work.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(VerificationRefusedError);
  return error as VerificationRefusedError;
}

const adapter = {
  name: 'veriff' as const,
  configured: () => true,
  createSession: vi.fn(async (request: { vendorData: string }) => ({
    sessionId: `session-for-${request.vendorData}`,
    url: 'https://alchemy.veriff.com/v/abc',
  })),
  verifyWebhook: () => true,
  parseDecision: () => null,
};

describe('the flag context', () => {
  it('names only what the entitlement context knows', () => {
    expect(flagContextOf({ userId: USER, entitlement: { userId: USER } })).toEqual({
      userId: USER,
    });
    expect(
      flagContextOf({
        userId: USER,
        entitlement: { userId: USER, audience: 'consumer', country: 'DE', city: 'Berlin' },
      }),
    ).toEqual({ userId: USER, userType: 'consumer', country: 'DE', city: 'Berlin' });
  });
});

describe('the summary', () => {
  it('says when the retry window reopens, and offers ID once a provider is usable', async () => {
    const { service, store } = buildVerification({
      adapter,
      config: new FakeConfig().set('verification.retry_rules', { maxAttempts: 1, windowDays: 10 }),
    });
    const now = new Date('2026-09-17T12:00:00.000Z');
    const failedAt = new Date(now.getTime() - 2 * DAY_MS);
    store.seed({ kind: 'photo', status: 'rejected', createdAt: failedAt });

    const summary = await service.summary(actor(), now);

    expect(summary.photo).toMatchObject({
      canStart: false,
      blockedReason: 'retry_limit',
      retryAt: new Date(failedAt.getTime() + 10 * DAY_MS).toISOString(),
    });
    expect(summary.id).toMatchObject({
      available: true,
      canStart: true,
      blockedReason: null,
      retryAt: null,
      latest: null,
    });
  });

  it('reports a badge granted by hand as already verified, with nothing to start', async () => {
    const { service } = buildVerification({ heldBadges: new Set(['photo_verified']) });
    const summary = await service.summary(actor());

    expect(summary.photo).toMatchObject({
      verified: true,
      canStart: false,
      blockedReason: 'already_verified',
      latest: null,
    });
  });
});

describe('starting', () => {
  it('does not disguise a store failure as an attempt in progress', async () => {
    const { service, store } = buildVerification();
    store.insert = async () => {
      throw new Error('deadlock detected');
    };
    await expect(service.startPhoto(actor(), SELFIE)).rejects.toThrow('deadlock detected');
  });

  it('refuses a selfie while an earlier attempt waits for a reviewer', async () => {
    const { service, store } = buildVerification();
    store.seed({ kind: 'photo', status: 'review' });
    expect((await refusal(service.startPhoto(actor(), SELFIE))).reason).toBe('in_progress');
  });

  it('loses a concurrent selfie start on the open-attempt index as in progress', async () => {
    const { service, store, queues } = buildVerification();
    store.insert = async () => {
      throw new OpenAttemptExistsError();
    };
    expect((await refusal(service.startPhoto(actor(), SELFIE))).reason).toBe('in_progress');
    expect(queues.add).not.toHaveBeenCalled();
  });

  it('opens an ID session with no country when the request carried none', async () => {
    adapter.createSession.mockClear();
    const { service, funnel } = buildVerification({ adapter });

    const session = await service.startId(actor(), 'PASSPORT');

    expect(adapter.createSession).toHaveBeenCalledWith({
      vendorData: session.attemptId,
      documentType: 'PASSPORT',
      country: null,
    });
    expect(funnel.record).toHaveBeenCalledWith('id_verification_started', {
      entityType: 'person_verification',
      entityId: session.attemptId,
      region: null,
    });
  });

  it.each([
    ['an HTTP refusal', new IdProviderError(503)],
    ['a thrown non-error', 'socket hang up'],
  ])('answers unavailable, costing no retry, for %s from the provider', async (_label, thrown) => {
    const failing = { ...adapter, createSession: () => Promise.reject(thrown) };
    const { service, store } = buildVerification({ adapter: failing });

    expect((await refusal(service.startId(actor('DE'), 'PASSPORT'))).reason).toBe('unavailable');
    expect(store.rows).toHaveLength(0);
  });

  it('loses a concurrent ID start on the open-attempt index as in progress', async () => {
    const { service, store } = buildVerification({ adapter });
    store.insert = async () => {
      throw new OpenAttemptExistsError();
    };
    expect((await refusal(service.startId(actor('DE'), 'PASSPORT'))).reason).toBe('in_progress');
  });

  it('rethrows any other store failure on an ID start', async () => {
    const { service, store } = buildVerification({ adapter });
    store.insert = async () => {
      throw new Error('disk full');
    };
    await expect(service.startId(actor('DE'), 'PASSPORT')).rejects.toThrow('disk full');
  });
});

describe('the compare job', () => {
  it('is stale when the attempt vanished between the compare and the lock', async () => {
    const { service, store, badges } = buildVerification({
      compare: { available: true, similarity: 0.99, faces: 1, estimatedAgeYears: 30 },
    });
    const row = store.seed({ kind: 'photo', status: 'processing' });
    store.lockById = async () => null;

    expect(await service.compare({ attemptId: row.id, country: null })).toBe('stale');
    expect(badges.setVerified).not.toHaveBeenCalled();
  });

  it('rejects below an administrator’s floor, and tells the person when they can retry', async () => {
    const now = new Date('2026-09-17T12:00:00.000Z');
    const { service, store, notifications } = buildVerification({
      compare: { available: true, similarity: 0.1, faces: 1, estimatedAgeYears: 30 },
      config: new FakeConfig()
        .set('verification.photo_rules', {
          autoApproveAt: 0.9,
          autoRejectBelow: 0.3,
          underageBelowYears: 18,
        })
        .set('verification.retry_rules', { maxAttempts: 1, windowDays: 30 }),
    });
    const row = store.seed({ kind: 'photo', status: 'processing', createdAt: now });

    expect(await service.compare({ attemptId: row.id, country: 'DE' }, now)).toBe('rejected');
    expect(store.rows[0]).toMatchObject({
      status: 'rejected',
      rejectionCode: 'face_mismatch',
      compareScore: 0.1,
    });
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'dating.verification_rejected',
        variables: expect.objectContaining({ retryText: 'You can try again in 30 days.' }),
      }),
    );
  });

  it('says "1 day", singular, when the window reopens within a day', async () => {
    const now = new Date('2026-09-17T12:00:00.000Z');
    const { service, store, notifications } = buildVerification({
      compare: { available: true, similarity: 0.1, faces: 1, estimatedAgeYears: null },
      config: new FakeConfig()
        .set('verification.photo_rules', {
          autoApproveAt: null,
          autoRejectBelow: 0.3,
          underageBelowYears: 18,
        })
        .set('verification.retry_rules', { maxAttempts: 1, windowDays: 1 }),
    });
    const row = store.seed({
      kind: 'photo',
      status: 'processing',
      createdAt: new Date(now.getTime() - 12 * 3_600_000),
    });

    await service.compare({ attemptId: row.id, country: null }, now);

    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({ retryText: 'You can try again in 1 day.' }),
      }),
    );
  });

  it('stores a score the vendor could not state as zero, never NaN', async () => {
    const { service, store } = buildVerification({
      compare: { available: true, similarity: Number.NaN, faces: 1, estimatedAgeYears: null },
    });
    const row = store.seed({ kind: 'photo', status: 'processing' });

    expect(await service.compare({ attemptId: row.id, country: null })).toBe('review');
    expect(store.rows[0]?.compareScore).toBe(0);
  });

  it('clamps a score outside 0..1 into it', async () => {
    const { service, store } = buildVerification({
      compare: { available: true, similarity: 1.7, faces: 1, estimatedAgeYears: null },
    });
    const row = store.seed({ kind: 'photo', status: 'processing' });

    await service.compare({ attemptId: row.id, country: null });
    expect(store.rows[0]?.compareScore).toBe(1);
  });
});

describe('a reviewer’s rejection notice', () => {
  it('says "try again now" while retries remain', async () => {
    const { service, store, notifications } = buildVerification();
    const row = store.seed({ kind: 'photo', status: 'review' });

    await service.decide(REVIEWER, row.id, {
      decision: 'reject',
      rejectionCode: 'no_face',
      reason: 'No face in the frame.',
    });

    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({ retryText: 'You can try again now.' }),
      }),
    );
  });

  it('makes no promise when another attempt is already open', async () => {
    const { service, store, notifications } = buildVerification();
    const row = store.seed({ kind: 'photo', status: 'review' });
    const decide = service.decide(REVIEWER, row.id, {
      decision: 'reject',
      rejectionCode: 'no_face',
      reason: 'No face in the frame.',
    });
    // Another attempt opened before the notice was composed.
    store.seed({ kind: 'photo', status: 'processing' });
    await decide;

    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({
          retryText: 'You cannot start another attempt right now.',
        }),
      }),
    );
  });

  it('refuses a decision on an attempt that does not exist', async () => {
    const { service } = buildVerification();
    const refused = await refusal(
      service.decide(REVIEWER, 'aaaaaaaa-0000-4000-8000-ffffffffffff', {
        decision: 'approve',
        reason: 'Looks right.',
      }),
    );
    expect(refused.reason).toBe('not_found');
  });

  it('logs a failing follow-up and still runs the next one', async () => {
    const { service, store, badges, notifications } = buildVerification();
    badges.setVerified.mockRejectedValueOnce('badge store down');
    const row = store.seed({ kind: 'photo', status: 'review' });

    await service.decide(REVIEWER, row.id, { decision: 'approve', reason: 'Matches.' });

    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({ templateKey: 'dating.verification_approved' }),
    );
  });
});

describe('a provider decision', () => {
  it('keeps the document type the person chose when the provider does not state one', async () => {
    const { service, store } = buildVerification();
    store.seed({
      kind: 'id',
      status: 'provider_pending',
      providerSessionId: 'session-y',
      documentType: 'DRIVERS_LICENSE',
    });

    expect(
      await service.providerDecision('veriff', {
        sessionId: 'session-y',
        status: 'resubmission_requested',
        dateOfBirth: null,
        documentType: null,
        documentCountry: null,
      }),
    ).toBe('resubmit');
    expect(store.rows[0]).toMatchObject({
      status: 'resubmit',
      documentType: 'DRIVERS_LICENSE',
      rejectionCode: 'poor_quality',
    });
  });
});

describe('the console’s evidence', () => {
  it('refuses an attempt that does not exist', async () => {
    const { service } = buildVerification();
    expect((await refusal(service.detail('aaaaaaaa-0000-4000-8000-eeeeeeeeeeee'))).reason).toBe(
      'not_found',
    );
  });

  it('shows no selfie for an ID attempt, and leaves out a photo it could not sign', async () => {
    const { service, store, media } = buildVerification();
    const row = store.seed({ kind: 'id', status: 'review' });
    media.reviewUrls.mockResolvedValueOnce(new Map());

    const detail = await service.detail(row.id);

    expect(media.reviewUrls).toHaveBeenCalledWith([PHOTO_1]);
    expect(detail.selfieUrl).toBeNull();
    expect(detail.profilePhotos).toEqual([]);
  });

  it('answers null for a selfie whose signed URL could not be issued', async () => {
    const { service, store, media } = buildVerification();
    const row = store.seed({ kind: 'photo', status: 'review' });
    media.reviewUrls.mockResolvedValueOnce(new Map([[PHOTO_1, 'https://signed/p']]));

    const detail = await service.detail(row.id);

    expect(media.reviewUrls).toHaveBeenCalledWith([SELFIE, PHOTO_1]);
    expect(detail.selfieUrl).toBeNull();
    expect(detail.profilePhotos).toEqual([{ mediaId: PHOTO_1, url: 'https://signed/p' }]);
  });
});
