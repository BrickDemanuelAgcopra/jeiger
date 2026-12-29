/**
 * A campaign's life (P79 · `ADS-1`, `ADS-2`; `AD_CAMPAIGN_TRANSITIONS`).
 *
 * Every move is lock → re-read → ask the transition table → write + append the
 * log row → commit → announce, the P76 order. Three rules the routes rely on:
 *
 * 1. **An auction campaign is checked when it asks to spend, not when it is
 *    written.** A draft may be saved in a region nobody has priced; `submit`
 *    is where the budget bounds (`ads.budget_limits`), the bid floor
 *    (`fee_schedule`) and a billable advertiser (a billing member with a saved
 *    card) are required — the three things a postpaid campaign needs before it
 *    can run up a bill.
 * 2. **Content is reviewed; settings are not.** In `draft` or `rejected`
 *    everything may change. Once submitted, the creative and the subject are
 *    what the reviewer approved, so changing them means a new campaign
 *    (`creative_locked`); the bid, budgets, pacing, limits, targeting and end
 *    date remain the advertiser's to tune, re-checked against the same bounds.
 * 3. **A promotion's window starts when it goes live** (`promotionWindow`), so
 *    a slow review never eats into days somebody paid for.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  AD_CAMPAIGN_TERMINAL,
  canTransitionCampaign,
  isTimeZone,
  promotionWindow,
  type AdActor,
  type AdCampaignStatus,
  type AdCampaignWrite,
  type AdReviewReason,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { AD_BILLING, type AdBillingPort } from '../../commerce/ad-billing/ad-billing.port.js';
import { AdsAnnouncer, type AdCampaignChange } from '../ads.announcer.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore, type CampaignActor, type CampaignPatch } from '../ads.store.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';
import { AdPricingService } from './ad-pricing.service.js';
import { AdSubjectsService } from './ad-subjects.service.js';
import { AdvertiserService } from './advertiser.service.js';

/** The fields that were reviewed. Changing one after submission is a new campaign. */
const REVIEWED_FIELDS = [
  'subjectType',
  'subjectId',
  'headline',
  'body',
  'imageMediaId',
  'cta',
] as const;

@Injectable()
export class CampaignService {
  constructor(
    private readonly store: AdsStore,
    private readonly subjects: AdSubjectsService,
    private readonly pricing: AdPricingService,
    private readonly advertisers: AdvertiserService,
    private readonly announcer: AdsAnnouncer,
    private readonly audit: AuditService,
    private readonly config: ConfigStore,
    @Inject(AD_BILLING) private readonly billing: AdBillingPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  list(businessId: string): Promise<AdCampaignRow[]> {
    return this.store.campaignsOf(businessId);
  }

  async get(businessId: string, campaignId: string): Promise<AdCampaignRow> {
    const row = await this.store.findCampaign(campaignId);
    // Another business's campaign is the same 404 as none.
    if (row?.businessId !== businessId) {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    return row;
  }

  /* ------------------------------------------------------------- advertiser */

  async create(
    businessId: string,
    actorId: string,
    write: AdCampaignWrite,
  ): Promise<AdCampaignRow> {
    await this.subjects.assertOwned(businessId, write.subject);
    await this.subjects.assertImage(businessId, write.subject, write.creative.imageMediaId ?? null);
    const place = await this.subjects.placeOf(businessId);
    const currency = await this.pricing.currencyFor(place.region);

    const row = await this.store.transaction(async (manager) => {
      await this.store.ensureAdvertiser(manager, businessId);
      return this.store.insertCampaign(
        manager,
        {
          businessId,
          organizerUserId: null,
          organizationId: null,
          contractLineId: null,
          enterpriseProduct: null,
          kind: 'auction',
          status: 'draft',
          name: write.name,
          objective: write.objective,
          subjectType: write.subject.type,
          subjectId: write.subject.id,
          placements: [...write.placements],
          targeting: write.targeting,
          bidModel: write.bidModel,
          bidMinor: String(write.bidMinor),
          dailyBudgetMinor: String(write.dailyBudgetMinor),
          monthlyBudgetMinor:
            write.monthlyBudgetMinor == null ? null : String(write.monthlyBudgetMinor),
          pacing: write.pacing,
          impressionsPerDay: write.limits.impressionsPerDay,
          clicksPerDay: write.limits.clicksPerDay,
          currency,
          timezone: isTimeZone(place.timezone) ? place.timezone : 'UTC',
          region: place.region,
          startsAt: write.startsAt == null ? null : new Date(write.startsAt),
          endsAt: write.endsAt == null ? null : new Date(write.endsAt),
          packageId: null,
          priceMinor: null,
          durationDays: null,
          headline: write.creative.headline,
          body: write.creative.body ?? null,
          imageMediaId: write.creative.imageMediaId ?? null,
          cta: write.creative.cta,
          createdBy: actorId,
        },
        { type: 'advertiser', id: actorId },
      );
    });
    await this.announcer.changed(row, 'created', { type: 'user', id: actorId });
    return row;
  }

  async update(
    businessId: string,
    campaignId: string,
    actorId: string,
    write: AdCampaignWrite,
  ): Promise<AdCampaignRow> {
    const current = await this.get(businessId, campaignId);
    if (current.kind !== 'auction') {
      throw new AdsRejectedError(
        'invalid_transition',
        'A promotion is not edited; it runs as bought.',
      );
    }
    const patch = patchFrom(write);
    const editable = current.status === 'draft' || current.status === 'rejected';
    if (!editable) {
      if (!['active', 'paused', 'in_review'].includes(current.status)) {
        throw new AdsRejectedError(
          'invalid_transition',
          `A ${current.status} campaign cannot be changed.`,
        );
      }
      if (REVIEWED_FIELDS.some((field) => patch[field] !== current[field])) {
        throw new AdsRejectedError(
          'creative_locked',
          'The creative and the promoted subject were reviewed; create a new campaign to change them.',
        );
      }
      // Settings a live campaign may tune are held to the same bounds as a submission.
      await this.assertPriced(current, write);
    } else {
      await this.subjects.assertOwned(businessId, write.subject);
      await this.subjects.assertImage(
        businessId,
        write.subject,
        write.creative.imageMediaId ?? null,
      );
    }

    await this.store.transaction(async (manager) => {
      const locked = await this.lockOwned(manager, businessId, campaignId);
      if (locked.status !== current.status) {
        throw new AdsRejectedError(
          'invalid_transition',
          'The campaign changed; reload it and try again.',
        );
      }
      if (locked.status === 'rejected') {
        // Editing a rejected campaign is the way back to draft (the table's `rejected → draft`).
        await this.move(manager, locked, 'draft', { type: 'advertiser', id: actorId }, null, {
          ...patch,
          reviewStatus: 'pending',
          reviewNote: null,
        });
      } else {
        await this.store.patchCampaign(manager, campaignId, editable ? patch : settingsOnly(patch));
      }
    });
    await this.announcer.changed(current, 'updated', { type: 'user', id: actorId });
    return this.get(businessId, campaignId);
  }

  async submit(businessId: string, campaignId: string, actorId: string): Promise<AdCampaignRow> {
    const current = await this.get(businessId, campaignId);
    if (current.kind !== 'auction' || current.status !== 'draft') {
      throw new AdsRejectedError('invalid_transition', 'Only a draft campaign can be submitted.');
    }
    await this.subjects.assertOwned(businessId, {
      type: current.subjectType,
      id: current.subjectId,
    });
    await this.assertAllowedToAdvertise(current);
    await this.assertPriced(current, null);
    await this.advertisers.assertBillable(businessId);
    const auto = (await this.config.get('ads.review_mode')) === 'auto';

    await this.store.transaction(async (manager) => {
      const locked = await this.lockOwned(manager, businessId, campaignId);
      await this.move(manager, locked, 'in_review', { type: 'advertiser', id: actorId }, null);
      if (auto) {
        const reviewed = await this.lockOwned(manager, businessId, campaignId);
        await this.move(manager, reviewed, 'active', { type: 'system', id: null }, 'auto review', {
          reviewStatus: 'approved',
        });
      }
    });
    await this.announcer.changed(current, auto ? 'approved' : 'submitted', {
      type: 'user',
      id: actorId,
    });
    return this.get(businessId, campaignId);
  }

  async pause(businessId: string, campaignId: string, actorId: string): Promise<AdCampaignRow> {
    const campaign = await this.get(businessId, campaignId);
    if (campaign.kind !== 'auction') {
      throw new AdsRejectedError(
        'invalid_transition',
        'A promotion runs for the days it was bought.',
      );
    }
    return this.advertiserMove(businessId, campaignId, actorId, 'paused', 'paused');
  }

  async resume(businessId: string, campaignId: string, actorId: string): Promise<AdCampaignRow> {
    return this.advertiserMove(businessId, campaignId, actorId, 'active', 'resumed', 'paused');
  }

  /**
   * Cancel. A promotion cancelled **before it went live** is refunded in full —
   * nothing was delivered; one cancelled while running is not (PRD §12 q515).
   */
  async cancel(businessId: string, campaignId: string, actorId: string): Promise<AdCampaignRow> {
    const before = await this.get(businessId, campaignId);
    const refund =
      before.kind !== 'auction' &&
      before.status === 'in_review' &&
      before.paymentTransactionId !== null;
    const row = await this.advertiserMove(
      businessId,
      campaignId,
      actorId,
      'cancelled',
      'cancelled',
    );
    if (refund && before.paymentTransactionId !== null) {
      await this.billing.refund(before.paymentTransactionId, null);
    }
    return row;
  }

  /**
   * An organizer cancelling their own boost (P87a · `EVT-10`).
   *
   * The same decision as `cancel` — refunded in full while it has not gone
   * live, not once it is running (q515) — over the other owner column.
   * Somebody else's boost is the same 404 as none, so a campaign id cannot be
   * used to find out that one exists.
   */
  async cancelOwn(organizerUserId: string, campaignId: string): Promise<AdCampaignRow> {
    const before = await this.store.findCampaign(campaignId);
    if (before?.organizerUserId !== organizerUserId) {
      throw new AdsRejectedError('not_found', 'There is no such boost.');
    }
    const refund = before.status === 'in_review' && before.paymentTransactionId !== null;
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockCampaign(manager, campaignId);
      if (locked?.organizerUserId !== organizerUserId) {
        throw new AdsRejectedError('not_found', 'There is no such boost.');
      }
      await this.move(
        manager,
        locked,
        'cancelled',
        { type: 'advertiser', id: organizerUserId },
        null,
      );
      return locked;
    });
    await this.announcer.changed(row, 'cancelled', { type: 'user', id: organizerUserId });
    if (refund && before.paymentTransactionId !== null) {
      await this.billing.refund(before.paymentTransactionId, null);
    }
    return (await this.store.findCampaign(campaignId)) ?? row;
  }

  /* ------------------------------------------------------------------ admin */

  /**
   * Approve or reject a submitted campaign or paid promotion (feature map
   * §26 "moderation", "approval"). Rejecting a paid promotion refunds it and
   * closes it; an auction campaign goes back to its owner to edit.
   */
  async review(
    campaignId: string,
    adminId: string,
    approve: boolean,
    note: string | null,
    now = new Date(),
    /** TASK-319 · the rule a rejection names; `other` when the reviewer chose none. */
    reason: AdReviewReason | null = null,
  ): Promise<AdCampaignRow> {
    const decided = await this.store.transaction(async (manager) => {
      const locked = await this.lockAny(manager, campaignId);
      if (locked.status !== 'in_review') {
        throw new AdsRejectedError(
          'invalid_transition',
          `A ${locked.status} campaign is not awaiting review.`,
        );
      }
      const actor: CampaignActor = { type: 'admin', id: adminId };
      if (approve) {
        const window =
          locked.kind === 'auction' || locked.durationDays === null
            ? {}
            : promotionWindow(now, locked.durationDays);
        await this.move(manager, locked, 'active', actor, note, {
          reviewStatus: 'approved',
          reviewNote: note,
          reviewReason: null,
          ...window,
        });
      } else {
        if (note === null) {
          throw new AdsRejectedError(
            'invalid_transition',
            'A rejection needs a reason the advertiser can act on.',
          );
        }
        await this.move(manager, locked, 'rejected', actor, note, {
          reviewStatus: 'rejected',
          reviewNote: note,
          reviewReason: reason ?? 'other',
        });
      }
      await this.audit.record(
        {
          actorId: adminId,
          action: approve ? 'ads.campaign.approve' : 'ads.campaign.reject',
          entityType: 'ad_campaign',
          entityId: campaignId,
          before: { status: locked.status },
          after: {
            status: approve ? 'active' : 'rejected',
            note,
            ...(approve ? {} : { reason: reason ?? 'other' }),
          },
        },
        manager,
      );
      return locked;
    });

    const row = await this.lockFreeRead(campaignId);
    if (!approve && decided.kind !== 'auction') {
      // Money for something that will never run goes back (the P76 rule).
      if (decided.paymentTransactionId !== null) {
        await this.billing.refund(decided.paymentTransactionId, adminId);
      }
      await this.store.transaction(async (manager) => {
        const locked = await this.lockAny(manager, campaignId);
        if (locked.status === 'rejected') {
          await this.move(
            manager,
            locked,
            'cancelled',
            { type: 'system', id: null },
            'refunded after rejection',
          );
        }
      });
    }
    await this.announcer.reviewed(row, approve, note);
    await this.announcer.changed(row, approve ? 'approved' : 'rejected', {
      type: 'admin',
      id: adminId,
    });
    return this.lockFreeRead(campaignId);
  }

  async suspend(campaignId: string, adminId: string, note: string): Promise<AdCampaignRow> {
    return this.adminMove(
      campaignId,
      adminId,
      'suspended',
      note,
      'ads.campaign.suspend',
      'suspended',
    );
  }

  async reinstate(campaignId: string, adminId: string, note: string): Promise<AdCampaignRow> {
    return this.adminMove(
      campaignId,
      adminId,
      'active',
      note,
      'ads.campaign.reinstate',
      'reinstated',
      'suspended',
    );
  }

  /**
   * TASK-320 · an administrator ends an **auction** campaign for good — the
   * move the transition table has always allowed and no route took. Spend
   * already accrued is still invoiced; ending never forgives it. A paid
   * promotion is not ended here: rejecting it in review refunds it, and what
   * a cancellation after it went live owes its buyer is undecided.
   */
  async cancelByAdmin(campaignId: string, adminId: string, note: string): Promise<AdCampaignRow> {
    const current = await this.lockFreeRead(campaignId);
    if (current.kind !== 'auction') {
      throw new AdsRejectedError(
        'invalid_transition',
        'A paid promotion is not cancelled here: reject it in review, which refunds it.',
      );
    }
    return this.adminMove(
      campaignId,
      adminId,
      'cancelled',
      note,
      'ads.campaign.cancel',
      'cancelled',
    );
  }

  /** Feature map §26 "ranking override": an administrator's quality score for a creative. */
  async setQuality(campaignId: string, adminId: string, quality: number): Promise<AdCampaignRow> {
    if (!(quality > 0 && quality <= 1)) {
      throw new AdsRejectedError('invalid_quality', 'Quality is a score above 0 and at most 1.');
    }
    await this.store.transaction(async (manager) => {
      const locked = await this.lockAny(manager, campaignId);
      await this.store.patchCampaign(manager, campaignId, { quality: quality.toFixed(3) });
      await this.audit.record(
        {
          actorId: adminId,
          action: 'ads.campaign.quality',
          entityType: 'ad_campaign',
          entityId: campaignId,
          before: { quality: Number(locked.quality) },
          after: { quality },
        },
        manager,
      );
    });
    return this.lockFreeRead(campaignId);
  }

  /** The system closes campaigns whose window has ended. */
  async completeDue(now: Date, limit: number): Promise<number> {
    const due = await this.store.dueToComplete(now, limit);
    let completed = 0;
    for (const id of due) {
      // oxlint-disable-next-line no-await-in-loop -- each campaign under its own lock.
      const moved = await this.store.transaction(async (manager) => {
        const locked = await this.store.lockCampaign(manager, id);
        if (locked === null || locked.endsAt === null || locked.endsAt > now) return null;
        if (!canTransitionCampaign(locked.status, 'completed', 'system')) return null;
        await this.move(manager, locked, 'completed', { type: 'system', id: null }, 'window ended');
        return locked;
      });
      if (moved !== null) {
        completed += 1;
        // oxlint-disable-next-line no-await-in-loop
        await this.announcer.changed(moved, 'completed', { type: 'system', id: null });
      }
    }
    return completed;
  }

  /** Every status move the campaign has made, for the console. */
  transitions(campaignId: string) {
    return this.store.transitionsOf(campaignId);
  }

  /* ---------------------------------------------------------------- private */

  /**
   * TASK-319 · `ads.restricted_category_ids`: a campaign whose subject is
   * filed under a restricted category, or under anything below one, is not
   * submitted. The list ships empty, and then nothing is asked at all.
   *
   * @throws AdsRejectedError `restricted_category`
   */
  private async assertAllowedToAdvertise(current: AdCampaignRow): Promise<void> {
    const restricted = await this.config.get('ads.restricted_category_ids');
    if (restricted.length === 0) return;
    const subject = { type: current.subjectType, id: current.subjectId };
    const listingId =
      subject.type === 'business' ? subject.id : await this.subjects.listingOf(subject);
    if (listingId === null) return;
    const lineage = await this.subjects.categoryLineageOf(listingId);
    if (lineage.some((id) => restricted.includes(id))) {
      throw new AdsRejectedError(
        'restricted_category',
        'Advertising is not offered for this kind of business.',
      );
    }
  }

  private async assertPriced(current: AdCampaignRow, write: AdCampaignWrite | null): Promise<void> {
    const bidModel = write?.bidModel ?? current.bidModel;
    const bidMinor = write?.bidMinor ?? Number(current.bidMinor);
    const daily = write?.dailyBudgetMinor ?? Number(current.dailyBudgetMinor);
    if (bidModel === null) return;
    await this.pricing.assertBudget(current.region, current.currency, daily);
    await this.pricing.assertBid(bidModel, bidMinor, current.region, current.currency, new Date());
  }

  private async advertiserMove(
    businessId: string,
    campaignId: string,
    actorId: string,
    to: AdCampaignStatus,
    change: AdCampaignChange,
    from?: AdCampaignStatus,
  ): Promise<AdCampaignRow> {
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.lockOwned(manager, businessId, campaignId);
      if (from !== undefined && locked.status !== from) {
        throw new AdsRejectedError('invalid_transition', `Only a ${from} campaign can do that.`);
      }
      await this.move(manager, locked, to, { type: 'advertiser', id: actorId }, null);
      return locked;
    });
    await this.announcer.changed(row, change, { type: 'user', id: actorId });
    return this.get(businessId, campaignId);
  }

  private async adminMove(
    campaignId: string,
    adminId: string,
    to: AdCampaignStatus,
    note: string,
    action: string,
    change: AdCampaignChange,
    from?: AdCampaignStatus,
  ): Promise<AdCampaignRow> {
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.lockAny(manager, campaignId);
      if (from !== undefined && locked.status !== from) {
        throw new AdsRejectedError('invalid_transition', `Only a ${from} campaign can do that.`);
      }
      await this.move(manager, locked, to, { type: 'admin', id: adminId }, note, {
        statusNote: note,
      });
      await this.audit.record(
        {
          actorId: adminId,
          action,
          entityType: 'ad_campaign',
          entityId: campaignId,
          before: { status: locked.status },
          after: { status: to, note },
        },
        manager,
      );
      return locked;
    });
    await this.announcer.changed(row, change, { type: 'admin', id: adminId });
    return this.lockFreeRead(campaignId);
  }

  /** Ask the table, then write. Every status change goes through here. */
  private async move(
    manager: EntityManager,
    campaign: AdCampaignRow,
    to: AdCampaignStatus,
    actor: CampaignActor,
    note: string | null,
    patch: CampaignPatch = {},
  ): Promise<void> {
    if (!canTransitionCampaign(campaign.status, to, actor.type as AdActor)) {
      throw new AdsRejectedError(
        'invalid_transition',
        AD_CAMPAIGN_TERMINAL.includes(campaign.status)
          ? `The campaign is ${campaign.status}.`
          : `A ${campaign.status} campaign cannot become ${to}.`,
      );
    }
    await this.store.transition(manager, campaign, to, actor, note, patch);
  }

  private async lockOwned(
    manager: EntityManager,
    businessId: string,
    campaignId: string,
  ): Promise<AdCampaignRow> {
    const locked = await this.store.lockCampaign(manager, campaignId);
    if (locked?.businessId !== businessId) {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    return locked;
  }

  private async lockAny(manager: EntityManager, campaignId: string): Promise<AdCampaignRow> {
    const locked = await this.store.lockCampaign(manager, campaignId);
    if (locked === null) throw new AdsRejectedError('not_found', 'There is no such campaign.');
    return locked;
  }

  private async lockFreeRead(campaignId: string): Promise<AdCampaignRow> {
    const row = await this.store.findCampaign(campaignId);
    if (row === null) throw new AdsRejectedError('not_found', 'There is no such campaign.');
    return row;
  }
}

/** The columns a write sets. */
function patchFrom(
  write: AdCampaignWrite,
): Required<
  Pick<
    CampaignPatch,
    | 'name'
    | 'objective'
    | 'subjectType'
    | 'subjectId'
    | 'placements'
    | 'targeting'
    | 'bidModel'
    | 'bidMinor'
    | 'dailyBudgetMinor'
    | 'monthlyBudgetMinor'
    | 'pacing'
    | 'impressionsPerDay'
    | 'clicksPerDay'
    | 'startsAt'
    | 'endsAt'
    | 'headline'
    | 'body'
    | 'imageMediaId'
    | 'cta'
  >
> {
  return {
    name: write.name,
    objective: write.objective,
    subjectType: write.subject.type,
    subjectId: write.subject.id,
    placements: [...write.placements],
    targeting: write.targeting,
    bidModel: write.bidModel,
    bidMinor: String(write.bidMinor),
    dailyBudgetMinor: String(write.dailyBudgetMinor),
    monthlyBudgetMinor: write.monthlyBudgetMinor == null ? null : String(write.monthlyBudgetMinor),
    pacing: write.pacing,
    impressionsPerDay: write.limits.impressionsPerDay,
    clicksPerDay: write.limits.clicksPerDay,
    startsAt: write.startsAt == null ? null : new Date(write.startsAt),
    endsAt: write.endsAt == null ? null : new Date(write.endsAt),
    headline: write.creative.headline,
    body: write.creative.body ?? null,
    imageMediaId: write.creative.imageMediaId ?? null,
    cta: write.creative.cta,
  };
}

/** A live campaign's tunable settings — everything but what was reviewed. */
function settingsOnly(patch: CampaignPatch): CampaignPatch {
  const copy: Record<string, unknown> = { ...patch };
  for (const field of REVIEWED_FIELDS) delete copy[field];
  // A live campaign's start has passed; only its end may move.
  delete copy['startsAt'];
  return copy as CampaignPatch;
}
