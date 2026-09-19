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

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { CurrencyCode, DisputeStatus } from '@jeiger/contracts';

import { DisputeRow } from '../../entities/commerce-ops.entity.js';
import { GiftService } from '../../gifts/gift.service.js';
import { LedgerService } from '../../ledger/ledger.service.js';
import { currencyOf, idOf, num, objectOf, seconds, str } from '../stripe-events.js';

@Injectable()
export class DisputeWebhookHandler {
  private readonly logger = new Logger(DisputeWebhookHandler.name);

  constructor(
    @InjectRepository(DisputeRow) private readonly disputes: Repository<DisputeRow>,
    private readonly ledger: LedgerService,
    private readonly gifts: GiftService,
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

    if (type === 'charge.dispute.created') {
      // The bank has already taken it. `pending` rather than `succeeded`: the
      // money is gone but the outcome is undecided, and a won dispute releases
      // the reversal.
      await this.ledger.recordReversal({
        parentTransactionId: charge.id,
        type: 'chargeback',
        amount,
        provider: 'stripe',
        providerRef: stripeDisputeId,
        status: 'pending',
        surface: 'system',
        metadata: { reason: str(dispute, 'reason') ?? 'unknown' },
      });
      await this.ledger.advance(charge.id, 'disputed');
      // P76 · "disputes → T&S": a disputed gift is held and filed.
      if (charge.type === 'gift') await this.gifts.disputeOpened(charge.id, stripeDisputeId);
      return;
    }

    if (status === 'won' || status === 'warning_closed') {
      const reversal = await this.ledger.findByProviderRef('stripe', stripeDisputeId);
      if (reversal !== null) await this.ledger.advance(reversal.id, 'cancelled');
      await this.ledger.advance(charge.id, 'succeeded');
      if (charge.type === 'gift') await this.gifts.disputeClosed(charge.id, true);
      return;
    }

    if (status === 'lost') {
      const reversal = await this.ledger.findByProviderRef('stripe', stripeDisputeId);
      if (reversal !== null) await this.ledger.advance(reversal.id, 'succeeded');
      await this.ledger.advance(charge.id, 'reversed');
      if (charge.type === 'gift') await this.gifts.disputeClosed(charge.id, false);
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
