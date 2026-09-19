/**
 * Person verification (`VER-1`; P70 · TASK-070; ADR-078) — the review queue
 * and everything that feeds it, over an in-memory store that keeps the
 * migration's "one open attempt per account and kind".
 *
 * The acceptance line is "review-queue tests": a selfie lands in the queue
 * when nothing may decide it automatically, a reviewer's decision sets the
 * badge and tells the person (after the decision), a second decision on the
 * same attempt is refused, retries are counted, an under-age signal is a case,
 * and a risk-triggered re-verification takes the badge back.
 */

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PERSON_VERIFICATION_STATUSES } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { FakeConfig } from '../identity/support/fakes.js';
import { queueStatuses } from '../../../src/modules/trust/verification/admin-verification.controller.js';
import { AdminVerificationQueueQueryDto } from '../../../src/modules/trust/verification/dto/verification.dto.js';
import { VerificationRefusedError } from '../../../src/modules/trust/verification/verification-errors.js';
import {
  actor,
  buildVerification,
  OTHER,
  PHOTO_1,
  REVIEWER,
  SELFIE,
  USER,
} from './verification-support.js';

const reason = 'Face matches the three profile photos.';

/** A provider's decision webhook, reduced as `parseDecision` reduces it. */
const decision = (status: 'approved' | 'declined' | 'review', dateOfBirth = '1990-04-01') => ({
  sessionId: 'session-x',
  status,
  dateOfBirth,
  documentType: 'PASSPORT' as const,
  documentCountry: 'DE',
});

async function refusal(work: Promise<unknown>): Promise<VerificationRefusedError> {
  const error = await work.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(VerificationRefusedError);
  return error as VerificationRefusedError;
}

describe('starting a selfie verification', () => {
  it('opens a processing attempt and enqueues its compare once, keyed by the attempt', async () => {
    const { service, queues, funnel } = buildVerification();
    const attempt = await service.startPhoto(actor('DE'), SELFIE);

    expect(attempt).toMatchObject({ kind: 'photo', status: 'processing', rejectionCode: null });
    // P75: the dating funnel's verification rate starts here.
    expect(funnel.record).toHaveBeenCalledWith('photo_verification_started', {
      entityType: 'person_verification',
      entityId: attempt.id,
      region: 'DE',
    });
    expect(queues.add).toHaveBeenCalledWith(
      'verification',
      'photo-compare',
      { attemptId: attempt.id, country: 'DE' },
      { idempotencyKey: `photo-compare:${attempt.id}` },
    );
  });

  it('is behind the photo_verification flag (country availability)', async () => {
    const { service } = buildVerification({ flags: { photo_verification: false } });
    expect((await refusal(service.startPhoto(actor('DE'), SELFIE))).reason).toBe('flag');
  });

  it.each([
    [
      'somebody else’s selfie',
      { ownerType: 'verification', ownerId: OTHER, kind: 'image', status: 'approved' },
    ],
    ['a profile photo', { ownerType: 'profile', ownerId: USER, kind: 'image', status: 'approved' }],
    [
      'a rejected upload',
      { ownerType: 'verification', ownerId: USER, kind: 'image', status: 'rejected' },
    ],
    ['a video', { ownerType: 'verification', ownerId: USER, kind: 'video', status: 'approved' }],
    ['nothing at all', null],
  ] as const)('refuses %s as the selfie', async (_label, selfie) => {
    const { service, store } = buildVerification({ selfie });
    expect((await refusal(service.startPhoto(actor(), SELFIE))).reason).toBe('invalid_selfie');
    expect(store.rows).toHaveLength(0);
  });

  it('refuses a second attempt while one is open', async () => {
    const { service } = buildVerification();
    await service.startPhoto(actor(), SELFIE);
    expect((await refusal(service.startPhoto(actor(), SELFIE))).reason).toBe('in_progress');
  });

  it('counts failures against verification.retry_rules and says when the window reopens', async () => {
    const { service, store } = buildVerification({
      config: new FakeConfig().set('verification.retry_rules', { maxAttempts: 2, windowDays: 30 }),
    });
    const earlier = new Date(Date.now() - 5 * 86_400_000);
    store.seed({
      kind: 'photo',
      status: 'rejected',
      createdAt: earlier,
      rejectionCode: 'face_mismatch',
    });
    store.seed({ kind: 'photo', status: 'rejected', rejectionCode: 'no_face' });

    const refused = await refusal(service.startPhoto(actor(), SELFIE));
    expect(refused.reason).toBe('retry_limit');
    expect(refused.details.retryAt).toBe(
      new Date(earlier.getTime() + 30 * 86_400_000).toISOString(),
    );
  });

  it('refuses an account whose badge an administrator granted by hand', async () => {
    const { service } = buildVerification({ heldBadges: new Set(['photo_verified']) });
    expect((await refusal(service.startPhoto(actor(), SELFIE))).reason).toBe('already_verified');
  });

  it('sends the attempt to a person when the queue cannot take the compare', async () => {
    const { service, store } = buildVerification({ queueFails: true });
    const attempt = await service.startPhoto(actor(), SELFIE);
    expect(attempt.status).toBe('review');
    expect(store.rows[0]?.signals).toEqual(['compare_unavailable']);
  });
});

describe('the compare job', () => {
  it('queues every selfie for a person with the shipped rules (no vendor, no thresholds)', async () => {
    const { service, store, badges, notifications } = buildVerification();
    const attempt = await service.startPhoto(actor(), SELFIE);

    expect(await service.compare({ attemptId: attempt.id, country: null })).toBe('review');
    expect(store.rows[0]).toMatchObject({
      status: 'review',
      compareScore: null,
      signals: ['compare_unavailable'],
      decidedAt: null,
    });
    expect(badges.setVerified).not.toHaveBeenCalled();
    expect(notifications.trigger).not.toHaveBeenCalled();
  });

  it('approves automatically only above an administrator’s threshold, then sets the badge and tells the person', async () => {
    const config = new FakeConfig().set('verification.photo_rules', {
      autoApproveAt: 0.9,
      autoRejectBelow: 0.3,
      underageBelowYears: 18,
    });
    const { service, store, badges, notifications } = buildVerification({
      config,
      compare: { available: true, similarity: 0.97, faces: 1, estimatedAgeYears: 31 },
    });
    const attempt = await service.startPhoto(actor(), SELFIE);

    expect(await service.compare({ attemptId: attempt.id, country: null })).toBe('approved');
    expect(store.rows[0]).toMatchObject({
      status: 'approved',
      compareScore: 0.97,
      decidedBy: null,
    });
    expect(badges.setVerified).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER,
        badgeKey: 'photo_verified',
        verified: true,
        actorId: null,
      }),
    );
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'dating.verification_approved',
        recipients: [{ userId: USER }],
        variables: { kindLabel: 'photo' },
      }),
    );
  });

  it('routes an under-age estimate to a person and files a Trust & Safety case, whatever the score', async () => {
    const config = new FakeConfig().set('verification.photo_rules', {
      autoApproveAt: 0.9,
      autoRejectBelow: 0.3,
      underageBelowYears: 18,
    });
    const { service, store, detections, badges } = buildVerification({
      config,
      compare: { available: true, similarity: 0.99, faces: 1, estimatedAgeYears: 15 },
    });
    const attempt = await service.startPhoto(actor(), SELFIE);

    expect(await service.compare({ attemptId: attempt.id, country: null })).toBe('review');
    expect(badges.setVerified).not.toHaveBeenCalled();
    expect(detections.open).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'user',
        entityId: USER,
        reason: 'underage',
        detector: 'verification.age_estimate',
      }),
    );
    expect(store.rows[0]).toMatchObject({ underageSuspected: true, caseId: expect.any(String) });
  });

  it('is stale once the attempt has left processing (a redelivered job)', async () => {
    const { service } = buildVerification();
    const attempt = await service.startPhoto(actor(), SELFIE);
    await service.compare({ attemptId: attempt.id, country: null });
    expect(await service.compare({ attemptId: attempt.id, country: null })).toBe('stale');
  });
});

/** A queue query string through the DTO, as the global `ValidationPipe` sees it. */
async function parseQueueQuery(value: string) {
  const dto = plainToInstance(AdminVerificationQueueQueryDto, { underage: value });
  return { dto, errors: await validate(dto) };
}

describe('the review queue', () => {
  it('lists what waits for a person, oldest first', async () => {
    const { store } = buildVerification();
    const older = store.seed({
      kind: 'photo',
      status: 'review',
      createdAt: new Date(Date.now() - 60_000),
    });
    store.seed({ kind: 'photo', status: 'approved' });
    const newer = store.seed({ kind: 'id', status: 'review', userId: OTHER });

    const page = await store.queue({ statuses: ['review'], limit: 10, offset: 0 });
    expect(page.items.map((row) => row.id)).toEqual([older.id, newer.id]);
    expect(await store.openCounts()).toEqual({ review: 2 });
  });

  it('lists the under-age escalations in every status, unless a status narrows them (P74)', async () => {
    const { store } = buildVerification();
    const waiting = store.seed({ kind: 'photo', status: 'review', underageSuspected: true });
    const rejected = store.seed({
      kind: 'id',
      status: 'rejected',
      underageSuspected: true,
      userId: OTHER,
      rejectionCode: 'underage',
    });
    store.seed({ kind: 'photo', status: 'review', userId: OTHER });

    const all = await store.queue({
      statuses: queueStatuses({ underage: true }),
      underage: true,
      limit: 10,
      offset: 0,
    });
    expect(all.items.map((row) => row.id).toSorted()).toEqual([waiting.id, rejected.id].toSorted());

    const narrowed = await store.queue({
      statuses: queueStatuses({ underage: true, status: 'review' }),
      underage: true,
      limit: 10,
      offset: 0,
    });
    expect(narrowed.items.map((row) => row.id)).toEqual([waiting.id]);
  });

  it('defaults a queue read to review, and an escalations read to every status', () => {
    expect(queueStatuses({})).toEqual(['review']);
    expect(queueStatuses({ status: 'approved' })).toEqual(['approved']);
    expect(queueStatuses({ underage: false })).toEqual(['review']);
    expect(queueStatuses({ underage: true })).toEqual(PERSON_VERIFICATION_STATUSES);
  });

  it('reads `underage` off a query string as a boolean, and refuses anything else', async () => {
    expect((await parseQueueQuery('true')).dto.underage).toBe(true);
    expect((await parseQueueQuery('false')).dto.underage).toBe(false);
    expect((await parseQueueQuery('yes')).errors.map((error) => error.property)).toEqual([
      'underage',
    ]);
  });

  it('approves: the badge, the notice and an audit row carrying the reason', async () => {
    const { service, store, badges, notifications, audit, funnel } = buildVerification();
    const waiting = store.seed({ kind: 'photo', status: 'review' });

    const decided = await service.decide(REVIEWER, waiting.id, { decision: 'approve', reason });
    expect(funnel.record).toHaveBeenCalledWith('photo_verification_approved', {
      entityType: 'person_verification',
      entityId: waiting.id,
    });

    expect(decided).toMatchObject({ status: 'approved', decidedBy: REVIEWER, note: reason });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: REVIEWER,
        action: 'verification.decide',
        entityType: 'person_verification',
        entityId: waiting.id,
        before: { status: 'review' },
        after: expect.objectContaining({ status: 'approved', reason }),
      }),
      expect.anything(),
    );
    expect(badges.setVerified).toHaveBeenCalledWith(
      expect.objectContaining({ badgeKey: 'photo_verified', verified: true, actorId: REVIEWER }),
    );
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'dating.verification_approved',
        idempotencyKey: `verification:${waiting.id}:approved`,
      }),
    );
  });

  it('rejects with a code, and the notice says why and whether to try again', async () => {
    const { service, store, badges, notifications, funnel } = buildVerification();
    const waiting = store.seed({ kind: 'photo', status: 'review' });

    await service.decide(REVIEWER, waiting.id, {
      decision: 'reject',
      rejectionCode: 'face_mismatch',
      reason: 'The selfie is of a different person.',
    });

    expect(store.rows[0]).toMatchObject({ status: 'rejected', rejectionCode: 'face_mismatch' });
    expect(badges.setVerified).not.toHaveBeenCalled();
    expect(funnel.record).toHaveBeenCalledWith('photo_verification_rejected', {
      entityType: 'person_verification',
      entityId: waiting.id,
    });
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'dating.verification_rejected',
        variables: {
          kindLabel: 'photo',
          reasonText: 'The selfie did not match the photos on your profile.',
          retryText: 'You can try again now.',
        },
      }),
    );
  });

  it('refuses a second decision on the same attempt, and a decision on one not waiting', async () => {
    const { service, store } = buildVerification();
    const waiting = store.seed({ kind: 'photo', status: 'review' });
    await service.decide(REVIEWER, waiting.id, { decision: 'approve', reason });

    const second = await refusal(
      service.decide(REVIEWER, waiting.id, { decision: 'reject', rejectionCode: 'other', reason }),
    );
    expect(second.reason).toBe('not_in_review');
    expect(second.details).toEqual({ status: 'approved' });

    const processing = store.seed({ kind: 'photo', status: 'processing', userId: OTHER });
    expect(
      (await refusal(service.decide(REVIEWER, processing.id, { decision: 'approve', reason })))
        .reason,
    ).toBe('not_in_review');
    expect(
      (await refusal(service.decide(REVIEWER, SELFIE, { decision: 'approve', reason }))).reason,
    ).toBe('not_found');
  });

  it('shows the reviewer the selfie and the profile’s photos through signed URLs', async () => {
    const { service, store } = buildVerification();
    const waiting = store.seed({ kind: 'photo', status: 'review' });
    const detail = await service.detail(waiting.id);
    expect(detail.selfieUrl).toBe(`https://signed/${SELFIE}`);
    expect(detail.profilePhotos).toEqual([{ mediaId: PHOTO_1, url: `https://signed/${PHOTO_1}` }]);
  });
});

describe('risk-triggered re-verification', () => {
  it('revokes the approved attempt and the badge, tells the person, and costs no retry', async () => {
    const { service, store, badges, notifications, audit } = buildVerification({
      heldBadges: new Set(['photo_verified']),
      config: new FakeConfig().set('verification.retry_rules', { maxAttempts: 1, windowDays: 30 }),
    });
    const approved = store.seed({ kind: 'photo', status: 'approved' });

    await service.reverify(REVIEWER, USER, 'photo', 'Reported as a stolen photo set.');

    expect(store.rows[0]).toMatchObject({
      id: approved.id,
      status: 'revoked',
      revokedBy: REVIEWER,
    });
    expect(badges.setVerified).toHaveBeenCalledWith(
      expect.objectContaining({ badgeKey: 'photo_verified', verified: false }),
    );
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({ templateKey: 'dating.reverify_required' }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'verification.reverify' }),
      expect.anything(),
    );
    // The revocation is not a failure: with one retry allowed, a new attempt may start.
    await expect(service.startPhoto(actor(), SELFIE)).resolves.toMatchObject({
      status: 'processing',
    });
  });

  it('takes off a badge an administrator granted with no attempt behind it', async () => {
    const { service, badges } = buildVerification({ heldBadges: new Set(['id_verified']) });
    await service.reverify(REVIEWER, USER, 'id', 'The document was reported as forged.');
    expect(badges.setVerified).toHaveBeenCalledWith(
      expect.objectContaining({ badgeKey: 'id_verified', verified: false }),
    );
  });

  it('refuses an account with nothing to take back', async () => {
    const { service } = buildVerification();
    expect((await refusal(service.reverify(REVIEWER, USER, 'photo', reason))).reason).toBe(
      'not_verified',
    );
  });
});

describe('the ID provider path', () => {
  const adapter = {
    name: 'veriff' as const,
    configured: () => true,
    createSession: async (request: { vendorData: string }) => ({
      sessionId: `session-for-${request.vendorData}`,
      url: 'https://alchemy.veriff.com/v/abc',
    }),
    verifyWebhook: () => true,
    parseDecision: () => null,
  };

  it('is unavailable with no usable provider', async () => {
    const { service } = buildVerification({ adapter: null });
    expect((await refusal(service.startId(actor('DE'), 'PASSPORT'))).reason).toBe('unavailable');
  });

  it('refuses a document the region does not accept, before any provider call', async () => {
    const { service, store } = buildVerification({ adapter });
    const refused = await refusal(service.startId(actor('DE'), 'ID_CARD'));
    expect(refused.reason).toBe('document_not_accepted');
    expect(refused.details.acceptedDocuments).toEqual([
      'PASSPORT',
      'DRIVERS_LICENSE',
      'RESIDENCE_PERMIT',
    ]);
    expect(store.rows).toHaveLength(0);
  });

  it('opens a session and records the attempt under the provider’s session id', async () => {
    const { service, store } = buildVerification({ adapter });
    const session = await service.startId(actor('DE'), 'PASSPORT');
    expect(session.url).toBe('https://alchemy.veriff.com/v/abc');
    expect(store.rows[0]).toMatchObject({
      id: session.attemptId,
      kind: 'id',
      status: 'provider_pending',
      providerSessionId: `session-for-${session.attemptId}`,
      documentType: 'PASSPORT',
    });
  });

  it('costs no retry when the provider refuses', async () => {
    const failing = { ...adapter, createSession: async () => Promise.reject(new Error('503')) };
    const { service, store } = buildVerification({ adapter: failing });
    expect((await refusal(service.startId(actor('DE'), 'PASSPORT'))).reason).toBe('unavailable');
    expect(store.rows).toHaveLength(0);
  });

  it('applies an approval once: the ID badge, then stale on redelivery', async () => {
    const { service, store, badges } = buildVerification();
    store.seed({ kind: 'id', status: 'provider_pending', providerSessionId: 'session-x' });

    expect(await service.providerDecision('veriff', decision('approved'))).toBe('approved');
    expect(store.rows[0]).toMatchObject({
      status: 'approved',
      documentCountry: 'DE',
      decidedBy: null,
    });
    expect(badges.setVerified).toHaveBeenCalledWith(
      expect.objectContaining({ badgeKey: 'id_verified', verified: true }),
    );
    expect(await service.providerDecision('veriff', decision('approved'))).toBe('stale');
    expect(badges.setVerified).toHaveBeenCalledTimes(1);
  });

  it('rejects an under-age document and opens a case, whatever the provider decided', async () => {
    const { service, store, detections, badges } = buildVerification();
    store.seed({ kind: 'id', status: 'provider_pending', providerSessionId: 'session-x' });

    const thisYear = new Date().getUTCFullYear();
    expect(
      await service.providerDecision('veriff', decision('approved', `${thisYear - 16}-01-01`)),
    ).toBe('rejected');
    expect(store.rows[0]).toMatchObject({ rejectionCode: 'underage', underageSuspected: true });
    expect(detections.open).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'underage', detector: 'verification.id_document' }),
    );
    expect(badges.setVerified).not.toHaveBeenCalled();
  });

  it('puts a provider "review" in the queue, where a reviewer or the final decision settles it', async () => {
    const { service, store } = buildVerification();
    const row = store.seed({
      kind: 'id',
      status: 'provider_pending',
      providerSessionId: 'session-x',
    });

    expect(await service.providerDecision('veriff', decision('review'))).toBe('review');
    expect(store.rows[0]).toMatchObject({ status: 'review', decidedAt: null });
    expect(await service.providerDecision('veriff', decision('review'))).toBe('stale');
    expect(await service.providerDecision('veriff', decision('declined'))).toBe('rejected');
    expect(store.rows[0]).toMatchObject({ id: row.id, rejectionCode: 'provider_declined' });
  });

  it('answers unknown for a session JEIGER never opened', async () => {
    const { service } = buildVerification();
    expect(await service.providerDecision('veriff', decision('approved'))).toBe('unknown');
  });
});

describe('the summary', () => {
  it('says what can start, why not, and whether Date Mode needs it here', async () => {
    const { service, store } = buildVerification({
      flags: { id_verification: false, photo_verification_required: true },
    });
    store.seed({ kind: 'photo', status: 'review' });

    const summary = await service.summary(actor('DE'));
    expect(summary.photo).toMatchObject({
      available: true,
      verified: false,
      canStart: false,
      blockedReason: 'in_progress',
      requiredForDateMode: true,
      latest: expect.objectContaining({ status: 'review' }),
    });
    expect(summary.id).toMatchObject({
      available: false,
      canStart: false,
      blockedReason: 'unavailable',
      acceptedDocuments: ['PASSPORT', 'DRIVERS_LICENSE', 'RESIDENCE_PERMIT'],
    });
  });
});
