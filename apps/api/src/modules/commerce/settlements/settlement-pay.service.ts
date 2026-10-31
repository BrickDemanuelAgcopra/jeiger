/**
 * Paying a share through the link or in the app (P77 · `CS-8`; the P76 gift
 * checkout's shape; ADR-054, ADR-085).
 *
 * ## Who may pay
 *
 * - **By link** — `GET /pay/:chargeId?t=` and `POST /pay/:chargeId/intent`
 *   (`{ token }` in the body). The token is looked up by its hash and must
 *   belong to *this* charge: a real token under another charge id is the same
 *   404 as a forged one. No session is read; the link is the identity (P53).
 * - **In the app** — `POST /me/settlements/charges/:chargeId/intent`, for the
 *   account the share belongs to.
 *
 * ## The refusals, in order (the P53 ordering)
 *
 * forged 404 → paid 409 `already_paid` → closed 410 `closed` (unpaid,
 * cancelled) → not yet 409 `not_payable_yet` (scheduled, or a saved-card
 * attempt in flight).
 *
 * ## One open intent per share
 *
 * An intent the payer already opened is **reused** — retrieved from Stripe,
 * its client secret handed back — rather than a second created, so a stale tab
 * and a fresh one confirm the same thing. A new intent is recorded `pending`
 * in the ledger before Stripe is asked, carries `confirm: client` so a failed
 * card leaves it open, and its idempotency key is its own ledger row.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PayIntentResult, PayLinkView } from '@jeiger/contracts';

import { BusinessService } from '../../business/listing/business.service.js';
import {
  COST_SHARE_SETTLEMENT,
  type CostShareSettlementPort,
} from '../../costshare/settlement/cost-share-settlement.port.js';
import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { hashPayToken } from './settlement-pay-token.js';
import {
  settlementPayee,
  type SettlementChargeRow,
  type SettlementRow,
} from './settlement.entity.js';
import { SettlementRejectedError, SettlementService, chargeMoney } from './settlement.service.js';
import { SettlementStore } from './settlement.store.js';

/** Who is paying: the holder of a link, or the signed-in payer. */
export type PayerAuth = { readonly token: string } | { readonly userId: string };

const OPEN_INTENT_STATUSES = new Set([
  'requires_payment_method',
  'requires_confirmation',
  'requires_action',
  'processing',
]);

@Injectable()
export class SettlementPayService {
  private readonly logger = new Logger(SettlementPayService.name);

  constructor(
    private readonly store: SettlementStore,
    private readonly settlements: SettlementService,
    private readonly ledger: LedgerService,
    private readonly billing: BillingService,
    private readonly businesses: BusinessService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(COST_SHARE_SETTLEMENT) private readonly costShare: CostShareSettlementPort,
  ) {}

  /** `GET /pay/:chargeId?t=` — what the page shows. Reading never spends anything. */
  async linkView(chargeId: string, token: string): Promise<PayLinkView> {
    const { charge, settlement } = await this.resolve(chargeId, { token });
    const [terms, venueName] = await Promise.all([
      this.costShare.termsFor(settlement.eventId).catch(() => undefined),
      this.venueName(settlement.venueBusinessId),
    ]);
    return {
      chargeId: charge.id,
      eventTitle: terms?.title ?? null,
      venueName,
      eventStartsAt: settlement.eventStartsAt?.toISOString() ?? null,
      currency: settlement.currency,
      amount: chargeMoney(charge).amount,
      sharePct: charge.sharePct,
      status: charge.status,
      payBy: charge.payBy?.toISOString() ?? null,
      payable: charge.status === 'action_required' && this.stripe.isConfigured(),
    };
  }

  /** Open (or reuse) the intent the payer confirms with Stripe Elements. */
  async intent(chargeId: string, auth: PayerAuth, now = new Date()): Promise<PayIntentResult> {
    const { charge, settlement } = await this.resolve(chargeId, auth);
    refusalFor(charge);
    if (!this.stripe.isConfigured()) {
      throw new SettlementRejectedError('not_configured', 'Payments are not available here yet.');
    }
    if (charge.payerUserId !== null) {
      try {
        await this.billing.assertNotFrozen(charge.payerUserId);
      } catch {
        throw new SettlementRejectedError(
          'payments_frozen',
          'Payments on this account are frozen.',
        );
      }
    }
    const amount = chargeMoney(charge).amount;

    const reused = await this.reuse(charge, amount, now);
    if (reused !== null) return reused;

    const customerId =
      charge.payerUserId === null
        ? undefined
        : await this.billing.ensureCustomer(charge.payerUserId, settlement.region ?? undefined);
    const transaction = await this.ledger.record({
      type: 'settlement',
      payerId: charge.payerUserId,
      payeeId: settlementPayee(settlement)?.id ?? null,
      eventId: settlement.eventId,
      amount,
      feeAmount: chargeMoney(charge).fee,
      taxAmount: 0,
      currency: settlement.currency,
      stream: settlement.stream,
      surface: 'event',
      region: settlement.region,
      provider: 'stripe',
      status: 'pending',
      ...(charge.feeScheduleId === null ? {} : { feeScheduleId: charge.feeScheduleId }),
      metadata: {
        settlement_id: settlement.id,
        settlement_charge_id: charge.id,
        confirm: 'client',
      },
    });

    const cited = await this.store.transaction(async (manager) => {
      await this.store.lockSettlement(manager, settlement.id);
      const locked = (await this.store.lockCharges(manager, settlement.id)).find(
        (row) => row.id === charge.id,
      );
      if (locked?.status !== 'action_required') return false;
      await this.store.patchCharge(manager, charge.id, { transactionId: transaction.id });
      return true;
    });
    if (!cited) {
      await this.ledger.advance(transaction.id, 'cancelled');
      refusalFor((await this.store.findCharge(charge.id)) ?? charge);
      throw new SettlementRejectedError('closed', 'This payment can no longer be made.');
    }

    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        ...(customerId === undefined ? {} : { customerId }),
        amount,
        currency: settlement.currency,
        idempotencyKey: `settlement-link:${transaction.id}`,
        metadata: {
          jeiger_transaction_id: transaction.id,
          jeiger_settlement_charge_id: charge.id,
          jeiger_confirm: 'client',
          ...(charge.payerUserId === null ? {} : { jeiger_user_id: charge.payerUserId }),
        },
      });
    } catch (error) {
      // No intent exists, so no webhook will ever settle this row.
      await this.ledger.advance(transaction.id, 'failed');
      throw error;
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);
    return {
      chargeId: charge.id,
      transactionId: transaction.id,
      currency: settlement.currency,
      amount,
      status: 'requires_payment',
      clientSecret: intent.clientSecret,
    };
  }

  /*
   * ----------------------------------------------------------------- internals
   */

  /** The charge and its settlement, or the same 404 for forged, foreign and missing. */
  private async resolve(
    chargeId: string,
    auth: PayerAuth,
  ): Promise<{ charge: SettlementChargeRow; settlement: SettlementRow }> {
    const charge =
      'token' in auth
        ? await this.store.findChargeByTokenHash(hashPayToken(auth.token))
        : await this.store.findCharge(chargeId);
    const owns =
      charge !== null &&
      charge.id === chargeId &&
      ('token' in auth || (charge.payerUserId !== null && charge.payerUserId === auth.userId));
    if (!owns) throw new SettlementRejectedError('not_found', 'No such payment.');
    const settlement = await this.store.findById(charge.settlementId);
    if (settlement === null) throw new SettlementRejectedError('not_found', 'No such payment.');
    return { charge, settlement };
  }

  /** The open intent this share already has, if any, with its secret. */
  private async reuse(
    charge: SettlementChargeRow,
    amount: number,
    now: Date,
  ): Promise<PayIntentResult | null> {
    if (charge.transactionId === null) return null;
    const row = await this.ledger.findById(charge.transactionId);
    if (row === null || row.providerRef === null) return null;
    if (row.status !== 'pending' && row.status !== 'requires_action') return null;
    let intent;
    try {
      intent = await this.stripe.retrievePaymentIntent(row.providerRef);
    } catch (error) {
      this.logger.warn(`could not retrieve intent for charge ${charge.id}: ${messageOf(error)}`);
      return null;
    }
    if (intent.amount !== undefined && intent.amount !== amount) return null;
    if (intent.status === 'succeeded') {
      await this.ledger.advance(row.id, 'succeeded');
      await this.settlements.paymentSucceeded(row.id, now);
      return {
        chargeId: charge.id,
        transactionId: row.id,
        currency: row.currency,
        amount,
        status: 'succeeded',
        clientSecret: null,
      };
    }
    if (!OPEN_INTENT_STATUSES.has(intent.status)) return null;
    return {
      chargeId: charge.id,
      transactionId: row.id,
      currency: row.currency,
      amount,
      status: intent.status === 'processing' ? 'processing' : 'requires_payment',
      clientSecret: intent.clientSecret,
    };
  }

  private async venueName(businessId: string | null): Promise<string | null> {
    if (businessId === null) return null;
    return (await this.businesses.get(businessId).catch(() => null))?.name ?? null;
  }
}

/** Throw the refusal a charge's status earns, or return for an open request to pay. */
function refusalFor(charge: SettlementChargeRow): void {
  switch (charge.status) {
    case 'action_required':
      return;
    case 'paid':
    case 'partially_refunded':
    case 'refunded':
    case 'disputed':
    case 'charged_back':
      throw new SettlementRejectedError('already_paid', 'This share has already been paid.');
    case 'unpaid':
    case 'cancelled':
      throw new SettlementRejectedError('closed', 'This payment can no longer be made.');
    default:
      throw new SettlementRejectedError(
        'not_payable_yet',
        'This share is not due yet, or a payment for it is already being processed.',
      );
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
