/**
 * Person verification — `VER-1` (P70 · TASK-070; feature map §30; ADR-078).
 *
 * Two kinds, one lifecycle:
 *
 * ```
 * photo:  start ─► processing ─► (compare job) ─► approved | rejected | review
 * id:     start ─► provider_pending ─► (webhook) ─► approved | rejected | resubmit | expired | review
 * review ─► (a person) ─► approved | rejected
 * approved ─► (risk-triggered re-verification) ─► revoked
 * ```
 *
 * The rules that move an attempt are pure (`photoCompareDecision`,
 * `idDecisionFromProvider`, `verificationStartDecision` in
 * `@jeiger/contracts`); this service reads, locks, asks, writes, and then —
 * **after the commit** — sets the badge, tells the person and files any case.
 * A rolled-back decision announces nothing, and nothing that needs another
 * connection runs while a row lock is held (the P60 rule).
 *
 * ## Five rules
 *
 * 1. **Each kind is behind its flag** (`photo_verification`, `id_verification`),
 *    whose `countries` targeting is §30's "geo rules" / "country
 *    availability". A flag that cannot be read is off.
 * 2. **One open attempt per account and kind**, promised by a partial unique
 *    index; the second tap is `in_progress`, not a second attempt.
 * 3. **Failures count against `verification.retry_rules`**; a revocation does
 *    not — a re-verification the platform asked for costs the person nothing.
 * 4. **An under-age signal is a case**, filed through `TRUST_DETECTIONS` with no
 *    reporter, and never an automatic verdict on a photo (the estimate routes
 *    the attempt to a person); a document that says under age is a rejection
 *    and a case (feature map §30 "under-age detection → T&S").
 * 5. **The badge is the latest decision** (`VERIFICATION_BADGES`): approving
 *    grants it, a re-verification takes it off.
 */

import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  datingFunnelStepOfVerification,
  FAILED_VERIFICATION_STATUSES,
  idDecisionFromProvider,
  photoCompareDecision,
  VERIFICATION_BADGE_OF,
  VERIFICATION_REJECTION_MESSAGES,
  verificationStartDecision,
  type FlagContext,
  type FlagKey,
  type IdDocumentType,
  type IdVerificationSession,
  type MyVerification,
  type PersonVerificationAttempt,
  type PersonVerificationDecision,
  type PersonVerificationKind,
  type PersonVerificationStatus,
  type VerificationRejectionCode,
  type VerificationStartDecision,
} from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { DatingFunnelRecorder } from '../../analytics/dating-funnel.recorder.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { MEDIA_EVIDENCE, type MediaEvidencePort } from '../../content/media/media-evidence.port.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { FlagsService } from '../../flags/flags.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  VERIFICATION_BADGES,
  type VerificationBadgesPort,
} from '../../profile/badges/verification-badges.port.js';
import { TRUST_DETECTIONS, type TrustDetectionsPort } from '../detections/trust-detections.port.js';
import type { PersonVerificationRow } from './person-verification.entity.js';
import {
  OpenAttemptExistsError,
  PersonVerificationStore,
  type PersonVerificationPatch,
} from './person-verification.store.js';
import { FaceCompareService } from './providers/face-compare.js';
import {
  IdProviderError,
  IdVerificationProviders,
  type IdProviderDecisionPayload,
} from './providers/id-verification.js';
import { VerificationRefusedError } from './verification-errors.js';
import {
  PHOTO_COMPARE_JOB,
  photoCompareJobKey,
  VERIFICATION_QUEUE,
  type PhotoCompareJob,
} from './verification.jobs.js';

/** Who is asking, as the request established it. */
export interface VerificationActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

/** The audit verbs and entity this module writes for verification decisions. */
export const VERIFICATION_AUDIT = {
  decide: 'verification.decide',
  reverify: 'verification.reverify',
  entity: 'person_verification',
} as const;

const KIND_FLAG: Record<PersonVerificationKind, FlagKey> = {
  photo: 'photo_verification',
  id: 'id_verification',
};

const KIND_LABEL: Record<PersonVerificationKind, string> = { photo: 'photo', id: 'ID' };

const DAY_MS = 86_400_000;

/** Work registered inside a transaction, run once it has committed. */
type AfterCommit = () => Promise<void>;

@Injectable()
export class PersonVerificationService {
  private readonly logger = new Logger(PersonVerificationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: PersonVerificationStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly notifications: NotificationsService,
    private readonly queues: QueueService,
    private readonly audit: AuditService,
    private readonly faceCompare: FaceCompareService,
    private readonly idProviders: IdVerificationProviders,
    @Inject(VERIFICATION_BADGES) private readonly badges: VerificationBadgesPort,
    @Inject(TRUST_DETECTIONS) private readonly detections: TrustDetectionsPort,
    @Inject(MEDIA_EVIDENCE) private readonly media: MediaEvidencePort,
    @Inject(MEDIA_LOOKUP) private readonly lookup: MediaLookupPort,
    private readonly funnel: DatingFunnelRecorder,
  ) {}

  /* ------------------------------------------------------------ summary */

  /** `GET /me/verification` — both kinds, and whether each can start now. */
  async summary(actor: VerificationActor, now: Date = new Date()): Promise<MyVerification> {
    const flagContext = flagContextOf(actor);
    const region = regionOf(actor);
    const [photoOn, idOn, required, retry, accepted, idProvider] = await Promise.all([
      this.flags.isOn('photo_verification', flagContext),
      this.flags.isOn('id_verification', flagContext),
      this.flags.isOn('photo_verification_required', flagContext),
      this.config.get('verification.retry_rules'),
      this.config.get('verification.id_accepted_documents', region),
      this.config.get('verification.id_provider'),
    ]);
    const [photoHistory, idHistory, photoHeld, idHeld] = await Promise.all([
      this.store.history(actor.userId, 'photo'),
      this.store.history(actor.userId, 'id'),
      this.badges.holds(actor.userId, 'photo_verified'),
      this.badges.holds(actor.userId, 'id_verified'),
    ]);

    const kindSummary = (
      available: boolean,
      verified: boolean,
      history: readonly PersonVerificationRow[],
    ) => {
      const decision = verificationStartDecision(history, retry, now);
      const blockedReason = !available
        ? ('unavailable' as const)
        : decision.allowed
          ? verified
            ? ('already_verified' as const)
            : null
          : decision.reason;
      return {
        available,
        verified,
        latest: history[0] === undefined ? null : ownerView(history[0]),
        canStart: blockedReason === null,
        blockedReason,
        retryAt:
          !decision.allowed && decision.retryAt !== null ? decision.retryAt.toISOString() : null,
      };
    };

    return {
      photo: {
        ...kindSummary(photoOn, photoHeld, photoHistory),
        requiredForDateMode: required,
      },
      id: {
        ...kindSummary(idOn && this.idProviders.usable(idProvider) !== null, idHeld, idHistory),
        acceptedDocuments: [...accepted],
      },
    };
  }

  /* -------------------------------------------------------------- photo */

  /** Start a selfie verification. The compare runs in `api-worker`. */
  async startPhoto(
    actor: VerificationActor,
    selfieMediaId: string,
    now: Date = new Date(),
  ): Promise<PersonVerificationAttempt> {
    await this.assertFlag(actor, 'photo');

    const selfie = await this.media.describe(selfieMediaId);
    if (
      selfie === null ||
      selfie.ownerType !== 'verification' ||
      selfie.ownerId !== actor.userId ||
      selfie.kind !== 'image' ||
      selfie.status === 'rejected'
    ) {
      throw new VerificationRefusedError(
        'invalid_selfie',
        'Upload the selfie as an image with ownerType "verification" and your own account id.',
      );
    }

    await this.assertMayStart(actor.userId, 'photo', now);

    let row: PersonVerificationRow;
    try {
      row = await this.store.insert({
        userId: actor.userId,
        kind: 'photo',
        status: 'processing',
        provider: await this.faceCompare.providerName(),
        selfieMediaId,
      });
    } catch (error) {
      if (error instanceof OpenAttemptExistsError) throw inProgress();
      throw error;
    }
    await this.funnel.record(datingFunnelStepOfVerification('photo', 'started'), {
      entityType: 'person_verification',
      entityId: row.id,
      region: actor.entitlement.country ?? null,
    });

    const job: PhotoCompareJob = { attemptId: row.id, country: actor.entitlement.country ?? null };
    try {
      await this.queues.add(VERIFICATION_QUEUE, PHOTO_COMPARE_JOB, job, {
        idempotencyKey: photoCompareJobKey(job),
      });
    } catch (error) {
      // Nothing may wait on a queue that is down: a person compares instead.
      this.logger.error(
        `could not enqueue the compare for attempt ${row.id}; sending it to review: ${messageOf(error)}`,
      );
      await this.store.update(row.id, { status: 'review', signals: ['compare_unavailable'] });
      row = { ...row, status: 'review', signals: ['compare_unavailable'] };
    }
    return ownerView(row);
  }

  /**
   * The `photo-compare` job. Compares **outside** any lock (a vendor call must
   * not hold a row), then locks and applies only if the attempt is still
   * `processing` — a redelivered job, or one a reviewer overtook, is `stale`.
   */
  async compare(job: PhotoCompareJob, now: Date = new Date()): Promise<string> {
    const attempt = await this.store.findById(job.attemptId);
    if (attempt === null || attempt.status !== 'processing' || attempt.selfieMediaId === null) {
      return 'stale';
    }

    const provider = await this.faceCompare.providerName();
    const result = await this.faceCompare.compare(provider, {
      selfieMediaId: attempt.selfieMediaId,
      profileMediaIds: await this.lookup.profileMediaIds(attempt.userId),
    });
    const rules = await this.config.get(
      'verification.photo_rules',
      job.country === null ? {} : { region: job.country },
    );
    const decision = photoCompareDecision(result, rules);

    const after: AfterCommit[] = [];
    const outcome = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lockById(job.attemptId, manager);
      if (locked === null || locked.status !== 'processing') return 'stale';

      const status: PersonVerificationStatus =
        decision.outcome === 'approve'
          ? 'approved'
          : decision.outcome === 'reject'
            ? 'rejected'
            : 'review';
      const patch: PersonVerificationPatch = {
        status,
        compareScore: result.available ? clampScore(result.similarity) : null,
        underageSuspected: decision.underage,
        signals: [...decision.reasons],
        ...(status === 'review'
          ? {}
          : { decidedAt: now, decidedBy: null, rejectionCode: decision.rejectionCode }),
      };
      await this.store.update(locked.id, patch, manager);
      const next = { ...locked, ...patch } as PersonVerificationRow;
      after.push(...this.outcomeEffects(next, null, now));
      if (decision.underage) {
        after.push(async () =>
          this.fileUnderage(
            next,
            'verification.age_estimate',
            'A selfie’s age estimate was under age.',
          ),
        );
      }
      return status;
    });

    await runAll(after, this.logger);
    return outcome;
  }

  /* ----------------------------------------------------------------- id */

  /**
   * Open a provider session and hand back its URL. The provider is called
   * before the row exists, with a fresh attempt id as `vendorData`, so a
   * refused provider costs the person no retry; a concurrent second start
   * loses on the open-attempt index and its provider session is simply never
   * used.
   */
  async startId(
    actor: VerificationActor,
    documentType: IdDocumentType,
    now: Date = new Date(),
  ): Promise<IdVerificationSession> {
    await this.assertFlag(actor, 'id');

    const selected = await this.config.get('verification.id_provider');
    const adapter = this.idProviders.usable(selected);
    if (adapter === null) {
      throw new VerificationRefusedError('unavailable', 'ID verification is not available.');
    }

    const accepted = await this.config.get('verification.id_accepted_documents', regionOf(actor));
    if (!accepted.includes(documentType)) {
      throw new VerificationRefusedError(
        'document_not_accepted',
        VERIFICATION_REJECTION_MESSAGES.document_not_accepted,
        { acceptedDocuments: [...accepted] },
      );
    }

    await this.assertMayStart(actor.userId, 'id', now);

    const attemptId = randomUUID();
    let session;
    try {
      session = await adapter.createSession({
        vendorData: attemptId,
        documentType,
        country: actor.entitlement.country ?? null,
      });
    } catch (error) {
      this.logger.error(
        `the ID provider could not open a session: ${error instanceof IdProviderError ? error.message : messageOf(error)}`,
      );
      throw new VerificationRefusedError(
        'unavailable',
        'ID verification is not available right now.',
      );
    }

    try {
      await this.store.insert({
        id: attemptId,
        userId: actor.userId,
        kind: 'id',
        status: 'provider_pending',
        provider: adapter.name,
        providerSessionId: session.sessionId,
        documentType,
      });
    } catch (error) {
      if (error instanceof OpenAttemptExistsError) throw inProgress();
      throw error;
    }
    await this.funnel.record(datingFunnelStepOfVerification('id', 'started'), {
      entityType: 'person_verification',
      entityId: attemptId,
      region: actor.entitlement.country ?? null,
    });
    return { attemptId, url: session.url };
  }

  /**
   * A provider's decision, from a webhook whose signature already checked out.
   * Idempotent: a decision about an attempt that is no longer waiting for the
   * provider (a redelivery, or a reviewer who decided first) is `stale`.
   */
  async providerDecision(
    provider: string,
    payload: IdProviderDecisionPayload,
    now: Date = new Date(),
  ): Promise<string> {
    const rules = await this.config.get('verification.photo_rules');
    const decision = idDecisionFromProvider(payload.status, payload.dateOfBirth, now, rules);

    const after: AfterCommit[] = [];
    const outcome = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lockBySession(provider, payload.sessionId, manager);
      if (locked === null) return 'unknown';
      if (locked.status !== 'provider_pending' && locked.status !== 'review') return 'stale';
      if (locked.status === 'review' && decision.status === 'review') return 'stale';

      const decided = decision.status !== 'review';
      const patch: PersonVerificationPatch = {
        status: decision.status,
        underageSuspected: decision.underage,
        signals: [`provider:${payload.status}`],
        documentType: payload.documentType ?? locked.documentType,
        documentCountry: payload.documentCountry,
        ...(decided
          ? { decidedAt: now, decidedBy: null, rejectionCode: decision.rejectionCode }
          : {}),
      };
      await this.store.update(locked.id, patch, manager);
      const next = { ...locked, ...patch } as PersonVerificationRow;
      if (decided) after.push(...this.outcomeEffects(next, null, now));
      if (decision.underage) {
        after.push(async () =>
          this.fileUnderage(
            next,
            'verification.id_document',
            'An identity document showed an age under the minimum.',
          ),
        );
      }
      return decision.status;
    });

    await runAll(after, this.logger);
    return outcome;
  }

  /* ------------------------------------------------------------- review */

  /**
   * A reviewer's decision on an attempt in the queue. Locks the attempt,
   * re-reads its status, writes the decision and its `admin_audit` row in one
   * transaction — two reviewers deciding one attempt end as one success and one
   * `not_in_review`.
   */
  async decide(
    reviewerId: string,
    attemptId: string,
    decision: PersonVerificationDecision,
    now: Date = new Date(),
  ): Promise<PersonVerificationRow> {
    const after: AfterCommit[] = [];
    const row = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lockById(attemptId, manager);
      if (locked === null) throw new VerificationRefusedError('not_found', 'No such attempt.');
      if (locked.status !== 'review') {
        throw new VerificationRefusedError(
          'not_in_review',
          'That attempt is not waiting for a decision.',
          { status: locked.status },
        );
      }

      const rejectionCode: VerificationRejectionCode | null =
        decision.decision === 'reject' ? decision.rejectionCode : null;
      const patch: PersonVerificationPatch = {
        status: decision.decision === 'approve' ? 'approved' : 'rejected',
        rejectionCode,
        note: decision.reason,
        decidedBy: reviewerId,
        decidedAt: now,
      };
      await this.store.update(locked.id, patch, manager);
      await this.audit.record(
        {
          actorId: reviewerId,
          action: VERIFICATION_AUDIT.decide,
          entityType: VERIFICATION_AUDIT.entity,
          entityId: locked.id,
          before: { status: locked.status },
          after: {
            status: patch.status,
            kind: locked.kind,
            userId: locked.userId,
            rejectionCode,
            reason: decision.reason,
          },
        },
        manager,
      );
      const next = { ...locked, ...patch } as PersonVerificationRow;
      after.push(...this.outcomeEffects(next, reviewerId, now));
      return next;
    });

    await runAll(after, this.logger);
    return row;
  }

  /**
   * Risk-triggered re-verification (§30 "risk-triggered"): the approved attempt
   * becomes `revoked`, the badge comes off and the person is asked to verify
   * again. A badge an administrator granted by hand, with no attempt behind
   * it, is taken off the same way.
   */
  async reverify(
    reviewerId: string,
    userId: string,
    kind: PersonVerificationKind,
    reason: string,
    now: Date = new Date(),
  ): Promise<void> {
    const badgeKey = VERIFICATION_BADGE_OF[kind];
    const heldBadge = await this.badges.holds(userId, badgeKey);

    await this.dataSource.transaction(async (manager) => {
      const approved = await this.store.lockApproved(userId, kind, manager);
      if (approved === null && !heldBadge) {
        throw new VerificationRefusedError(
          'not_verified',
          'That account holds no such verification.',
        );
      }
      if (approved !== null) {
        await this.store.update(
          approved.id,
          { status: 'revoked', revokedAt: now, revokedBy: reviewerId },
          manager,
        );
      }
      await this.audit.record(
        {
          actorId: reviewerId,
          action: VERIFICATION_AUDIT.reverify,
          entityType: VERIFICATION_AUDIT.entity,
          entityId: approved?.id ?? userId,
          before: { status: approved?.status ?? null, badge: heldBadge },
          after: { status: approved === null ? null : 'revoked', kind, userId, reason },
        },
        manager,
      );
    });

    await runAll(
      [
        async () => {
          await this.badges.setVerified({
            userId,
            badgeKey,
            verified: false,
            reason,
            actorId: reviewerId,
          });
        },
        async () =>
          this.notify(
            'dating.reverify_required',
            userId,
            { kindLabel: KIND_LABEL[kind] },
            `reverify:${userId}:${kind}:${now.toISOString()}`,
          ),
      ],
      this.logger,
    );
  }

  /** The console's view of one attempt: the row and signed evidence URLs. */
  async detail(attemptId: string): Promise<{
    row: PersonVerificationRow;
    selfieUrl: string | null;
    profilePhotos: { mediaId: string; url: string }[];
  }> {
    const row = await this.store.findById(attemptId);
    if (row === null) throw new VerificationRefusedError('not_found', 'No such attempt.');
    const profileIds = await this.lookup.profileMediaIds(row.userId);
    const urls = await this.media.reviewUrls([
      ...(row.selfieMediaId === null ? [] : [row.selfieMediaId]),
      ...profileIds,
    ]);
    return {
      row,
      selfieUrl: row.selfieMediaId === null ? null : (urls.get(row.selfieMediaId) ?? null),
      profilePhotos: profileIds.flatMap((id) => {
        const url = urls.get(id);
        return url === undefined ? [] : [{ mediaId: id, url }];
      }),
    };
  }

  /* ------------------------------------------------------------ private */

  private async assertFlag(actor: VerificationActor, kind: PersonVerificationKind): Promise<void> {
    if (!(await this.flags.isOn(KIND_FLAG[kind], flagContextOf(actor)))) {
      throw new VerificationRefusedError('flag', 'Verification is not available to you.', {
        flag: KIND_FLAG[kind],
      });
    }
  }

  private async assertMayStart(
    userId: string,
    kind: PersonVerificationKind,
    now: Date,
  ): Promise<void> {
    const [history, retry, held] = await Promise.all([
      this.store.history(userId, kind),
      this.config.get('verification.retry_rules'),
      this.badges.holds(userId, VERIFICATION_BADGE_OF[kind]),
    ]);
    const decision = verificationStartDecision(history, retry, now);
    if (!decision.allowed) throw startRefusal(decision);
    // A badge an administrator granted by hand has no attempt behind it.
    if (held) throw startRefusal({ allowed: false, reason: 'already_verified', retryAt: null });
  }

  /**
   * What a decided attempt sets off once committed: the badge on approval,
   * and the notice either way.
   */
  private outcomeEffects(
    row: PersonVerificationRow,
    actorId: string | null,
    now: Date,
  ): AfterCommit[] {
    const kindLabel = KIND_LABEL[row.kind];
    const key = `verification:${row.id}:${row.status}`;
    const fact = { entityType: 'person_verification', entityId: row.id } as const;
    if (row.status === 'approved') {
      return [
        async () => this.funnel.record(datingFunnelStepOfVerification(row.kind, 'approved'), fact),
        async () => {
          await this.badges.setVerified({
            userId: row.userId,
            badgeKey: VERIFICATION_BADGE_OF[row.kind],
            verified: true,
            reason: `${kindLabel} verification ${row.id} approved`,
            actorId,
          });
        },
        async () => this.notify('dating.verification_approved', row.userId, { kindLabel }, key),
      ];
    }
    if ((FAILED_VERIFICATION_STATUSES as readonly string[]).includes(row.status)) {
      return [
        async () => this.funnel.record(datingFunnelStepOfVerification(row.kind, 'rejected'), fact),
        async () => {
          const retryText = await this.retryText(row.userId, row.kind, now);
          const reasonText = VERIFICATION_REJECTION_MESSAGES[row.rejectionCode ?? 'other'];
          await this.notify(
            'dating.verification_rejected',
            row.userId,
            { kindLabel, reasonText, retryText },
            key,
          );
        },
      ];
    }
    return [];
  }

  private async retryText(
    userId: string,
    kind: PersonVerificationKind,
    now: Date,
  ): Promise<string> {
    const [history, retry] = await Promise.all([
      this.store.history(userId, kind),
      this.config.get('verification.retry_rules'),
    ]);
    const decision = verificationStartDecision(history, retry, now);
    if (decision.allowed) return 'You can try again now.';
    if (decision.reason === 'retry_limit' && decision.retryAt !== null) {
      const days = Math.max(1, Math.ceil((decision.retryAt.getTime() - now.getTime()) / DAY_MS));
      return `You can try again in ${days} day${days === 1 ? '' : 's'}.`;
    }
    return 'You cannot start another attempt right now.';
  }

  /** File the under-age signal with Trust & Safety and keep the case id on the attempt. */
  private async fileUnderage(
    row: PersonVerificationRow,
    detector: string,
    note: string,
  ): Promise<void> {
    const filed = await this.detections.open({
      entityType: 'user',
      entityId: row.userId,
      reason: 'underage',
      detector,
      note: `${note} Attempt ${row.id} (${row.kind}).`,
    });
    await this.store.update(row.id, { caseId: filed.caseId });
  }

  private async notify(
    templateKey: string,
    userId: string,
    variables: Record<string, string>,
    idempotencyKey: string,
  ): Promise<void> {
    await this.notifications.trigger({
      templateKey,
      recipients: [{ userId }],
      variables,
      idempotencyKey,
    });
  }
}

/* ---------------------------------------------------------------- helpers */

/** An attempt as its owner sees it. */
export function ownerView(row: PersonVerificationRow): PersonVerificationAttempt {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    rejectionCode: row.rejectionCode,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
  };
}

export function flagContextOf(actor: VerificationActor): FlagContext {
  const { audience, country, city } = actor.entitlement;
  return {
    userId: actor.userId,
    ...(audience === undefined ? {} : { userType: audience }),
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
  };
}

function regionOf(actor: VerificationActor): { region?: string } {
  const region = actor.entitlement.country;
  return region === undefined ? {} : { region };
}

function inProgress(): VerificationRefusedError {
  return new VerificationRefusedError('in_progress', 'An attempt is already in progress.');
}

function startRefusal(
  decision: Extract<VerificationStartDecision, { allowed: false }>,
): VerificationRefusedError {
  switch (decision.reason) {
    case 'in_progress':
      return inProgress();
    case 'already_verified':
      return new VerificationRefusedError('already_verified', 'You are already verified.');
    case 'retry_limit':
      return new VerificationRefusedError(
        'retry_limit',
        'You have used your attempts for now.',
        decision.retryAt === null ? {} : { retryAt: decision.retryAt.toISOString() },
      );
  }
}

function clampScore(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** Run every effect; one failing never stops the next, and each failure is logged. */
async function runAll(effects: readonly AfterCommit[], logger: Logger): Promise<void> {
  for (const effect of effects) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- a handful, in order: badge before notice.
      await effect();
    } catch (error) {
      logger.error(`a verification follow-up failed after commit: ${messageOf(error)}`);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
