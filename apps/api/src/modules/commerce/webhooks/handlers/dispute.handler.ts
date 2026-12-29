/**
 * `charge.dispute.*` — feature map §28's "chargebacks".
 *
 * ## A dispute is money leaving, and it is a ledger row
 *
 * When a dispute opens the bank has already taken the money back. So
 * `charge.dispute.created` writes a `chargeback` reversal against the original
 * charge and moves the charge to `disputed` — not when it is *lost*, which is
 * weeks later. Recording it only at the end would show a month of revenue that
 * was never actually held.
 *
 * If the dispute is **won**, the reversal is released: the chargeback row moves
 * to `cancelled` (which the ledger's totals exclude) and the charge returns to
 * `succeeded`. That is why `TRANSACTION_TRANSITIONS` allows `disputed →
 * succeeded` — a won dispute leaves the original charge standing.
 *
 * ## A dispute for a charge JEIGER has no row for is still recorded
 *
 * `disputes.transaction_id` is nullable for exactly this. Refusing the event
 * would make Stripe retry it for three days and leave the platform with no
 * record of a chargeback it is nonetheless paying for; the reconciliation
 * report counts orphan disputes so an operator can attach them.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { CurrencyCode, DisputeStatus } from '@jeiger/contracts';

import { CoinPurchaseService } from '../../coins/coin-purchase.service.js';
import { DonationPaymentAnnouncer } from '../../donations/donation-payment.announcer.js';
import { DuesPaymentAnnouncer } from '../../dues/dues-payment.announcer.js';
import { DisputeRow } from '../../entities/commerce-ops.entity.js';
import { GiftService } from '../../gifts/gift.service.js';
import { LedgerService } from '../../ledger/ledger.service.js';
import { PayeeRecoveryService } from '../../recoveries/payee-recovery.service.js';
import { SettlementService } from '../../settlements/settlement.service.js';
import { LifetimePurchaseService } from '../../subscriptions/lifetime-purchase.service.js';
import { TicketPaymentAnnouncer } from '../../tickets/ticket-payment.announcer.js';
import { VoucherService } from '../../vouchers/voucher.service.js';
import { currencyOf, idOf, num, objectOf, seconds, str } from '../stripe-events.js';

@Injectable()
export class DisputeWebhookHandler {
  private readonly logger = new Logger(DisputeWebhookHandler.name);

  constructor(
    @InjectRepository(DisputeRow) private readonly disputes: Repository<DisputeRow>,
    private readonly ledger: LedgerService,
    private readonly gifts: GiftService,
    private readonly settlements: SettlementService,
    private readonly ticketPayments: TicketPaymentAnnouncer,
    private readonly lifetime: LifetimePurchaseService,
    private readonly coins: CoinPurchaseService,
    private readonly duesPayments: DuesPaymentAnnouncer,
    private readonly donationPayments: DonationPaymentAnnouncer,
    // TASK-340. Optional and last, so a hand-built handler recovers nothing and needs no new stub.
    @Optional() private readonly recoveries?: PayeeRecoveryService,
    // TASK-338. Optional and last for the same reason: a hand-built handler holds no voucher.
    @Optional() private readonly vouchers?: VoucherService,
  ) {}

  async handle(type: string, payload: Record<string, unknown>): Promise<void> {
    const dispute = objectOf(payload);
    const stripeDisputeId = str(dispute, 'id');
    if (stripeDisputeId === null) return;

    const paymentIntentId = idOf(dispute, 'payment_intent');
    const charge =
      paymentIntentId === null
        ? null
        : await this.ledger.findByProviderRef('stripe', paymentIntentId);

    const amount = num(dispute, 'amount') ?? 0;
    const currency = currencyOf(dispute) as CurrencyCode;
    const status = (str(dispute, 'status') ?? 'needs_response') as DisputeStatus;

    // Upsert, because `created`, `updated` and `closed` all describe one dispute
    // and arrive separately — and out of order, since webhooks are not ordered.
    await this.disputes
      .createQueryBuilder()
      .insert()
      .into(DisputeRow)
      .values({
        transactionId: charge?.id ?? null,
        stripeDisputeId,
        amount: String(amount),
        currency,
        reason: str(dispute, 'reason') ?? 'unknown',
        status,
        evidenceDueAt: seconds(evidenceDetails(dispute), 'due_by'),
      })
      .orUpdate(['status', 'evidence_due_at', 'transaction_id'], ['stripe_dispute_id'])
      .execute();

    if (charge === null) {
      this.logger.warn(
        `${type} ${stripeDisputeId} has no ledger row here; recorded as an orphan dispute`,
      );
      return;
    }

    // The bank has already taken it. `pending` rather than `succeeded`: the
    // money is gone but the outcome is undecided, and a won dispute releases
    // the reversal.
    const recordChargeback = () =>
      this.ledger.recordReversal({
        parentTransactionId: charge.id,
        type: 'chargeback',
        amount,
        provider: 'stripe',
        providerRef: stripeDisputeId,
        status: 'pending',
        surface: 'system',
        metadata: { reason: str(dispute, 'reason') ?? 'unknown' },
      });

    if (type === 'charge.dispute.created') {
      await recordChargeback();
      // PRD §12 q472 (P77): `recordReversal` has moved the charge to `disputed`
      // itself, so a won dispute can still reinstate it.
      // P76 · "disputes → T&S": a disputed gift is held and filed.
      if (charge.type === 'gift') await this.gifts.disputeOpened(charge.id, stripeDisputeId);
      // TASK-338 · the same for a merchant voucher: held, so nothing more is redeemed,
      // refunded or paid out for a charge the bank may keep.
      if (charge.type === 'voucher') {
        await this.vouchers?.disputeOpened(charge.id, stripeDisputeId);
      }
      // P77 · ADR-009 q2: a disputed settlement share holds its settlement and is filed.
      if (charge.type === 'settlement') {
        await this.settlements.disputeOpened(charge.id, stripeDisputeId);
      }
      // P86b · "disputes": a ticket order lives in `modules/rsvp`, so commerce
      // announces rather than calls. The order is held and its payout blocked
      // there; the places stand, because the card network has not decided and
      // the person may still turn up.
      await this.ticketPayments.announce(charge, 'disputed');
      // P103a: a disputed dues charge holds its organizer payout in `modules/rsvp`.
      await this.duesPayments.announce(charge, 'disputed');
      // P103b: and a disputed donation holds its campaign's payout.
      await this.donationPayments.announce(charge, 'disputed');
      return;
    }

    const won = status === 'won' || status === 'warning_closed';
    if (won || status === 'lost') {
      // Release (won) or settle (lost) the chargeback and recompute the charge
      // from what is still live — one ledger rule (q472). Webhooks are not
      // ordered: a `closed` that beats its `created` records the chargeback
      // first, so a lost dispute is never money gone with no row.
      const reversal =
        (await this.ledger.findByProviderRef('stripe', stripeDisputeId)) ??
        (await recordChargeback());
      await this.ledger.closeDispute(reversal.id, won);
      // TASK-340 · a lost charge whose payee was already paid: reverse the transfer, or
      // carry what is owed against their later payouts (q467). Never throws.
      if (!won) await this.recoveries?.onChargeLost(charge);
      if (charge.type === 'gift') await this.gifts.disputeClosed(charge.id, won);
      // TASK-338 · won lifts a voucher's hold; lost keeps it held for good.
      if (charge.type === 'voucher') await this.vouchers?.disputeClosed(charge.id, won);
      if (charge.type === 'settlement') await this.settlements.disputeClosed(charge.id, won);
      // A won dispute leaves the charge standing (q472); a lost one is money
      // gone. `succeeded` and `reversed` are what `closeDispute` left on the
      // row, so the announcement says what the ledger says.
      await this.ticketPayments.announce(charge, won ? 'succeeded' : 'reversed');
      await this.duesPayments.announce(charge, won ? 'succeeded' : 'reversed');
      await this.donationPayments.announce(charge, won ? 'succeeded' : 'reversed');
      // TASK-092b: a lost dispute is a lifetime plan's money gone, which ends the
      // plan; a won one leaves it as it was. (`disputed` itself still entitles.)
      await this.lifetime.reconcile(charge.id);
      // P102b: a lost dispute takes back the coins the money bought; a won one
      // leaves them. (An open dispute holds them — `disputed` is undecided.)
      await this.coins.reconcile(charge.id);
    }
  }
}

/** `evidence_details.due_by`, which is where Stripe puts the response deadline. */
function evidenceDetails(dispute: Record<string, unknown>): Record<string, unknown> {
  const details = dispute['evidence_details'];
  return details !== null && typeof details === 'object'
    ? (details as Record<string, unknown>)
    : {};
}
