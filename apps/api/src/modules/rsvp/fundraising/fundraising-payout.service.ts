/* oxlint-disable no-await-in-loop -- a sweep pays one campaign at a time on
   purpose: each takes the campaign FOR UPDATE and calls Stripe, and a parallel
   batch would hold every connection at once. */
/**
 * Paying the organizer — feature map §14 row 6, §28 row 4 "payouts" (P103b;
 * ADR-151 §5).
 *
 * ## One transfer per campaign, after it closes
 *
 * A campaign has an end (its deadline), so — like a ticketed event (ADR-104 §7)
 * and unlike dues — its gifts are paid once, `fundraising.payout_delay_hours`
 * after it closes. That delay is the organizer's refund window: a donation is
 * refundable until the payout is claimed, and not after (PRD §12 q1038).
 *
 * ## The payout is the gifts, not the fee
 *
 * Donors paid the gift plus the `donation_fee`; the organizer is paid the sum
 * of gifts on `paid` donations — `fundraisingTotals`' raised less anything
 * disputed, which blocks the payout rather than being guessed at.
 *
 * ## Claimed under the campaign lock
 *
 * The amount is read **inside** the claim, under the lock `markPaid` and a
 * refund also take, so a gift either lands before the claim (and is paid out)
 * or after it (and is refunded as money for nothing). A payout waits while a
 * payment is still open, a refund is being asked of Stripe, or a donation is
 * disputed.
 *
 * ## Never throws; the outcome is the row
 *
 * `DuesPayoutService`'s posture. A failed transfer leaves `failed` with a
 * reason, retried by the sweep under the same Stripe idempotency key — the
 * campaign — so a retry can never pay twice.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { FundraisingPayoutBlock } from '@jeiger/contracts';

import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import {
  PAYEE_RECOVERIES,
  type PayeeRecoveriesPort,
} from '../../commerce/recoveries/payee-recoveries.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../../commerce/stripe/stripe.gateway.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import type { FundraisingCampaignRow } from './fundraising.entity.js';
import { FundraisingNotifier } from './fundraising-notifier.service.js';
import { FundraisingStore, type PayoutFacts } from './fundraising.store.js';
import type { FundraisingTimerJob } from './fundraising-timers.service.js';

@Injectable()
export class FundraisingPayoutService {
  private readonly logger = new Logger(FundraisingPayoutService.name);

  constructor(
    private readonly store: FundraisingStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    private readonly notifier: FundraisingNotifier,
    // TASK-340. Optional and last, so a hand-built service holds nothing back and needs no stub.
    @Optional() @Inject(PAYEE_RECOVERIES) private readonly recoveries?: PayeeRecoveriesPort,
  ) {}

  /** The delayed job. A job for an instant the row no longer says does nothing. */
  async payoutDue(job: FundraisingTimerJob, now: Date = new Date()): Promise<boolean> {
    const campaign = await this.store.findCampaign(job.id);
    if (campaign?.payoutDueAt?.getTime() !== job.dueAt) return false;
    return this.execute(job.id, now);
  }

  /** Pay one closed campaign's organizer. Idempotent on the row's payout status. */
  async execute(campaignId: string, now: Date = new Date()): Promise<boolean> {
    const peek = await this.store.findCampaign(campaignId);
    if (peek === null) return false;
    // Reads of other modules happen before the lock (the P60 rule).
    const organizerId = (await this.events.factsFor(peek.eventId))?.organizerUserId ?? null;
    const account =
      organizerId === null ? null : await this.payouts.payableAccount('user', organizerId);

    const claimed = await this.store.transaction(async (manager) => {
      const campaign = await this.store.findCampaignForUpdate(manager, campaignId);
      if (campaign?.status !== 'closed') return null;
      if (campaign.payoutStatus !== 'none' && campaign.payoutStatus !== 'failed') return null;
      if (campaign.payoutDueAt === null || campaign.payoutDueAt.getTime() > now.getTime()) {
        return null;
      }
      const facts = await this.store.payoutFacts(manager, campaignId);
      const blocked = blockOf(facts, account !== null);
      if (blocked !== null) {
        await this.store.patchCampaign(manager, campaignId, {
          payoutFailureReason: blocked,
          // Nothing to pay and nothing on its way: off the sweep's list, until
          // a late payment (`markPaid`) puts it back.
          ...(blocked === 'nothing_owed' ? { payoutDueAt: null } : {}),
        });
        return null;
      }
      await this.store.patchCampaign(manager, campaignId, {
        payoutStatus: 'pending',
        payoutAmountMinor: String(facts.proceedsMinor),
        payoutFailureReason: null,
      });
      return { campaign, amount: facts.proceedsMinor };
    });
    if (claimed === null || account === null || organizerId === null) return false;
    const { campaign, amount } = claimed;

    /*
     * The ledger row before the provider, as everywhere. A `payout` has no
     * stream and no fee: the fee was taken on each donor's charge.
     */
    let transactionId = campaign.payoutTransactionId;
    if (transactionId === null) {
      try {
        const transaction = await this.ledger.record({
          type: 'payout',
          payeeId: organizerId,
          eventId: campaign.eventId,
          amount,
          feeAmount: 0,
          taxAmount: 0,
          currency: campaign.currency,
          surface: 'system',
          provider: 'stripe',
          status: 'pending',
          metadata: { kind: 'fundraising_payout', campaign_id: campaignId },
        });
        transactionId = transaction.id;
      } catch (error) {
        await this.release(campaignId, null, messageOf(error));
        return false;
      }
      const recorded = transactionId;
      await this.store.transaction((manager) =>
        this.store.patchCampaign(manager, campaignId, { payoutTransactionId: recorded }),
      );
    }

    try {
      // TASK-340 · what this organizer still owes for an earlier lost charge is held back
      // from what they are sent now. Decided once per payout, so a retry sends the same.
      const held = Math.min(
        amount,
        (await this.recoveries?.deductFor(organizerId, campaign.currency, amount, transactionId)) ??
          0,
      );
      if (held > 0 && held >= amount) {
        // The debt took all of it: nothing to transfer.
        await this.ledger.advance(transactionId, 'succeeded');
      } else {
        const transfer = await this.stripe.createTransfer({
          destination: account.stripeAccountId,
          amount: amount - held,
          currency: campaign.currency,
          transferGroup: `event-donations:${campaign.eventId}`,
          idempotencyKey: `fundraising-payout:${campaignId}`,
          metadata: { jeiger_campaign_id: campaignId, jeiger_transaction_id: transactionId },
        });
        await this.ledger.advance(transactionId, 'succeeded', transfer.id);
      }
    } catch (error) {
      this.logger.error(
        `fundraising payout for campaign ${campaignId} failed: ${messageOf(error)}`,
      );
      await this.release(campaignId, transactionId, messageOf(error));
      return false;
    }

    await this.store.transaction((manager) =>
      this.store.patchCampaign(manager, campaignId, {
        payoutStatus: 'paid',
        paidOutAt: now,
        payoutFailureReason: null,
      }),
    );
    await this.sayPaid(transactionId, campaignId);
    await this.notifier.payoutSent(campaign, organizerId, amount);
    return true;
  }

  /**
   * TASK-340 · which donations this payout paid: the gift of every `paid` one,
   * which is what the claim summed. After the claim a donation only leaves
   * `paid` (a dispute), so lines that add up to what was sent are the claim's
   * own; if one has left already they do not, and the payout stays untraced.
   * Said once; never throws.
   */
  private async sayPaid(payoutTransactionId: string, campaignId: string): Promise<void> {
    if (this.recoveries === undefined) return;
    try {
      const lines = await this.store.paidLinesFor(campaignId);
      await this.recoveries.recordPaid(payoutTransactionId, lines);
    } catch (error) {
      this.logger.warn(
        `fundraising payout for campaign ${campaignId}: its donations could not be listed; ` +
          `it is not traced: ${messageOf(error)}`,
      );
    }
  }

  /**
   * Why a campaign's gifts are not moving, for the organizer's page. `null`
   * when they are on their way, or already paid.
   */
  async blockedReason(campaign: FundraisingCampaignRow): Promise<FundraisingPayoutBlock | null> {
    if (campaign.payoutStatus === 'paid' || campaign.payoutStatus === 'pending') return null;
    if (campaign.status === 'active') return 'campaign_open';
    if (campaign.status === 'cancelled') return 'nothing_owed';
    const organizerId = (await this.events.factsFor(campaign.eventId))?.organizerUserId ?? null;
    const payable =
      organizerId !== null && (await this.payouts.payableAccount('user', organizerId)) !== null;
    const facts = await this.store.transaction((manager) =>
      this.store.payoutFacts(manager, campaign.id),
    );
    return blockOf(facts, payable);
  }

  /** Payouts nothing picked up — a job that never ran, or a failure worth another try. */
  async sweep(now: Date, limit: number): Promise<number> {
    const due = await this.store.duePayouts(now, limit);
    let paid = 0;
    for (const campaign of due) {
      if (await this.execute(campaign.id, now)) paid += 1;
    }
    return paid;
  }

  /** Back to retryable: `failed` needs a ledger row to point at, else `none`. */
  private async release(
    campaignId: string,
    transactionId: string | null,
    reason: string,
  ): Promise<void> {
    await this.store.transaction((manager) =>
      this.store.patchCampaign(manager, campaignId, {
        payoutStatus: transactionId === null ? 'none' : 'failed',
        payoutFailureReason: reason.slice(0, 200),
      }),
    );
  }
}

/** The first thing standing between a closed campaign and its payout. */
function blockOf(facts: PayoutFacts, payable: boolean): FundraisingPayoutBlock | null {
  if (!payable) return 'no_payout_account';
  if (facts.disputed > 0) return 'donation_disputed';
  if (facts.pending > 0) return 'payment_pending';
  if (facts.refundsInFlight > 0) return 'refund_in_flight';
  if (facts.proceedsMinor <= 0) return 'nothing_owed';
  return null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
