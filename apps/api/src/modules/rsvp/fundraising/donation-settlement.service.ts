/**
 * Bringing donations into line with the ledger — the one entry point for a
 * payment outcome, and the one refund routine (P103b · `RSVP-5`; ADR-151 §3).
 *
 * ## Idempotent at every door
 *
 * `donation.payment.updated`, the settle job, the sweep and the donor's own
 * read all end in {@link DonationSettlementService.settle}, which asks
 * `LEDGER.findById` what the payment says **now** and moves the donation under
 * its row lock only when the contracts table allows it. A redelivered
 * `payment_intent.succeeded` finds the donation `paid` already and does
 * nothing, so a gift is counted once however often Stripe says so — and the
 * `UNIQUE` on `transaction_id` means no second donation can ever cite the same
 * payment (the totals' two defences).
 *
 * ## Money that arrives for nothing goes back
 *
 * A payment that settles after its campaign was cancelled, or after the payout
 * was claimed (so it was not in the transfer), is recorded `paid` — the money
 * did arrive — and refunded in full at once (q1038, q1039). A payment that
 * settles after its donation was abandoned is **honoured** (`failed → paid`):
 * there is no seat to give twice.
 *
 * ## Refunds: hold, Stripe, then the row
 *
 * The campaign is locked and `refund_requested_at` set, which keeps the payout
 * claim off the campaign while Stripe is asked; only a confirmed refund moves the
 * donation to `refunded`, and a refusal clears the hold. A crash between the
 * two leaves the hold set, and the sweep settles it against the ledger.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { canTransitionDonation, type FundraisingTransitionActor } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  DONATION_BILLING,
  DonationBillingRejectedError,
  type DonationBillingPort,
} from '../../commerce/donations/donation-billing.port.js';
import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import { RsvpRejectedError } from '../rsvp-errors.js';
import { minorUnits } from '../tickets/ticket.store.js';
import type { DonationRow } from './fundraising.entity.js';
import { FundraisingNotifier } from './fundraising-notifier.service.js';
import { FundraisingStore } from './fundraising.store.js';

/** Who asked for a refund, and whether the fee goes back with it. */
export interface DonationRefundRequest {
  readonly actorType: FundraisingTransitionActor;
  readonly actorId: string | null;
  readonly reason: string;
  /** `null` reads `fundraising.fee_refundable`; money for nothing always returns it all. */
  readonly feeRefundable: boolean | null;
  /** Money that arrived after the payout was claimed was never transferred. */
  readonly afterPayout?: boolean | undefined;
}

@Injectable()
export class DonationSettlementService {
  private readonly logger = new Logger(DonationSettlementService.name);

  constructor(
    private readonly store: FundraisingStore,
    private readonly notifier: FundraisingNotifier,
    @Inject(DONATION_BILLING) private readonly billing: DonationBillingPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    private readonly config: ConfigStore,
  ) {}

  /** What the ledger says about a donation's payment, applied. Returns whether anything moved. */
  async settle(donationId: string, now: Date = new Date()): Promise<boolean> {
    const donation = await this.store.findDonation(donationId);
    if (donation?.transactionId == null) return false;
    const row = await this.ledger.findById(donation.transactionId).catch(() => null);
    if (row === null) return false;

    switch (row.status) {
      case 'succeeded':
      case 'partially_refunded': {
        if (donation.status === 'disputed') return this.disputeClosed(donationId, true);
        return this.markPaid(donationId, now);
      }
      case 'failed':
      case 'cancelled': {
        return this.recordFailure(donationId, `payment_${row.status}`);
      }
      case 'disputed': {
        return this.disputeOpened(donationId);
      }
      case 'reversed': {
        return this.disputeClosed(donationId, false);
      }
      case 'refunded': {
        // A refund recorded somewhere else — Finance's console, or a crash
        // between Stripe and this row — is reconciled here, once.
        return this.reconcileRefund(donationId, row.refundedAmount, row.id);
      }
      default: {
        // `pending` or `requires_action`: the donor is still on the card screen.
        return false;
      }
    }
  }

  /** The money arrived: count the gift, keep the pledge, send the receipt. */
  async markPaid(donationId: string, now: Date = new Date()): Promise<boolean> {
    const peek = await this.store.findDonation(donationId);
    if (peek === null) return false;
    const outcome = await this.store.transaction(async (manager) => {
      const campaign = await this.store.findCampaignForUpdate(manager, peek.campaignId);
      const donation = await this.store.findDonationForUpdate(manager, donationId);
      if (campaign === null || donation === null) return null;
      if (!canTransitionDonation(donation.status, 'paid') || donation.status === 'disputed') {
        return null;
      }
      await this.store.transitionDonation(
        manager,
        donation,
        'paid',
        'provider',
        null,
        donation.status === 'failed' ? 'payment_succeeded_late' : 'payment_succeeded',
        { paidAt: now },
      );
      if (donation.pledgeId !== null) {
        const pledge = await this.store.findPledgeForUpdate(manager, donation.pledgeId);
        if (pledge?.status === 'open') {
          await this.store.transitionPledge(manager, pledge, 'fulfilled', 'donor', null, 'kept', {
            fulfilledDonationId: donation.id,
          });
        }
      }
      const notOwed =
        campaign.status === 'cancelled' ||
        campaign.payoutStatus === 'pending' ||
        campaign.payoutStatus === 'paid';
      if (!notOwed && campaign.status === 'closed' && campaign.payoutDueAt === null) {
        // A closed campaign the payout found nothing in: this gift is owed now.
        await this.store.patchCampaign(manager, campaign.id, { payoutDueAt: now });
      }
      return { donation: { ...donation, status: 'paid' as const, paidAt: now }, notOwed };
    });
    if (outcome === null) return false;

    if (outcome.notOwed) {
      this.logger.warn(
        `donation ${donationId} settled after its campaign stopped taking money; refunding it`,
      );
      await this.refund(
        donationId,
        {
          actorType: 'system',
          actorId: null,
          reason: 'not_owed',
          feeRefundable: true,
          afterPayout: true,
        },
        now,
      ).catch((error: unknown) => {
        // The sweep's stuck-refund and cancelled-campaign halves try again.
        this.logger.error(
          `could not refund donation ${donationId}: ` +
            (error instanceof Error ? error.message : String(error)),
        );
      });
      return true;
    }
    await this.notifier.received(outcome.donation);
    return true;
  }

  /** Declined or cancelled. The pledge it named stays open. */
  async recordFailure(donationId: string, reason: string): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      const donation = await this.store.findDonationForUpdate(manager, donationId);
      if (donation?.status !== 'pending') return false;
      await this.store.transitionDonation(
        manager,
        donation,
        'failed',
        'provider',
        null,
        reason.slice(0, 200),
      );
      return true;
    });
  }

  /** `charge.dispute.created`: the gift stays counted; the payout is held. */
  async disputeOpened(donationId: string): Promise<boolean> {
    return this.move(donationId, 'disputed', 'dispute_opened');
  }

  /** A won dispute leaves the gift standing; a lost one is money gone. */
  async disputeClosed(donationId: string, won: boolean): Promise<boolean> {
    return won
      ? this.move(donationId, 'paid', 'dispute_won')
      : this.move(donationId, 'charged_back', 'dispute_lost');
  }

  /**
   * Refund a paid donation, Stripe first (header). The gift and — unless
   * `fundraising.fee_refundable` says otherwise — the fee.
   *
   * @throws RsvpRejectedError `fundraising_donation_not_refundable` or `payments_unavailable`
   */
  async refund(
    donationId: string,
    request: DonationRefundRequest,
    now: Date = new Date(),
  ): Promise<{ readonly amountMinor: number; readonly donation: DonationRow }> {
    const peek = await this.store.findDonation(donationId);
    if (peek === null) {
      throw new RsvpRejectedError('fundraising_donation_not_found', 'No such donation.');
    }
    const feeRefundable =
      request.feeRefundable ??
      (await this.config.get(
        'fundraising.fee_refundable',
        peek.region === null ? {} : { region: peek.region },
      ));

    const held = await this.store.transaction(async (manager) => {
      const campaign = await this.store.findCampaignForUpdate(manager, peek.campaignId);
      const donation = await this.store.findDonationForUpdate(manager, donationId);
      if (campaign === null || donation === null) return null;
      if (donation.status !== 'paid' || donation.transactionId === null) return null;
      if (donation.refundRequestedAt !== null) return null;
      const paidOut = campaign.payoutStatus === 'pending' || campaign.payoutStatus === 'paid';
      if (paidOut && request.afterPayout !== true) return null;
      await this.store.patchDonation(manager, donationId, { refundRequestedAt: now });
      return donation;
    });
    if (held?.transactionId == null) {
      throw new RsvpRejectedError(
        'fundraising_donation_not_refundable',
        'That donation cannot be refunded — it has already been paid out, or was never paid.',
      );
    }

    const amount =
      minorUnits(held.totalMinor) -
      (feeRefundable ? 0 : minorUnits(held.feeMinor)) -
      minorUnits(held.refundedMinor);
    let outcome;
    try {
      outcome = await this.billing.refund(held.transactionId, amount, request.actorId);
    } catch (error) {
      // Nothing moved: the hold comes off and the payout can be claimed again.
      await this.store.transaction((manager) =>
        this.store.patchDonation(manager, donationId, { refundRequestedAt: null }),
      );
      if (error instanceof DonationBillingRejectedError) {
        throw error.reason === 'not_configured'
          ? new RsvpRejectedError('payments_unavailable', 'This deployment cannot issue refunds.')
          : new RsvpRejectedError('fundraising_donation_not_refundable', error.message);
      }
      throw error;
    }

    const refunded = await this.store.transaction(async (manager) => {
      const donation = await this.store.findDonationForUpdate(manager, donationId);
      if (donation === null || !canTransitionDonation(donation.status, 'refunded')) return null;
      await this.store.transitionDonation(
        manager,
        donation,
        'refunded',
        request.actorType,
        request.actorId,
        request.reason.slice(0, 200),
        {
          refundedMinor: String(minorUnits(donation.refundedMinor) + outcome.amount),
          refundTransactionId: outcome.refundTransactionId,
          refundRequestedAt: null,
        },
      );
      return donation;
    });
    if (refunded !== null) await this.notifier.refunded(refunded, outcome.amount);
    return { amountMinor: outcome.amount, donation: refunded ?? held };
  }

  /** A hold left by a crash: settle against the ledger, else lift it. */
  async releaseStuckRefund(donationId: string): Promise<boolean> {
    const moved = await this.settle(donationId);
    const after = await this.store.findDonation(donationId);
    if (after?.refundRequestedAt == null) return moved;
    await this.store.transaction((manager) =>
      this.store.patchDonation(manager, donationId, { refundRequestedAt: null }),
    );
    return true;
  }

  private async reconcileRefund(
    donationId: string,
    refundedAmount: number,
    transactionId: string,
  ): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      const donation = await this.store.findDonationForUpdate(manager, donationId);
      if (donation === null || donation.status !== 'paid' || refundedAmount <= 0) return false;
      this.logger.warn(`donation ${donationId}: payment ${transactionId} was refunded elsewhere`);
      await this.store.transitionDonation(
        manager,
        donation,
        'refunded',
        'system',
        null,
        'refunded_elsewhere',
        {
          refundedMinor: String(Math.min(refundedAmount, minorUnits(donation.totalMinor))),
          refundRequestedAt: null,
        },
      );
      return true;
    });
  }

  private async move(
    donationId: string,
    to: 'disputed' | 'paid' | 'charged_back',
    reason: string,
  ): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      const donation = await this.store.findDonationForUpdate(manager, donationId);
      if (donation === null || !canTransitionDonation(donation.status, to)) return false;
      // Only a dispute's end moves a donation back to paid; a payment does that
      // through `markPaid`.
      if (to === 'paid' && donation.status !== 'disputed') return false;
      await this.store.transitionDonation(manager, donation, to, 'provider', null, reason);
      return true;
    });
  }
}
