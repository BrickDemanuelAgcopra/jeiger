/* oxlint-disable no-await-in-loop -- closing, cancelling and sweeping act on one
   row lock at a time on purpose, and each refund calls Stripe. */
/**
 * The organizer's side of fundraising — "Enable" in feature map §14 row 6, the
 * donations half of §28 row 4's Money page — and the campaign's lifecycle
 * (P103b; ADR-151 §2, §4).
 *
 * Every route here is an **editor**'s of the event (`EVENT_RSVPS.roleOf`), and
 * an event somebody does not run answers 404 — the ticket routes' posture. The
 * writes carry `@Requires('event.create.fundraising')`: §29 sells running a
 * fundraiser, which the `fundraising` flag gates (q1041). Every write is
 * audited.
 *
 * ## The campaign
 *
 * One per `fundraising` event: a goal, a currency and a deadline, set again as
 * often as the organizer likes **while it is active**. The deadline is in the
 * future and within `fundraising.max_duration_days`; the **currency** is fixed
 * once anybody has given, because a campaign's money is one currency. Moving
 * the deadline moves every open pledge's reminder with it.
 *
 * ## Closing
 *
 * At the deadline (a delayed job, and the sweep behind it) or early by the
 * organizer. Nothing new is taken, open pledges **expire**, and the payout is
 * due `fundraising.payout_delay_hours` later.
 *
 * ## Cancelling
 *
 * When the event is cancelled before the payout was claimed: open pledges are
 * cancelled and every collected donation is **refunded in full, fee included**
 * (q1039) — the money was given to something that is not going to happen. A
 * refund that fails is retried by the sweep. After the payout, nothing is
 * refunded automatically: the money is the organizer's.
 *
 * ## Refunds
 *
 * Of one paid donation, while the campaign has not been paid out (q1038) —
 * `DonationSettlementService.refund`'s hold, Stripe, then the row.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  canTransitionFundraisingCampaign,
  canTransitionPledge,
  pledgeReminderAt,
  type FundraisingCampaign,
  type FundraisingCampaignInput,
  type FundraisingSummary,
  type FundraisingTransitionActor,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { RsvpRejectedError } from '../rsvp-errors.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { minorUnits } from '../tickets/ticket.store.js';
import { DonationSettlementService } from './donation-settlement.service.js';
import type { FundraisingCampaignRow } from './fundraising.entity.js';
import { FundraisingPayoutService } from './fundraising-payout.service.js';
import { FundraisingNotifier } from './fundraising-notifier.service.js';
import { FundraisingStore } from './fundraising.store.js';
import { FundraisingTimers, type FundraisingTimerJob } from './fundraising-timers.service.js';
import {
  toCampaignView,
  toOrganizerDonationRow,
  toOrganizerPledgeRow,
} from './fundraising-views.mapper.js';

/** How many donations and pledges the organizer's page lists. */
export const FUNDRAISING_SUMMARY_LIMIT = 500;

/** A refund hold older than this is a crash between Stripe and the row. */
const STUCK_REFUND_MS = 60 * 60_000;

/** How long after a checkout the sweep first asks the ledger about it. */
const SETTLE_GRACE_MS = 10 * 60_000;

/** What one sweep pass did. */
export interface FundraisingSweepResult {
  readonly acted: number;
  readonly more: boolean;
}

@Injectable()
export class FundraisingCampaignService {
  private readonly logger = new Logger(FundraisingCampaignService.name);

  constructor(
    private readonly store: FundraisingStore,
    private readonly settlement: DonationSettlementService,
    private readonly payouts: FundraisingPayoutService,
    private readonly timers: FundraisingTimers,
    private readonly notifier: FundraisingNotifier,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  /* --------------------------------------------------------------- organizer */

  /** Set (or reset) the event's campaign. */
  async put(
    actor: RsvpActor,
    eventId: string,
    input: FundraisingCampaignInput,
    now: Date = new Date(),
  ): Promise<FundraisingCampaign> {
    const facts = await this.assertEditor(actor, eventId);
    if (facts.type !== 'fundraising') {
      throw new RsvpRejectedError(
        'fundraising_not_fundraising_event',
        'Only a fundraising event can run a campaign.',
      );
    }
    if (facts.status === 'cancelled' || facts.status === 'archived') {
      throw new RsvpRejectedError('fundraising_campaign_closed', 'This event has ended.');
    }
    const context = configContextOf(actor);
    const deadline = new Date(input.deadline);
    const maxDays = await this.config.get('fundraising.max_duration_days', context);
    if (
      deadline.getTime() <= now.getTime() ||
      deadline.getTime() > now.getTime() + maxDays * 86_400_000
    ) {
      throw new RsvpRejectedError(
        'fundraising_deadline_invalid',
        `The deadline must be in the future and within ${maxDays} days.`,
        { maxDays },
      );
    }
    const reminderHours = await this.config.get('fundraising.pledge_reminder_hours', context);

    const campaignId = await this.store.transaction(async (manager) => {
      const existing = await this.store.findCampaignByEvent(eventId, manager);
      if (existing === null) {
        const created = await this.store.insertCampaign(manager, {
          eventId,
          goalMinor: String(input.goalMinor),
          currency: input.currency,
          deadline,
          updatedBy: actor.userId,
        });
        await this.audit.record(
          {
            actorId: actor.userId,
            action: 'event.fundraising.set',
            entityType: 'event_fundraising_campaign',
            entityId: created.id,
            before: null,
            after: { ...input },
          },
          manager,
        );
        return created.id;
      }
      const campaign = await this.store.findCampaignForUpdate(manager, existing.id);
      if (campaign?.status !== 'active') {
        throw new RsvpRejectedError('fundraising_campaign_closed', 'This campaign has closed.');
      }
      if (campaign.currency !== input.currency) {
        const any = await this.store.donationsForCampaign(campaign.id, 1);
        if (any.length > 0) {
          throw new RsvpRejectedError(
            'fundraising_currency_locked',
            'The currency cannot change once somebody has given.',
          );
        }
      }
      await this.store.patchCampaign(manager, campaign.id, {
        goalMinor: String(input.goalMinor),
        currency: input.currency,
        deadline,
        updatedBy: actor.userId,
      });
      if (deadline.getTime() !== campaign.deadline.getTime()) {
        await this.store.rescheduleReminders(
          manager,
          campaign.id,
          pledgeReminderAt(deadline, reminderHours, now),
        );
      }
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'event.fundraising.set',
          entityType: 'event_fundraising_campaign',
          entityId: campaign.id,
          before: {
            goalMinor: minorUnits(campaign.goalMinor),
            currency: campaign.currency,
            deadline: campaign.deadline.toISOString(),
          },
          after: { ...input },
        },
        manager,
      );
      return campaign.id;
    });

    await this.timers.scheduleClose(campaignId, deadline, now);
    return this.viewOf(campaignId);
  }

  /** Close the campaign before its deadline. */
  async closeEarly(
    actor: RsvpActor,
    eventId: string,
    now: Date = new Date(),
  ): Promise<FundraisingCampaign> {
    await this.assertEditor(actor, eventId);
    const campaign = await this.campaignOf(eventId);
    if (campaign.status !== 'active') {
      throw new RsvpRejectedError('fundraising_campaign_closed', 'This campaign has closed.');
    }
    await this.close(campaign.id, 'organizer', actor.userId, 'closed_early', now);
    return this.viewOf(campaign.id);
  }

  /** Refund one paid donation, while the campaign has not been paid out. */
  async refund(
    actor: RsvpActor,
    eventId: string,
    donationId: string,
    reason: string,
    now: Date = new Date(),
  ): Promise<void> {
    await this.assertEditor(actor, eventId);
    const donation = await this.store.findDonation(donationId);
    if (donation?.eventId !== eventId) {
      throw new RsvpRejectedError('fundraising_donation_not_found', 'No such donation.');
    }
    const refunded = await this.settlement.refund(
      donationId,
      { actorType: 'organizer', actorId: actor.userId, reason, feeRefundable: null },
      now,
    );
    await this.audit.record({
      actorId: actor.userId,
      action: 'event.donation.refund',
      entityType: 'event_donation',
      entityId: donationId,
      before: { status: 'paid' },
      after: { status: 'refunded', amountMinor: refunded.amountMinor, reason },
    });
  }

  /** §28 row 4's donations half. */
  async summary(actor: RsvpActor, eventId: string): Promise<FundraisingSummary> {
    await this.assertEditor(actor, eventId);
    const campaign = await this.campaignOf(eventId);
    const [totals, donations, pledges, blockedReason] = await Promise.all([
      this.store.totalsFor(campaign.id, minorUnits(campaign.goalMinor)),
      this.store.donationsForCampaign(campaign.id, FUNDRAISING_SUMMARY_LIMIT),
      this.store.pledgesForCampaign(campaign.id, FUNDRAISING_SUMMARY_LIMIT),
      this.payouts.blockedReason(campaign),
    ]);
    // Only people who did not ask to stay anonymous are ever looked up.
    const named = new Set<string>();
    for (const row of donations) if (!row.anonymous && row.donorUserId) named.add(row.donorUserId);
    for (const row of pledges)
      if (!row.anonymous && row.pledgerUserId) named.add(row.pledgerUserId);
    const names = named.size === 0 ? new Map() : await this.names.displayNamesOf([...named]);
    return {
      campaign: toCampaignView(campaign, totals),
      feeMinor: totals.feeMinor,
      refundedMinor: totals.refundedMinor,
      chargedBackMinor: totals.chargedBackMinor,
      pendingMinor: totals.pendingMinor,
      payout: {
        status: campaign.payoutStatus,
        dueAt: campaign.payoutDueAt?.toISOString() ?? null,
        paidOutAt: campaign.paidOutAt?.toISOString() ?? null,
        amountMinor:
          campaign.payoutAmountMinor === null ? null : minorUnits(campaign.payoutAmountMinor),
        blockedReason,
      },
      donations: donations.map((row) => toOrganizerDonationRow(row, names)),
      pledges: pledges.map((row) => toOrganizerPledgeRow(row, names)),
    };
  }

  /* --------------------------------------------------------------- lifecycle */

  /** The delayed job: close a campaign whose deadline is the instant it was scheduled for. */
  async closeDue(job: FundraisingTimerJob, now: Date = new Date()): Promise<boolean> {
    const campaign = await this.store.findCampaign(job.id);
    if (campaign?.status !== 'active' || campaign.deadline.getTime() !== job.dueAt) return false;
    if (campaign.deadline.getTime() > now.getTime()) return false;
    return this.close(campaign.id, 'system', null, 'deadline', now);
  }

  /** Close: nothing new is taken, open pledges expire, the payout is scheduled. */
  async close(
    campaignId: string,
    actorType: FundraisingTransitionActor,
    actorId: string | null,
    reason: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    // The global row: a close at the deadline has nobody's region to read, and
    // the payout delay is a refund window that should not depend on who closed it.
    const delayHours = await this.config.get('fundraising.payout_delay_hours');
    const payoutDueAt = new Date(now.getTime() + delayHours * 3_600_000);

    const closed = await this.store.transaction(async (manager) => {
      const campaign = await this.store.findCampaignForUpdate(manager, campaignId);
      if (campaign === null || !canTransitionFundraisingCampaign(campaign.status, 'closed')) {
        return false;
      }
      if (campaign.status !== 'active') return false;
      await this.store.transitionCampaign(manager, campaign, 'closed', actorType, actorId, reason, {
        closedAt: now,
        payoutDueAt,
      });
      for (const pledge of await this.store.openPledgesOf(campaignId, manager)) {
        if (!canTransitionPledge(pledge.status, 'expired')) continue;
        await this.store.transitionPledge(
          manager,
          pledge,
          'expired',
          'system',
          null,
          'campaign_closed',
        );
      }
      return true;
    });
    if (closed) await this.timers.schedulePayout(campaignId, payoutDueAt, now);
    return closed;
  }

  /** The event was cancelled: stop, and give the money back unless it has been paid out. */
  async cancelForEvent(eventId: string, now: Date = new Date()): Promise<number> {
    const peek = await this.store.findCampaignByEvent(eventId);
    if (peek === null) return 0;
    const cancelled = await this.store.transaction(async (manager) => {
      const campaign = await this.store.findCampaignForUpdate(manager, peek.id);
      if (campaign === null || !canTransitionFundraisingCampaign(campaign.status, 'cancelled')) {
        return false;
      }
      if (campaign.payoutStatus === 'pending' || campaign.payoutStatus === 'paid') {
        this.logger.warn(
          `event ${eventId} was cancelled after campaign ${campaign.id} was paid out; nothing refunded`,
        );
        return false;
      }
      await this.store.transitionCampaign(
        manager,
        campaign,
        'cancelled',
        'system',
        null,
        'event_cancelled',
        { cancelledAt: now, payoutDueAt: null },
      );
      for (const pledge of await this.store.openPledgesOf(campaign.id, manager)) {
        await this.store.transitionPledge(
          manager,
          pledge,
          'cancelled',
          'system',
          null,
          'event_cancelled',
        );
      }
      return true;
    });
    if (!cancelled) return 0;
    return this.refundCancelled(peek.id, FUNDRAISING_SUMMARY_LIMIT, now);
  }

  /**
   * One sweep pass: close what is due, settle or abandon open payments, remind
   * pledges, lift crashed refund holds, refund cancelled campaigns, pay out.
   */
  async sweep(now: Date, limit: number): Promise<FundraisingSweepResult> {
    let acted = 0;
    let more = false;

    const closing = await this.store.dueClosures(now, limit);
    more ||= closing.length === limit;
    for (const campaign of closing) {
      if (await this.close(campaign.id, 'system', null, 'deadline', now)) acted += 1;
    }

    const open = await this.store.stalePending(new Date(now.getTime() - SETTLE_GRACE_MS), limit);
    more ||= open.length === limit;
    for (const donation of open) {
      if (await this.settlement.settle(donation.id, now)) {
        acted += 1;
        continue;
      }
      const expiry = await this.config.get(
        'fundraising.checkout_expiry_minutes',
        donation.region === null ? {} : { region: donation.region },
      );
      if (donation.createdAt.getTime() + expiry * 60_000 <= now.getTime()) {
        if (await this.settlement.recordFailure(donation.id, 'abandoned')) acted += 1;
      }
    }

    const reminders = await this.store.dueReminders(now, limit);
    more ||= reminders.length === limit;
    for (const pledge of reminders) {
      const campaign = await this.store.findCampaign(pledge.campaignId);
      const sent = await this.store.transaction(async (manager) => {
        const locked = await this.store.findPledgeForUpdate(manager, pledge.id);
        if (locked?.status !== 'open' || locked.remindedAt !== null) return false;
        await this.store.patchPledge(manager, pledge.id, { remindedAt: now });
        return true;
      });
      if (sent && campaign?.status === 'active') {
        await this.notifier.pledgeReminder(pledge, campaign.deadline);
        acted += 1;
      }
    }

    const stuck = await this.store.stuckRefunds(new Date(now.getTime() - STUCK_REFUND_MS), limit);
    more ||= stuck.length === limit;
    for (const donation of stuck) {
      if (await this.settlement.releaseStuckRefund(donation.id)) acted += 1;
    }

    const owed = await this.store.owedOnCancelled(limit);
    more ||= owed.length === limit;
    for (const donation of owed) {
      if (await this.refundOne(donation.id, now)) acted += 1;
    }

    acted += await this.payouts.sweep(now, limit);
    return { acted, more };
  }

  /* ----------------------------------------------------------------- shared */

  private async refundCancelled(campaignId: string, limit: number, now: Date): Promise<number> {
    let refunded = 0;
    for (const donation of await this.store.paidDonationsOf(campaignId, limit)) {
      if (await this.refundOne(donation.id, now)) refunded += 1;
    }
    return refunded;
  }

  /** A cancelled campaign's refund: everything back, fee included. Never throws. */
  private async refundOne(donationId: string, now: Date): Promise<boolean> {
    try {
      await this.settlement.refund(
        donationId,
        { actorType: 'system', actorId: null, reason: 'event_cancelled', feeRefundable: true },
        now,
      );
      return true;
    } catch (error) {
      this.logger.error(
        `could not refund donation ${donationId} of a cancelled campaign: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }

  private async viewOf(campaignId: string): Promise<FundraisingCampaign> {
    const campaign = await this.store.findCampaign(campaignId);
    if (campaign === null) {
      throw new RsvpRejectedError('fundraising_campaign_not_found', 'No such campaign.');
    }
    const totals = await this.store.totalsFor(campaign.id, minorUnits(campaign.goalMinor));
    return toCampaignView(campaign, totals);
  }

  private async campaignOf(eventId: string): Promise<FundraisingCampaignRow> {
    const campaign = await this.store.findCampaignByEvent(eventId);
    if (campaign === null) {
      throw new RsvpRejectedError(
        'fundraising_campaign_not_found',
        'This event has no fundraising campaign.',
      );
    }
    return campaign;
  }

  /** An editor of the event, or a 404 that does not say which. */
  private async assertEditor(actor: RsvpActor, eventId: string) {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined || (await this.events.roleOf(actor.userId, eventId)) !== 'editor') {
      throw new RsvpRejectedError('not_found', 'No such event.');
    }
    return facts;
  }
}
