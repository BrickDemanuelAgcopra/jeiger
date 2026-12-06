/**
 * Feature map §8's queue — add-a-business, claim, ownership transfer and
 * relinquish, name change, rebrand and relocation (`BIZ-2`, `BIZ-7`).
 *
 * Seven kinds, one table, one state machine. All seven are *submit → an
 * administrator decides → something happens to a listing*, and `kind` is what
 * says which something; `applyApproval` below is the only place that branches
 * on it. Seven services would be one workflow copied seven times, and an
 * operator visiting seven queues.
 *
 * ## The three rules worth stating
 *
 * **A claim is decided by a person, not by a token.** `business.claim_auto_approve`
 * defaults to `false` because approving a claim hands somebody the dashboard,
 * the inbox and eventually the billing relationship of a business they may not
 * own. Feature map §8 puts "Claim approval, ownership review" in the Super
 * Admin column, and the key exists only so an operator running a
 * verified-domain market can decide otherwise later.
 *
 * **An approved claim grants `business.owner` in the same transaction.** The
 * `business` module README has recorded since P13 that "nobody can bootstrap
 * the first Owner here … at P19, from the claim flow that creates the
 * business". This is that: `RbacService.grant` is called with the submission's
 * own decision, so a listing cannot end up claimed by an account that cannot
 * open its dashboard.
 *
 * **The email proof is a hashed, single-use, expiring token.** The same
 * arrangement `user_tokens` and `event_participants.invite_token_hash` have: a
 * database dump must not contain a working link, so only the SHA-256 is stored
 * and it is cleared the moment it is redeemed.
 *
 * ## Never a second proof, never a wasted approval (TASK-254)
 *
 * A merchant had already proved their address at sign-up, typed it again as the
 * business contact, was mailed a second link, and the approval pressed before
 * they clicked it was refused. Two rules now, after Google Business Profile's
 * and Yelp's posture (the account's proven address *is* the proof; review and
 * verification run side by side and whichever finishes last publishes):
 *
 * - **A contact address that is the submitter's own verified account address
 *   is proven at submission** (`ACCOUNT_EMAIL_PROOF`, a boolean over the blind
 *   index). No link is minted and no email is sent. A different address still
 *   gets one link, because it becomes the listing's public email and nobody
 *   has shown it is theirs.
 * - **An approval pressed before the link is opened is held, not refused**
 *   (`approval_held_*`). The row stays `pending`, and opening the link applies
 *   the held decision as the administrator who made it.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BusinessSubmissionPayloadSchema,
  EMAIL_VERIFIED_SUBMISSION_KINDS,
  TERMINAL_SUBMISSION_STATUSES,
  type BusinessSubmissionKind,
  type BusinessSubmissionPayload,
  type DuplicateSuggestion,
  type SubmissionDecision,
  type SubmissionStatus,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  ACCOUNT_EMAIL_PROOF,
  type AccountEmailProofPort,
} from '../../identity/account/account-email-proof.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  BUSINESS_AUDIT_ACTIONS,
  BUSINESS_ENTITY_TYPES,
  SUBMISSION_TOKEN_BYTES,
} from '../business.constants.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore } from '../business.store.js';
import type { BusinessSubmissionRow } from '../entities/business-submission.entity.js';
import { BusinessService } from '../listing/business.service.js';
import { DuplicateDetectionService } from './duplicate-detection.service.js';

/** The role an approved claim grants. Feature map §38's top rung. */
const OWNER_ROLE = 'business.owner';

export class SubmissionRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'duplicate'
      | 'already_claimed'
      | 'already_pending'
      | 'not_verified'
      | 'decided'
      | 'invalid'
      | 'token_invalid',
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'SubmissionRejectedError';
  }
}

/** What `submit` answers with — the row, and the token if one was issued. */
export interface SubmissionResult {
  readonly submission: BusinessSubmissionRow;
  /**
   * The plaintext token, returned **only** so tests and the local console can
   * complete the flow without an inbox. It is never in an API response — the
   * controller drops it, exactly as the identity module does.
   */
  readonly verifyToken?: string;
}

@Injectable()
export class SubmissionService {
  private readonly logger = new Logger(SubmissionService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly businesses: BusinessService,
    private readonly duplicates: DuplicateDetectionService,
    private readonly config: ConfigStore,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
    private readonly events: BusinessEvents,
    private readonly notifications: NotificationsService,
    @Inject(ACCOUNT_EMAIL_PROOF) private readonly accounts: AccountEmailProofPort,
  ) {}

  /*
   * ------------------------------------------------------------------- submit
   */

  async submit(input: unknown, submittedBy: string): Promise<SubmissionResult> {
    const parsed = BusinessSubmissionPayloadSchema.safeParse(input);
    if (!parsed.success) {
      throw new SubmissionRejectedError('invalid', 'That submission is not well formed.');
    }
    const payload = parsed.data;

    const businessId = 'businessId' in payload ? payload.businessId : null;
    if (businessId !== null) await this.assertSubject(payload.kind, businessId);

    const context = await this.businesses.configContext(
      businessId === null
        ? ((payload as { locationId?: string | null }).locationId ?? null)
        : (await this.businesses.get(businessId)).locationId,
    );

    // Feature map §8's duplicate-detection engine, on the one kind that creates
    // a listing. A `duplicate` verdict is a refusal; a `review` verdict is
    // recorded on the row and the submission still reaches a human.
    let duplicateOfId: string | null = null;
    let duplicateScore: number | null = null;
    if (payload.kind === 'add') {
      const finding = await this.duplicates.check(
        { name: payload.name, coordinates: payload.coordinates, phone: payload.phone ?? null },
        context,
      );
      if (finding !== undefined) {
        if (finding.score.verdict === 'duplicate') {
          throw new SubmissionRejectedError(
            'duplicate',
            `"${finding.businessName}" is already listed here. Claim it instead of adding it again.`,
            { businessId: finding.businessId, score: finding.score.score },
          );
        }
        duplicateOfId = finding.businessId;
        duplicateScore = finding.score.score;
      }
    }

    const needsEmail = EMAIL_VERIFIED_SUBMISSION_KINDS.includes(payload.kind);
    const contactEmail = 'contactEmail' in payload ? payload.contactEmail : null;
    // TASK-254: the account already proved this address, so it is proven here.
    const provenByAccount =
      needsEmail && contactEmail !== null && (await this.accountProves(submittedBy, contactEmail));
    const token =
      needsEmail && !provenByAccount
        ? randomBytes(SUBMISSION_TOKEN_BYTES).toString('base64url')
        : undefined;
    const ttlHours = await this.config.get('business.submission_verify_ttl_hours', context);

    /*
     * TASK-266 (PRD §12 q1482, owner 2026-12-05): an `add` creates its listing
     * now, `pending` and owned by the submitter, so the merchant goes straight
     * to its dashboard and prepares hours, products and photos while it waits.
     * `pending` is outside `PUBLIC_BUSINESS_STATUSES`, so nobody else sees it;
     * approval publishes this row rather than creating one.
     */
    const draft =
      payload.kind === 'add'
        ? await this.businesses.create(
            {
              name: payload.name,
              categoryIds: payload.categoryIds,
              address: payload.address,
              coordinates: payload.coordinates,
              locationId: payload.locationId ?? null,
              phone: payload.phone ?? null,
              website: payload.website ?? null,
              email: payload.contactEmail,
              ownerUserId: submittedBy,
              status: 'pending',
            },
            submittedBy,
          )
        : undefined;
    if (draft !== undefined) await this.grantOwner(draft.id, submittedBy, submittedBy);

    const submission = await this.store.insertSubmission({
      kind: payload.kind,
      businessId: draft?.id ?? businessId,
      submittedBy,
      status: 'pending',
      payload,
      duplicateOfId,
      duplicateScore,
      contactEmail,
      verifyTokenHash: token === undefined ? null : hashToken(token),
      verifyExpiresAt:
        token === undefined ? null : new Date(Date.now() + ttlHours * 60 * 60 * 1000),
      emailVerifiedAt: provenByAccount ? new Date() : null,
    });

    if (provenByAccount) return { submission: await this.afterProven(submission) };

    if (token !== undefined && 'contactEmail' in payload) {
      await this.sendVerification(submission, payload, token, ttlHours);
    }

    return token === undefined ? { submission } : { submission, verifyToken: token };
  }

  /*
   * ------------------------------------------------------- the email proof
   */

  /**
   * Redeem the single-use link.
   *
   * Looked up by hash, so the plaintext never touches the database, and
   * compared once more with `timingSafeEqual` — the index lookup already
   * settles it, and the comparison costs nothing and closes the door on a
   * future refactor that looks the row up some other way.
   */
  async verifyEmail(token: string): Promise<BusinessSubmissionRow> {
    const hash = hashToken(token);
    const submission = await this.store.findSubmissionByTokenHash(hash);

    if (submission?.verifyTokenHash == null || !equalHashes(submission.verifyTokenHash, hash)) {
      throw new SubmissionRejectedError(
        'token_invalid',
        'That verification link is not valid or has expired.',
      );
    }

    // A second press of a link that already worked — the same person on another
    // device, or back from the inbox a day later — is told it is confirmed,
    // never "expired, ask for another" (owner walk, 2026-12-03). It changes
    // nothing: the address is proven and a held approval was applied by the
    // first press.
    if (submission.emailVerifiedAt !== null) return submission;

    if (submission.verifyExpiresAt === null || submission.verifyExpiresAt.getTime() <= Date.now()) {
      throw new SubmissionRejectedError(
        'token_invalid',
        'That verification link is not valid or has expired.',
      );
    }

    const verified = await this.store.updateSubmission(submission.id, {
      emailVerifiedAt: new Date(),
      // The hash stays so a second press is recognised as "already confirmed";
      // the expiry is cleared, so it can prove nothing again. A withdrawal or a
      // fresh link replaces the hash.
      verifyExpiresAt: null,
    });
    if (verified === undefined) {
      throw new SubmissionRejectedError('not_found', 'No such submission.');
    }

    return this.afterProven(verified);
  }

  /**
   * What follows the moment an address is proven — by the link, or at
   * submission by the account's own verified address.
   *
   * A held approval is applied first, as the administrator who pressed it. A
   * held decision that can no longer be applied (the listing was claimed by
   * someone else meanwhile) is dropped and logged rather than failing the
   * merchant's click: the row stays `pending` for a person to decide again.
   */
  private async afterProven(verified: BusinessSubmissionRow): Promise<BusinessSubmissionRow> {
    const held = verified.approvalHeldDecision;
    if (
      verified.approvalHeldAt !== null &&
      held !== null &&
      !TERMINAL_SUBMISSION_STATUSES.includes(verified.status)
    ) {
      try {
        return await this.decide(
          verified.id,
          { ...held, status: 'approved' },
          verified.approvalHeldBy,
        );
      } catch (error) {
        this.logger.warn(
          `held approval on submission ${verified.id} could not be applied: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
        return (
          (await this.store.updateSubmission(verified.id, {
            approvalHeldAt: null,
            approvalHeldBy: null,
            approvalHeldDecision: null,
          })) ?? verified
        );
      }
    }

    // `business.claim_auto_approve` — off by default. See the header.
    if (verified.kind === 'claim' && verified.businessId !== null) {
      const context = await this.businesses.configContext(
        (await this.businesses.get(verified.businessId)).locationId,
      );
      if (await this.config.get('business.claim_auto_approve', context)) {
        return this.decide(verified.id, { status: 'approved', note: 'Auto-approved' }, null);
      }
    }

    return verified;
  }

  /** `ACCOUNT_EMAIL_PROOF`, where an outage means "send the link" rather than a failed submission. */
  private async accountProves(userId: string, email: string): Promise<boolean> {
    try {
      return await this.accounts.isVerifiedEmailOf(userId, email);
    } catch (error) {
      this.logger.warn(
        `account address check failed, sending the link instead: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /** Re-issue the link — the recovery path when the first one never arrived. */
  async resendVerification(submissionId: string, submittedBy: string): Promise<void> {
    const submission = await this.store.findSubmission(submissionId);
    if (submission === undefined || submission.submittedBy !== submittedBy) {
      throw new SubmissionRejectedError('not_found', 'No such submission.');
    }
    if (submission.emailVerifiedAt !== null) return;
    if (submission.contactEmail === null) {
      throw new SubmissionRejectedError('invalid', 'That submission carries no contact address.');
    }

    const context = await this.businesses.configContext(null);
    const ttlHours = await this.config.get('business.submission_verify_ttl_hours', context);
    const token = randomBytes(SUBMISSION_TOKEN_BYTES).toString('base64url');

    const updated = await this.store.updateSubmission(submissionId, {
      verifyTokenHash: hashToken(token),
      verifyExpiresAt: new Date(Date.now() + ttlHours * 60 * 60 * 1000),
    });
    if (updated === undefined) {
      throw new SubmissionRejectedError('not_found', 'No such submission.');
    }

    await this.sendVerification(
      updated,
      updated.payload as BusinessSubmissionPayload,
      token,
      ttlHours,
    );
  }

  /*
   * ------------------------------------------------------------------ decide
   */

  /**
   * The administrator's decision, and its effect.
   *
   * One transaction holding the decision, the effect and the `admin_audit` row
   * — CLAUDE.md's rule for every admin mutation, and here it is load-bearing
   * rather than decorative: an approved claim that wrote `claimed_at` but lost
   * its `business.owner` grant would leave a listing claimed by somebody who
   * cannot open it.
   *
   * `actorId` is `null` only for the auto-approval path, which is a system
   * decision and is audited as one.
   */
  async decide(
    submissionId: string,
    decision: SubmissionDecision,
    actorId: string | null,
  ): Promise<BusinessSubmissionRow> {
    const submission = await this.store.findSubmission(submissionId);
    if (submission === undefined) {
      throw new SubmissionRejectedError('not_found', 'No such submission.');
    }
    if (TERMINAL_SUBMISSION_STATUSES.includes(submission.status)) {
      throw new SubmissionRejectedError('decided', 'That submission has already been decided.');
    }

    if (
      decision.status === 'approved' &&
      EMAIL_VERIFIED_SUBMISSION_KINDS.includes(submission.kind) &&
      submission.emailVerifiedAt === null
    ) {
      return this.holdApproval(submission, decision, actorId);
    }

    const decided = await this.dataSource.transaction(async (manager) => {
      const effect =
        decision.status === 'approved'
          ? await this.applyApproval(submission, decision, actorId, manager)
          : { businessId: submission.businessId, claimedBy: null as string | null };

      // TASK-266: a rejected `add` leaves its pending listing `rejected` —
      // still hidden, still its owner's to look at, never published.
      if (decision.status === 'rejected') {
        await this.closeDraft(submission, manager);
      }

      const patch: Partial<BusinessSubmissionRow> = {
        status: decision.status,
        decisionNote: decision.note ?? null,
        decidedBy: actorId,
        ...(decision.outcome === undefined ? {} : { outcome: decision.outcome ?? null }),
        ...(decision.duplicateOfId === undefined
          ? {}
          : { duplicateOfId: decision.duplicateOfId ?? null }),
        // `needs_info` is a decision but not a terminal one, and the CHECK
        // constraint pairs `decided_at` with the two that are.
        decidedAt: decision.status === 'needs_info' ? null : new Date(),
        // Any decision replaces one that was waiting on the address.
        approvalHeldAt: null,
        approvalHeldBy: null,
        approvalHeldDecision: null,
        ...(effect.businessId === null ? {} : { businessId: effect.businessId }),
      };

      const row = await this.store.updateSubmission(submissionId, patch, manager);

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.submissionDecide,
          entityType: BUSINESS_ENTITY_TYPES.submission,
          entityId: submissionId,
          before: { status: submission.status, kind: submission.kind },
          after: {
            status: decision.status,
            businessId: effect.businessId,
            ...(decision.outcome === undefined ? {} : { outcome: decision.outcome }),
            ...(decision.note === undefined ? {} : { note: decision.note }),
          },
        },
        manager,
      );

      return { row, effect };
    });

    if (decided.row === undefined) {
      throw new SubmissionRejectedError('not_found', 'No such submission.');
    }

    // Events and notifications are published after the transaction commits: a
    // consumer that woke on a rolled-back claim would read a listing that is
    // not claimed.
    if (decided.effect.claimedBy !== null && decided.effect.businessId !== null) {
      await this.events.claimed(decided.effect.businessId, decided.effect.claimedBy, actorId);
    } else if (decided.effect.businessId !== null && decision.status === 'approved') {
      await this.events.updated({
        businessId: decided.effect.businessId,
        change: 'listing',
        actorId,
        byAdmin: true,
      });
    }

    await this.announceDecision(decided.row, decision);
    return decided.row;
  }

  /**
   * An approval pressed before the contact address is proven (TASK-254).
   *
   * Stored, audited, and applied by `afterProven` the moment the link is
   * opened. The row stays `pending`. Two re-reads close the race with a link
   * opened while this was being written: whichever write lands second sees
   * both halves and publishes. A link that has expired is re-issued once, so
   * the merchant is never left holding nothing that works.
   */
  private async holdApproval(
    submission: BusinessSubmissionRow,
    decision: SubmissionDecision,
    actorId: string | null,
  ): Promise<BusinessSubmissionRow> {
    const held = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.updateSubmission(
        submission.id,
        {
          approvalHeldAt: new Date(),
          approvalHeldBy: actorId,
          approvalHeldDecision: { ...decision },
        },
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.submissionDecide,
          entityType: BUSINESS_ENTITY_TYPES.submission,
          entityId: submission.id,
          before: { status: submission.status, kind: submission.kind },
          after: { status: 'pending', held: 'approved', awaiting: 'email' },
        },
        manager,
      );
      return row;
    });
    if (held === undefined) {
      throw new SubmissionRejectedError('not_found', 'No such submission.');
    }

    // The link was opened while the hold was being written.
    if (held.emailVerifiedAt !== null) return this.afterProven(held);

    const expired = held.verifyExpiresAt === null || held.verifyExpiresAt.getTime() <= Date.now();
    if (expired && held.contactEmail !== null && held.submittedBy !== null) {
      await this.resendVerification(held.id, held.submittedBy).catch((error: unknown) => {
        this.logger.warn(
          `re-issuing the link for held submission ${held.id} failed: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      });
      return (await this.store.findSubmission(held.id)) ?? held;
    }
    return held;
  }

  /**
   * What approval *does*, per kind. The only branch on `kind` in this module.
   *
   * Returns the listing the submission ended up about — which for an `add` is
   * one that did not exist a moment ago — and, when a claim moved ownership,
   * the account that now holds it.
   */
  private async applyApproval(
    submission: BusinessSubmissionRow,
    decision: SubmissionDecision,
    actorId: string | null,
    manager: EntityManager,
  ): Promise<{ businessId: string | null; claimedBy: string | null }> {
    const payload = submission.payload as BusinessSubmissionPayload;

    switch (payload.kind) {
      case 'add': {
        // TASK-266: the listing was created `pending` at intake. Approval
        // publishes that row, with whatever its owner prepared meanwhile.
        if (submission.businessId !== null) {
          const existing = await this.store.findById(submission.businessId, manager);
          if (existing === undefined) {
            throw new SubmissionRejectedError('not_found', 'No such business.');
          }
          await this.store.update(submission.businessId, { status: 'published' }, manager);
          return { businessId: submission.businessId, claimedBy: null };
        }

        // A submission made before TASK-266 has no listing yet.
        const created = await this.businesses.create(
          {
            name: payload.name,
            categoryIds: payload.categoryIds,
            address: payload.address,
            coordinates: payload.coordinates,
            locationId: payload.locationId ?? null,
            phone: payload.phone ?? null,
            website: payload.website ?? null,
            email: payload.contactEmail,
            ownerUserId: submission.submittedBy,
            status: 'published',
          },
          actorId,
          manager,
        );

        if (submission.submittedBy !== null) {
          await this.grantOwner(created.id, submission.submittedBy, actorId);
        }
        return { businessId: created.id, claimedBy: submission.submittedBy };
      }

      case 'claim': {
        const businessId = payload.businessId;
        const existing = await this.store.findById(businessId, manager);
        if (existing === undefined) {
          throw new SubmissionRejectedError('not_found', 'No such business.');
        }
        if (existing.ownerUserId !== null) {
          throw new SubmissionRejectedError(
            'already_claimed',
            'That listing has already been claimed.',
          );
        }
        if (submission.submittedBy === null) {
          throw new SubmissionRejectedError(
            'invalid',
            'That claim was made by an account that no longer exists.',
          );
        }

        await this.store.update(
          businessId,
          { ownerUserId: submission.submittedBy, claimedAt: new Date() },
          manager,
        );
        await this.grantOwner(businessId, submission.submittedBy, actorId);
        return { businessId, claimedBy: submission.submittedBy };
      }

      case 'transfer': {
        const businessId = payload.businessId;
        const existing = await this.store.findById(businessId, manager);
        if (existing === undefined) {
          throw new SubmissionRejectedError('not_found', 'No such business.');
        }

        await this.store.update(
          businessId,
          { ownerUserId: payload.toUserId, claimedAt: new Date() },
          manager,
        );
        // The outgoing owner loses the grant and the incoming one gains it.
        // Order matters only in that both must happen; the transaction is what
        // guarantees that.
        if (existing.ownerUserId !== null) {
          await this.revokeOwner(businessId, existing.ownerUserId, actorId);
        }
        await this.grantOwner(businessId, payload.toUserId, actorId);
        return { businessId, claimedBy: payload.toUserId };
      }

      case 'relinquish': {
        const businessId = payload.businessId;
        const existing = await this.store.findById(businessId, manager);
        if (existing === undefined) {
          throw new SubmissionRejectedError('not_found', 'No such business.');
        }

        await this.store.update(businessId, { ownerUserId: null, claimedAt: null }, manager);
        if (existing.ownerUserId !== null) {
          await this.revokeOwner(businessId, existing.ownerUserId, actorId);
        }
        return { businessId, claimedBy: null };
      }

      case 'name_change': {
        await this.businesses.rename(payload.businessId, payload.name, actorId);
        return { businessId: payload.businessId, claimedBy: null };
      }

      case 'rebrand': {
        // Feature map §8's "new-listing vs existing decision". The
        // administrator's call wins over the business's preference — that is
        // why the two are separate fields.
        const outcome = decision.outcome ?? payload.preferredOutcome;
        if (outcome === 'update_existing') {
          await this.businesses.rename(payload.businessId, payload.name, actorId);
          if (payload.categoryIds !== undefined && payload.categoryIds.length > 0) {
            await this.businesses.setCategories(
              payload.businessId,
              payload.categoryIds,
              payload.categoryIds[0] as string,
              actorId,
            );
          }
          return { businessId: payload.businessId, claimedBy: null };
        }

        const previous = await this.store.findById(payload.businessId, manager);
        const created = await this.businesses.create(
          {
            name: payload.name,
            categoryIds:
              payload.categoryIds !== undefined && payload.categoryIds.length > 0
                ? payload.categoryIds
                : await this.store.categoryIdsOf(payload.businessId, manager),
            address: previous?.address ?? null,
            locationId: previous?.locationId ?? null,
            phone: previous?.phone ?? null,
            website: previous?.website ?? null,
            ownerUserId: previous?.ownerUserId ?? null,
            status: 'published',
          },
          actorId,
          manager,
        );
        // The old listing is closed permanently rather than removed: people
        // searching for the former name must still find out what happened.
        await this.store.insertClosure(
          {
            businessId: payload.businessId,
            kind: 'permanent',
            startsOn: today(),
            endsOn: null,
            reason: `Rebranded as ${payload.name}`,
            status: 'approved',
            decidedBy: actorId,
            decidedAt: new Date(),
          },
          manager,
        );
        if (previous?.ownerUserId != null) {
          await this.grantOwner(created.id, previous.ownerUserId, actorId);
        }
        return { businessId: created.id, claimedBy: null };
      }

      case 'relocation': {
        const outcome = decision.outcome ?? payload.preferredOutcome;
        if (outcome === 'update_existing') {
          await this.businesses.update(
            payload.businessId,
            {
              address: payload.address,
              coordinates: payload.coordinates,
              locationId: payload.locationId ?? null,
            },
            actorId,
          );
          return { businessId: payload.businessId, claimedBy: null };
        }

        const previous = await this.store.findById(payload.businessId, manager);
        const created = await this.businesses.create(
          {
            name: previous?.name ?? 'Relocated business',
            categoryIds: await this.store.categoryIdsOf(payload.businessId, manager),
            address: payload.address,
            coordinates: payload.coordinates,
            locationId: payload.locationId ?? null,
            phone: previous?.phone ?? null,
            website: previous?.website ?? null,
            ownerUserId: previous?.ownerUserId ?? null,
            status: 'published',
          },
          actorId,
          manager,
        );
        await this.store.insertClosure(
          {
            businessId: payload.businessId,
            kind: 'permanent',
            startsOn: today(),
            endsOn: null,
            reason: 'Relocated',
            status: 'approved',
            decidedBy: actorId,
            decidedAt: new Date(),
          },
          manager,
        );
        if (previous?.ownerUserId != null) {
          await this.grantOwner(created.id, previous.ownerUserId, actorId);
        }
        return { businessId: created.id, claimedBy: null };
      }
    }
  }

  /*
   * -------------------------------------------------------------------- reads
   */

  async get(id: string): Promise<BusinessSubmissionRow> {
    const row = await this.store.findSubmission(id);
    if (row === undefined) throw new SubmissionRejectedError('not_found', 'No such submission.');
    return row;
  }

  /**
   * The listings this submission might duplicate, scored now (`BIZ-2`).
   *
   * **Only `add` has an answer, and that is the whole rule.** Every other kind
   * names an existing `businessId` — a claim, a transfer, a relocation — so
   * "which listing is this a duplicate of" is a question with no content: the
   * listing is already there. An empty list for those kinds is correct, and the
   * console says which case it is looking at rather than showing an empty table.
   *
   * The `configContext` is resolved the way intake resolves it, from the
   * payload's own location, so the thresholds an operator sees are the ones
   * that apply to this submission rather than the platform defaults.
   */
  async suggestionsFor(id: string): Promise<{
    items: DuplicateSuggestion[];
    recordedDuplicateOfId: string | null;
    recordedScore: number | null;
  }> {
    const submission = await this.get(id);
    const recorded = {
      recordedDuplicateOfId: submission.duplicateOfId,
      recordedScore: submission.duplicateScore,
    };

    const payload = submission.payload as BusinessSubmissionPayload;
    if (payload.kind !== 'add') return { items: [], ...recorded };

    const context = await this.businesses.configContext(payload.locationId ?? null);
    const items = await this.duplicates.suggestionsFor(
      { name: payload.name, coordinates: payload.coordinates, phone: payload.phone ?? null },
      submission.duplicateOfId,
      context,
      submission.businessId,
    );

    return { items, ...recorded };
  }

  async listForUser(
    submittedBy: string,
    limit: number,
    offset: number,
  ): Promise<{ items: BusinessSubmissionRow[]; total: number }> {
    return this.store.listSubmissions({ submittedBy, limit, offset });
  }

  async list(filter: {
    status?: SubmissionStatus;
    kind?: BusinessSubmissionKind;
    businessId?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: BusinessSubmissionRow[]; total: number }> {
    return this.store.listSubmissions(filter);
  }

  /** The submitter withdrawing their own request. */
  async withdraw(id: string, submittedBy: string): Promise<BusinessSubmissionRow> {
    const submission = await this.store.findSubmission(id);
    if (submission === undefined || submission.submittedBy !== submittedBy) {
      throw new SubmissionRejectedError('not_found', 'No such submission.');
    }
    if (TERMINAL_SUBMISSION_STATUSES.includes(submission.status)) {
      throw new SubmissionRejectedError('decided', 'That submission has already been decided.');
    }

    await this.closeDraft(submission);
    const row = await this.store.updateSubmission(id, {
      status: 'withdrawn',
      // The CHECK pairs `decided_at` with `approved` and `rejected` only, so a
      // withdrawal deliberately leaves it null: nobody decided anything.
      verifyTokenHash: null,
      verifyExpiresAt: null,
    });
    if (row === undefined) throw new SubmissionRejectedError('not_found', 'No such submission.');
    return row;
  }

  /*
   * ------------------------------------------------------------------ helpers
   */

  /** Refuse a submission whose subject cannot take it. */
  private async assertSubject(kind: BusinessSubmissionKind, businessId: string): Promise<void> {
    const business = await this.store.findById(businessId);
    if (business === undefined) {
      throw new SubmissionRejectedError('not_found', 'No such business.');
    }

    if (kind === 'claim' && business.ownerUserId !== null) {
      throw new SubmissionRejectedError(
        'already_claimed',
        'That listing has already been claimed. Report it if that is wrong.',
      );
    }

    // One open request of a kind per listing. Two pending claims on one listing
    // is a race an administrator should not have to arbitrate twice.
    if (await this.store.hasOpenSubmission(businessId, [kind])) {
      throw new SubmissionRejectedError(
        'already_pending',
        'There is already an open request of that kind on this listing.',
      );
    }
  }

  /**
   * The `business.owner` grant, outside the submission's transaction.
   *
   * `RbacService.grant` opens a transaction of its own to write its
   * `admin_audit` row, and nesting one inside this manager would join the outer
   * one silently — which is fine — but it also invalidates the RBAC cache after
   * committing, and a cache cleared before the claim commits could be refilled
   * from the old state. Calling it as its own unit is the honest arrangement;
   * the failure mode it leaves is a claim with no grant, which is visible in
   * the dashboard and fixable from `/businesses/:id/team`.
   */
  /**
   * A withdrawn or rejected `add` will never go live, so its listing — made
   * `pending` at intake (TASK-266) — becomes `rejected`. Only while it is
   * still `pending`: anything else was decided by somebody else.
   */
  private async closeDraft(
    submission: BusinessSubmissionRow,
    manager?: EntityManager,
  ): Promise<void> {
    if (submission.kind !== 'add' || submission.businessId === null) return;
    const listing = await this.store.findById(submission.businessId, manager);
    if (listing?.status !== 'pending') return;
    await this.store.update(submission.businessId, { status: 'rejected' }, manager);
  }

  private async grantOwner(
    businessId: string,
    userId: string,
    actorId: string | null,
  ): Promise<void> {
    try {
      await this.rbac.grant({ userId, role: OWNER_ROLE, scopeId: businessId }, actorId);
    } catch (error) {
      // `already_granted` is a legitimate outcome — a transfer back to a
      // previous owner, or a retried decision — and must not fail the claim.
      this.logger.warn(
        `owner grant on ${businessId} for ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async revokeOwner(
    businessId: string,
    userId: string,
    actorId: string | null,
  ): Promise<void> {
    const assignments = await this.rbac.assignmentsAt(businessId);
    const owned = assignments.find(
      (assignment) => assignment.userId === userId && assignment.role === OWNER_ROLE,
    );
    if (owned === undefined) return;

    try {
      await this.rbac.revoke(owned.id, actorId, businessId);
    } catch (error) {
      this.logger.warn(
        `owner revoke on ${businessId} for ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** The listing's name as the submitter knows it: the payload's, else the row's. */
  private async nameOf(submission: BusinessSubmissionRow): Promise<string> {
    const payload = submission.payload as { name?: unknown };
    if (typeof payload.name === 'string' && payload.name.length > 0) return payload.name;
    if (submission.businessId === null) return 'your business';
    return (await this.store.findById(submission.businessId))?.name ?? 'your business';
  }

  /** Feature map §8's "email verify". Enqueued, never awaited on a provider. */
  private async sendVerification(
    submission: BusinessSubmissionRow,
    payload: BusinessSubmissionPayload,
    token: string,
    ttlHours: number,
  ): Promise<void> {
    if (submission.contactEmail === null) return;

    const businessName =
      'name' in payload && typeof payload.name === 'string'
        ? payload.name
        : submission.businessId === null
          ? 'your business'
          : ((await this.store.findById(submission.businessId))?.name ?? 'your business');

    const base = await this.config.get('notification.web_base_url');

    try {
      await this.notifications.trigger({
        templateKey: 'business.submission_verify',
        recipients: [{ email: submission.contactEmail }],
        variables: {
          businessName,
          verifyUrl: `${base.replace(/\/$/u, '')}/businesses/verify?token=${token}`,
          expiresInHours: ttlHours,
        },
        // The submission id rather than the token: a retried request must
        // enqueue once, and the token changes on every resend.
        idempotencyKey: `business.submission_verify:${submission.id}:${submission.updatedAt.getTime()}`,
        channels: ['email'],
      });
    } catch (error) {
      // A submission that exists with no email sent is recoverable — the
      // resend endpoint — and losing the submission because the notification
      // engine was unreachable is not.
      this.logger.error(
        `failed to send the verification link for submission ${submission.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** Feature map §32's `business.approval`, on every terminal decision. */
  private async announceDecision(
    submission: BusinessSubmissionRow,
    decision: SubmissionDecision,
  ): Promise<void> {
    if (submission.submittedBy === null) return;

    try {
      /*
       * TASK-267 (PRD §12 q1487): the template had no copy until now, so these
       * are the variables it declares. One flag per outcome, because the
       * renderer has no `eq` helper; the button opens the listing's dashboard
       * when there is one, else "My submissions".
       */
      const base = (await this.config.get('notification.business_base_url')).replace(/\/+$/u, '');
      const dashboardUrl =
        submission.businessId !== null && decision.status !== 'rejected'
          ? `${base}/b/${submission.businessId}`
          : `${base}/start`;
      await this.notifications.trigger({
        templateKey: 'business.approval',
        recipients: [{ userId: submission.submittedBy }],
        variables: {
          businessName: await this.nameOf(submission),
          approved: decision.status === 'approved',
          rejected: decision.status === 'rejected',
          needsInfo: decision.status === 'needs_info',
          isAdd: submission.kind === 'add',
          note: decision.note ?? '',
          dashboardUrl,
        },
        idempotencyKey: `business.approval:${submission.id}:${decision.status}`,
      });
    } catch (error) {
      this.logger.error(
        `failed to announce the decision on submission ${submission.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function equalHashes(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Today's date as `YYYY-MM-DD` in UTC — a closure's start, not an instant. */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}
