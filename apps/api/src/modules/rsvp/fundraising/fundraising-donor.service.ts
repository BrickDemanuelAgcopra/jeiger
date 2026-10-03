/**
 * The donor's side of fundraising — "Donate" in feature map §14 row 6, the
 * totals bar, the donor list and pledges (P103b; ADR-151 §2).
 *
 * ## The order a refusal is reported
 *
 * 1. **The event is one the caller may see** (404 otherwise, `EventAccess`'s
 *    answer through `EVENT_RSVPS.visibleTo`) and **it has a campaign**.
 * 2. **The campaign is taking money**: active and before its deadline.
 * 3. **The `fundraising` flag**, in the donor's own context. The flag gates
 *    `event.create.fundraising`, the *organizer's* capability; giving is not a
 *    capability §29 sells any tier of, so — the ticket checkout's rule (ADR-104
 *    §9) — the service asks the flag itself, which is what makes switching
 *    fundraising off in one country stop gifts there.
 * 4. **Payments are not frozen** for this account (`RESTRICTIONS`, fail-closed).
 * 5. **The amount** is within `fundraising.amount_limits` when that is set.
 * 6. **A named pledge** is the caller's own open pledge on this campaign.
 * 7. **The organizer can be paid** (`payouts_unavailable`), P76's rule.
 *
 * ## A donation is one payment
 *
 * The row is written `pending` first, then `DONATION_BILLING` opens the intent
 * and answers the client secret for the card the donor enters on the page — no
 * saved card is needed or used. A declined card is a `failed` donation; trying
 * again is a new donation, so every payment has its own row and the
 * `UNIQUE (transaction_id)` keeps one payment from ever being counted twice.
 *
 * ## Pledges
 *
 * A pledge is a promise with no card (q1037): at most one open pledge per person
 * per campaign, reminded `fundraising.pledge_reminder_hours` before the
 * deadline, kept by a donation that names it, and expired when the campaign
 * closes. Withdrawing one is the pledger's right at any time.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  donationTotal,
  pledgeReminderAt,
  type DonationCheckoutResult,
  type DonationInput,
  type Donation,
  type DonorList,
  type FundraisingView,
  type Pledge,
  type PledgeInput,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  DONATION_BILLING,
  DonationBillingRejectedError,
  type DonationBillingPort,
} from '../../commerce/donations/donation-billing.port.js';
import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { RESTRICTIONS, type RestrictionsPort } from '../../trust/enforcement/restriction.port.js';
import { RsvpRejectedError } from '../rsvp-errors.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { minorUnits } from '../tickets/ticket.store.js';
import { DonationSettlementService } from './donation-settlement.service.js';
import type { FundraisingCampaignRow } from './fundraising.entity.js';
import { FundraisingStore } from './fundraising.store.js';
import { FundraisingTimers } from './fundraising-timers.service.js';
import {
  toCampaignView,
  toDonationView,
  toDonorEntry,
  toPledgeView,
} from './fundraising-views.mapper.js';

/** One page of the public donor list. */
export const DONOR_LIST_PAGE_SIZE = 50;

@Injectable()
export class FundraisingDonorService {
  constructor(
    private readonly store: FundraisingStore,
    private readonly settlement: DonationSettlementService,
    private readonly timers: FundraisingTimers,
    @Inject(DONATION_BILLING) private readonly billing: DonationBillingPort,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(RESTRICTIONS) private readonly restrictions: RestrictionsPort,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly flags: FlagsService,
    private readonly resolver: EntitlementResolver,
    private readonly config: ConfigStore,
  ) {}

  /**
   * The campaign and its totals, for anybody who may see the event; the
   * caller's own donations and open pledge when there is a caller. Settles the
   * caller's own open payments on the way — the P86b wallet rule, so a lost
   * webhook costs a refresh.
   */
  async view(
    viewerId: string | null,
    actor: RsvpActor | null,
    eventId: string,
    now: Date = new Date(),
  ): Promise<FundraisingView> {
    const facts = await this.events.visibleTo(viewerId, eventId);
    if (facts === undefined) throw new RsvpRejectedError('not_found', 'No such event.');
    const campaign = await this.store.findCampaignByEvent(eventId);
    if (campaign === null) return { campaign: null, canDonate: false, mine: null };

    let mine: FundraisingView['mine'] = null;
    if (viewerId !== null) {
      let donations = await this.store.donationsOf(campaign.id, viewerId);
      const open = donations.filter((row) => row.status === 'pending' && row.transactionId);
      if (open.length > 0) {
        for (const row of open) {
          // oxlint-disable-next-line no-await-in-loop -- a person's own few open payments.
          await this.settlement.settle(row.id, now);
        }
        donations = await this.store.donationsOf(campaign.id, viewerId);
      }
      const pledge = await this.store.openPledgeOf(campaign.id, viewerId);
      mine = {
        donations: donations.map(toDonationView),
        pledge: pledge === null ? null : toPledgeView(pledge),
      };
    }
    const totals = await this.store.totalsFor(campaign.id, minorUnits(campaign.goalMinor));
    return {
      campaign: toCampaignView(campaign, totals),
      canDonate: actor !== null && isTaking(campaign, now) && (await this.flagOn(actor)),
      mine,
    };
  }

  /** The public donor list: names only for those who did not ask to stay anonymous. */
  async donors(viewerId: string | null, eventId: string, page: number): Promise<DonorList> {
    const facts = await this.events.visibleTo(viewerId, eventId);
    if (facts === undefined) throw new RsvpRejectedError('not_found', 'No such event.');
    const campaign = await this.store.findCampaignByEvent(eventId);
    if (campaign === null) return { items: [], total: 0 };
    const { items, total } = await this.store.donorList(
      campaign.id,
      DONOR_LIST_PAGE_SIZE,
      (page - 1) * DONOR_LIST_PAGE_SIZE,
    );
    const named = [
      ...new Set(
        items
          .filter((row) => !row.anonymous && row.donorUserId !== null)
          .map((row) => row.donorUserId as string),
      ),
    ];
    const names =
      named.length === 0 ? new Map<string, string>() : await this.names.displayNamesOf(named);
    return { items: items.map((row) => toDonorEntry(row, names)), total };
  }

  /** Give to the campaign: the row, then the intent, then the client secret. */
  async donate(
    actor: RsvpActor,
    eventId: string,
    input: DonationInput,
    now: Date = new Date(),
  ): Promise<DonationCheckoutResult> {
    const { campaign, payee } = await this.assertTaking(actor, eventId, input.amountMinor, now);
    if (input.pledgeId !== undefined) {
      const pledge = await this.store.findPledge(input.pledgeId);
      if (
        pledge?.campaignId !== campaign.id ||
        pledge.pledgerUserId !== actor.userId ||
        pledge.status !== 'open'
      ) {
        throw new RsvpRejectedError('fundraising_pledge_not_found', 'No such open pledge.');
      }
    }
    const region = actor.entitlement.country ?? null;
    const feeExempt = await this.hasFeeExemption(actor);
    const fee = await this.price(input.amountMinor, campaign.currency, region, feeExempt);

    const donation = await this.store.transaction(async (manager) => {
      const locked = await this.store.findCampaignForUpdate(manager, campaign.id);
      if (locked === null || !isTaking(locked, now)) {
        throw new RsvpRejectedError('fundraising_campaign_closed', 'This campaign has closed.');
      }
      return this.store.insertDonation(manager, {
        campaignId: campaign.id,
        eventId,
        donorUserId: actor.userId,
        payeeUserId: payee,
        anonymous: input.anonymous,
        currency: campaign.currency,
        region,
        amountMinor: String(input.amountMinor),
        feeMinor: String(fee.feeMinor),
        totalMinor: String(donationTotal(input.amountMinor, fee.feeMinor)),
        feeScheduleId: fee.feeScheduleId,
        feeExempt,
        pledgeId: input.pledgeId ?? null,
      });
    });

    let result;
    try {
      result = await this.billing.checkout({
        payerUserId: actor.userId,
        payeeUserId: payee,
        amount: donationTotal(input.amountMinor, fee.feeMinor),
        feeAmount: fee.feeMinor,
        feeScheduleId: fee.feeScheduleId,
        currency: campaign.currency,
        region,
        reference: donation.id,
        // One donation is one payment: a second try is a second donation.
        idempotencyKey: `donation:${donation.id}`,
        metadata: { event_id: eventId, campaign_id: campaign.id },
      });
    } catch (error) {
      // Nothing was charged; the row says so rather than sitting at pending.
      await this.settlement.recordFailure(donation.id, 'payment_not_started');
      if (error instanceof DonationBillingRejectedError) throw refusalOf(error);
      throw error;
    }

    await this.store.transaction((manager) =>
      this.store.patchDonation(manager, donation.id, { transactionId: result.transactionId }),
    );
    if (result.status === 'succeeded') {
      await this.settlement.markPaid(donation.id, now);
    } else if (result.status === 'cancelled') {
      await this.settlement.recordFailure(donation.id, 'payment_cancelled');
    } else {
      await this.timers.scheduleSettle(donation.id, now, now);
    }
    const after = (await this.store.findDonation(donation.id)) ?? donation;
    return {
      donation: toDonationView(after),
      transactionId: result.transactionId,
      clientSecret: result.status === 'succeeded' ? null : result.clientSecret,
    };
  }

  /** Promise to give. One open pledge per person per campaign. */
  async pledge(
    actor: RsvpActor,
    eventId: string,
    input: PledgeInput,
    now: Date = new Date(),
  ): Promise<Pledge> {
    const { campaign } = await this.assertTaking(actor, eventId, input.amountMinor, now, {
      payments: false,
    });
    const hours = await this.config.get(
      'fundraising.pledge_reminder_hours',
      configContextOf(actor),
    );
    const pledge = await this.store.transaction(async (manager) => {
      const locked = await this.store.findCampaignForUpdate(manager, campaign.id);
      if (locked === null || !isTaking(locked, now)) {
        throw new RsvpRejectedError('fundraising_campaign_closed', 'This campaign has closed.');
      }
      return this.store.insertPledge(manager, {
        campaignId: campaign.id,
        eventId,
        pledgerUserId: actor.userId,
        anonymous: input.anonymous,
        currency: campaign.currency,
        amountMinor: String(input.amountMinor),
        remindAt: pledgeReminderAt(locked.deadline, hours, now),
      });
    });
    if (pledge === null) {
      throw new RsvpRejectedError(
        'fundraising_pledge_exists',
        'You already have an open pledge. Withdraw it to make another.',
      );
    }
    return toPledgeView(pledge);
  }

  /** Withdraw the caller's open pledge. */
  async withdrawPledge(actor: RsvpActor, eventId: string): Promise<void> {
    const campaign = await this.store.findCampaignByEvent(eventId);
    if (campaign === null) {
      throw new RsvpRejectedError('fundraising_pledge_not_found', 'No such open pledge.');
    }
    const withdrawn = await this.store.transaction(async (manager) => {
      const open = await this.store.openPledgeOf(campaign.id, actor.userId, manager);
      if (open === null) return false;
      const locked = await this.store.findPledgeForUpdate(manager, open.id);
      if (locked?.status !== 'open') return false;
      await this.store.transitionPledge(
        manager,
        locked,
        'cancelled',
        'donor',
        actor.userId,
        'withdrawn',
      );
      return true;
    });
    if (!withdrawn) {
      throw new RsvpRejectedError('fundraising_pledge_not_found', 'No such open pledge.');
    }
  }

  /** `GET /me/donations`: everything the caller has given. */
  async mine(actor: RsvpActor): Promise<Donation[]> {
    return (await this.store.donationsForUser(actor.userId)).map(toDonationView);
  }

  /* ----------------------------------------------------------------- shared */

  /** Steps 1–7 of the header, in order. A pledge skips the payment steps. */
  private async assertTaking(
    actor: RsvpActor,
    eventId: string,
    amountMinor: number,
    now: Date,
    options: { readonly payments: boolean } = { payments: true },
  ): Promise<{ campaign: FundraisingCampaignRow; payee: string | null }> {
    const facts = await this.events.visibleTo(actor.userId, eventId);
    if (facts === undefined) throw new RsvpRejectedError('not_found', 'No such event.');
    const campaign = await this.store.findCampaignByEvent(eventId);
    if (campaign === null) {
      throw new RsvpRejectedError(
        'fundraising_campaign_not_found',
        'This event has no fundraising campaign.',
      );
    }
    if (!isTaking(campaign, now) || facts.status !== 'published') {
      throw new RsvpRejectedError('fundraising_campaign_closed', 'This campaign has closed.');
    }
    if (!(await this.flagOn(actor))) {
      throw new RsvpRejectedError('fundraising_unavailable', 'Fundraising is not available.');
    }
    if (
      options.payments &&
      (await this.restrictions.isRestricted(actor.userId, 'payments_frozen'))
    ) {
      throw new RsvpRejectedError(
        'capability',
        'Payments on this account are frozen. Contact support.',
        { reason: 'role' },
      );
    }
    const limits = await this.amountLimits(actor);
    if (limits !== null && (amountMinor < limits.minMinor || amountMinor > limits.maxMinor)) {
      throw new RsvpRejectedError(
        'price_out_of_range',
        'That amount is outside the allowed range.',
        {
          minMinor: limits.minMinor,
          maxMinor: limits.maxMinor,
        },
      );
    }
    const payee = facts.organizerUserId;
    if (options.payments) {
      const account = payee === null ? null : await this.payouts.payableAccount('user', payee);
      if (account === null) {
        throw new RsvpRejectedError(
          'payouts_unavailable',
          'This campaign cannot take payments at the moment.',
        );
      }
    }
    return { campaign, payee };
  }

  private async price(
    amountMinor: number,
    currency: string,
    region: string | null,
    feeExempt: boolean,
  ): Promise<{ feeMinor: number; feeScheduleId: string | null }> {
    if (feeExempt) return { feeMinor: 0, feeScheduleId: null };
    try {
      const resolved = await this.fees.resolveFee(
        { stream: 'donation_fee', ...(region === null ? {} : { region }) },
        amountMinor,
        currency,
      );
      return { feeMinor: resolved.feeAmount, feeScheduleId: resolved.row?.id ?? null };
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        throw new RsvpRejectedError(
          'currency_mismatch',
          'The donation fee for this region is set in another currency.',
        );
      }
      throw error;
    }
  }

  private async amountLimits(
    actor: RsvpActor,
  ): Promise<{ readonly minMinor: number; readonly maxMinor: number } | null> {
    try {
      return await this.config.get('fundraising.amount_limits', configContextOf(actor));
    } catch {
      return null;
    }
  }

  /** A throw is "no", as everywhere a capability is asked. */
  private async hasFeeExemption(actor: RsvpActor): Promise<boolean> {
    try {
      const decision = await this.resolver.can(actor.entitlement, 'fee.exempt', { consume: false });
      return decision.allowed;
    } catch {
      return false;
    }
  }

  private async flagOn(actor: RsvpActor): Promise<boolean> {
    try {
      return await this.flags.isOn('fundraising', actor.flags);
    } catch {
      return false;
    }
  }
}

/** Active and before its deadline. */
function isTaking(campaign: FundraisingCampaignRow, now: Date): boolean {
  return campaign.status === 'active' && campaign.deadline.getTime() > now.getTime();
}

function refusalOf(error: DonationBillingRejectedError): RsvpRejectedError {
  switch (error.reason) {
    case 'payments_frozen': {
      return new RsvpRejectedError('capability', error.message, { reason: 'role' });
    }
    case 'not_configured': {
      return new RsvpRejectedError('payments_unavailable', 'This deployment cannot take payments.');
    }
    default: {
      return new RsvpRejectedError('fundraising_donation_not_refundable', error.message);
    }
  }
}
