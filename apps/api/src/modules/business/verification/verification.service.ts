/**
 * `VER-2` — "business, licence and organizer verification workflows" (feature
 * map §30, row 3; §7's "Verification badge, Verified License").
 *
 * One workflow for all three kinds, because only the evidence differs: submit
 * documents, an administrator holding `permission.business.verify` decides, a
 * badge appears. P70 fills in the organizer kind (`submitOrganizer`): the
 * subject is the organizer's own account and the evidence is their own
 * `verification` media.
 *
 * **The badge is a column on the listing, written only from here.** A verified
 * business is `businesses.verified_at`; a licensed one is
 * `license_verified_at`. They are two columns rather than one because feature
 * map §7 renders two badges and they are genuinely independent — a business can
 * be verified without holding a licence, and a licence can lapse without the
 * business becoming unverified.
 *
 * **A licence expires without anybody deciding anything.** `expires_at` is the
 * document's own validity, `expireVerifications` sweeps past it, and the badge
 * column is cleared in the same statement — because a badge that outlived the
 * document it stands for is worse than no badge. That is why `expired` is a
 * status and not just an absent row.
 *
 * **Evidence is `media` ids, never files.** P17 already owns private buckets,
 * magic-byte validation, EXIF stripping and signed URLs, and a verification
 * document is exactly the upload that must not acquire a second, less careful
 * path.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  licenceSubmitProblems,
  type FieldError,
  type LicenceDetails,
  type PublicLicence,
  type VerificationDecision,
  type VerificationKind,
  type VerificationStatus,
  type VerificationSubmit,
  type VerificationSubjectType,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { BUSINESS_AUDIT_ACTIONS, BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore } from '../business.store.js';
import type { BusinessRow } from '../entities/business.entity.js';
import type { VerificationRow } from '../entities/verification.entity.js';
import { PageUpgradesService } from '../page/page-upgrades.service.js';

export class VerificationRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'decided'
      | 'already_pending'
      | 'wrong_subject'
      // P70: organizer evidence that is not the organizer's own verification media.
      // TASK-327: or a listing's evidence that is not the listing's own media.
      | 'invalid_documents'
      // TASK-327: licence fields on another kind of request, or blank ones.
      | 'incomplete_licence'
      // TASK-327: the listing's plan does not include a Verified License.
      | 'plan_required',
    message: string,
    /** Field problems, for a refusal that is about what was typed. */
    readonly fieldErrors: readonly FieldError[] = [],
  ) {
    super(message);
    this.name = 'VerificationRejectedError';
  }
}

@Injectable()
export class VerificationService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly audit: AuditService,
    private readonly events: BusinessEvents,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    // TASK-327 · both optional, so a hand-built service keeps the licence free.
    @Optional() private readonly upgrades?: PageUpgradesService,
    @Optional() private readonly config?: ConfigStore,
  ) {}

  async get(id: string): Promise<VerificationRow> {
    const row = await this.store.findVerification(id);
    if (row === undefined) {
      throw new VerificationRejectedError('not_found', 'No such verification.');
    }
    return row;
  }

  async forBusiness(businessId: string): Promise<VerificationRow[]> {
    return this.store.verificationsFor('business', businessId);
  }

  async list(filter: {
    status?: VerificationStatus;
    kind?: VerificationKind;
    limit: number;
    offset: number;
  }): Promise<{ items: VerificationRow[]; total: number }> {
    return this.store.listVerifications(filter);
  }

  /**
   * Submit evidence.
   *
   * A second pending request of the same kind on the same subject is refused
   * rather than queued: it is the same question, and two rows would mean two
   * administrators reaching two decisions about one licence.
   */
  async submit(
    subjectType: VerificationSubjectType,
    subjectId: string,
    input: VerificationSubmit,
    submittedBy: string,
  ): Promise<VerificationRow> {
    // A kind belongs to one subject type: a business or a licence to a listing,
    // an organizer to an account. P70 found `organizer` could be filed on a
    // listing, where approving it would have set the listing's verified badge.
    if ((input.kind === 'organizer') !== (subjectType === 'user')) {
      throw new VerificationRejectedError(
        'wrong_subject',
        `A ${input.kind} verification cannot be filed on a ${subjectType}.`,
      );
    }
    const listing = subjectType === 'business' ? await this.store.findById(subjectId) : undefined;
    if (subjectType === 'business' && listing === undefined) {
      throw new VerificationRejectedError('not_found', 'No such business.');
    }

    // TASK-327 · only a licence request carries licence fields.
    const problems = licenceSubmitProblems(input);
    if (problems.length > 0) {
      throw new VerificationRejectedError(
        'incomplete_licence',
        'That licence request is not complete.',
        problems,
      );
    }
    if (listing !== undefined) {
      // TASK-327 · evidence is the listing's own. A media id from another
      // listing or another account is the same refusal as one that does not
      // exist, so the route cannot be used to ask whose a file is.
      const owned = new Set(await this.media.mediaIdsFor('business', subjectId));
      if (!input.documentMediaIds.every((id) => owned.has(id))) {
        throw new VerificationRejectedError(
          'invalid_documents',
          'Every document has to be one this listing uploaded.',
        );
      }
      if (input.kind === 'license' && !(await this.licenceIncluded(listing))) {
        throw new VerificationRejectedError(
          'plan_required',
          'A Verified License is not included in this listing’s plan.',
        );
      }
    }

    const existing = await this.store.verificationsFor(subjectType, subjectId);
    if (existing.some((row) => row.kind === input.kind && row.status === 'pending')) {
      throw new VerificationRejectedError(
        'already_pending',
        'A verification of that kind is already awaiting review.',
      );
    }

    const licence =
      input.licence == null
        ? null
        : {
            trade: input.licence.trade.trim(),
            issuingAuthority: input.licence.issuingAuthority.trim(),
            region: input.licence.region.trim(),
          };
    if (licence !== null && Object.values(licence).some((value) => value.length === 0)) {
      throw new VerificationRejectedError(
        'incomplete_licence',
        'That licence request is not complete.',
        [
          {
            path: 'licence',
            code: 'required',
            message: 'Say what the licence is for, who issued it and where it is valid.',
          },
        ],
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const row = await this.store.insertVerification(
        {
          subjectType,
          subjectId,
          kind: input.kind,
          status: 'pending',
          documentMediaIds: [...input.documentMediaIds],
          reference: input.reference ?? null,
          submittedBy,
          expiresAt:
            input.expiresAt === undefined || input.expiresAt === null
              ? null
              : new Date(input.expiresAt),
        },
        manager,
      );
      // The request and what it is a licence for, together or not at all.
      if (licence !== null) await this.store.insertLicenceDetails(row.id, licence, manager);
      return row;
    });
  }

  /**
   * TASK-327 · whether this listing may ask for a Verified License. Open to
   * every listing unless `verification.license_requires_plan` is on where the
   * listing is; then it is the listing's plan or add-ons (`licenses`). A switch
   * or a plan that cannot be read refuses: the paid right is not given away
   * because a lookup failed, and the request can be made again.
   */
  private async licenceIncluded(listing: BusinessRow): Promise<boolean> {
    if (this.config === undefined || this.upgrades === undefined) return true;
    try {
      const context = await this.upgrades.regionOf(listing);
      if (!(await this.config.get('verification.license_requires_plan', context))) return true;
      return await this.upgrades.includesLicences(listing);
    } catch {
      return false;
    }
  }

  /* ------------------------------------------- TASK-327 · a licence's own fields */

  /** What some verifications are licences for, by id. */
  licenceDetailsOf(verificationIds: readonly string[]): Promise<Map<string, LicenceDetails>> {
    return this.store.licenceDetailsOf(verificationIds);
  }

  /**
   * What a reader sees behind a listing's Verified License badge, or `null`:
   * only for a published listing that holds the badge, from the approved,
   * unexpired licence it stands on. A badge earned before licences had fields
   * has no details to show, and answers `null`.
   */
  async publicLicenceOf(businessId: string, now: Date = new Date()): Promise<PublicLicence | null> {
    const listing = await this.store.findById(businessId);
    if (listing?.status !== 'published' || listing.licenseVerifiedAt === null) return null;
    const live = await this.store.liveLicenceOf(businessId, now);
    if (live === undefined) return null;
    const details = (await this.store.licenceDetailsOf([live.id])).get(live.id);
    if (details === undefined) return null;
    return {
      ...details,
      number: live.reference,
      expiresAt: live.expiresAt?.toISOString() ?? null,
      verifiedAt: (live.decidedAt ?? listing.licenseVerifiedAt).toISOString(),
    };
  }

  /**
   * `VER-2`'s organizer verification (P70): an account submits evidence about
   * itself. Every document must be the submitter's own `verification` media
   * — the private owner type P70 added for identity evidence — so nobody can
   * attach somebody else's files, and the documents are never public.
   */
  async submitOrganizer(
    userId: string,
    input: Omit<VerificationSubmit, 'kind'>,
  ): Promise<VerificationRow> {
    const owned = new Set(await this.media.mediaIdsFor('verification', userId));
    if (!input.documentMediaIds.every((id) => owned.has(id))) {
      throw new VerificationRejectedError(
        'invalid_documents',
        'Upload each document with ownerType "verification" and your own account id.',
      );
    }
    return this.submit('user', userId, { ...input, kind: 'organizer' }, userId);
  }

  /** The organizer verifications an account filed about itself, newest first. */
  async forOrganizer(userId: string): Promise<VerificationRow[]> {
    return (await this.store.verificationsFor('user', userId)).filter(
      (row) => row.kind === 'organizer',
    );
  }

  /**
   * The decision, its badge and its audit row, in one transaction.
   *
   * The badge write is inside because the two must not disagree: a verification
   * marked approved whose listing never gained `verified_at` is a badge nobody
   * can explain the absence of, and the reverse is a badge with no evidence
   * behind it.
   */
  async decide(
    id: string,
    decision: VerificationDecision,
    actorId: string,
  ): Promise<VerificationRow> {
    const existing = await this.get(id);
    if (existing.status !== 'pending') {
      throw new VerificationRejectedError('decided', 'That verification has already been decided.');
    }

    const decidedAt = new Date();
    const expiresAt =
      decision.expiresAt === undefined || decision.expiresAt === null
        ? existing.expiresAt
        : new Date(decision.expiresAt);

    const updated = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.updateVerification(
        id,
        {
          status: decision.status,
          note: decision.note ?? null,
          decidedBy: actorId,
          decidedAt,
          expiresAt,
        },
        manager,
      );

      if (decision.status === 'approved' && existing.subjectType === 'business') {
        await this.store.update(
          existing.subjectId,
          existing.kind === 'license'
            ? { licenseVerifiedAt: decidedAt }
            : { verifiedAt: decidedAt },
          manager,
        );
      }

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.verificationDecide,
          entityType: BUSINESS_ENTITY_TYPES.verification,
          entityId: id,
          before: { status: existing.status },
          after: {
            status: decision.status,
            kind: existing.kind,
            subjectType: existing.subjectType,
            subjectId: existing.subjectId,
            ...(decision.note === undefined ? {} : { note: decision.note }),
          },
        },
        manager,
      );

      return row;
    });

    if (updated === undefined) {
      throw new VerificationRejectedError('not_found', 'No such verification.');
    }

    if (existing.subjectType === 'business') {
      await this.events.updated({
        businessId: existing.subjectId,
        change: 'verification',
        actorId,
        byAdmin: true,
      });
    }

    return updated;
  }

  /**
   * Expire every approved verification past its document's date.
   *
   * Called by the scheduled sweep. One statement clears both the row and the
   * badge column it stood behind — a read-then-write loop would race with an
   * administrator approving a renewal at the same moment.
   */
  async expireLapsed(now: Date = new Date()): Promise<number> {
    const expired = await this.store.expireVerifications(now);
    return expired.length;
  }
}
