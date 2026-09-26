/**
 * `invoice.*` — the events that decide whether a subscription is paid for.
 *
 * Three families matter and the rest are recorded and ignored:
 *
 * - **`invoice.paid`** (and `invoice.payment_succeeded`) — a renewal, a first
 *   charge or a recovered dunning attempt succeeded. Records the invoice, writes
 *   the ledger row for the money, closes any open recovery sequence, re-projects
 *   the subscription, and enqueues the PDF archive.
 * - **`invoice.payment_failed`** — opens or advances recovery.
 * - **`invoice.finalized` / `invoice.voided` / everything else** — recorded
 *   against the subscriber so the finance console's invoice list is complete,
 *   and nothing more.
 *
 * ## The ledger row is written here, not when the subscription was created
 *
 * A subscription created is not money; an invoice paid is. Writing the
 * `transactions` row on creation would record revenue for a charge that may
 * still be declined, and writing it in both places would double-count. This is
 * the one place a subscription charge enters the ledger, and it is idempotent
 * on the invoice's PaymentIntent — so a redelivery finds the existing row.
 *
 * ## The fee is resolved, not assumed
 *
 * `LedgerService.recordPriced` runs `FEE_ENGINE` for the stream the plan's
 * audience implies. That is what makes `MON-1` automatic here rather than
 * something this handler has to remember, and it is why a platform selling
 * consumer and organizer plans can take different rates on them without a line
 * of code.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  subscriptionStreamOf,
  type CommerceSurface,
  type CurrencyCode,
  type FeeStream,
  type InvoiceStatus,
} from '@jeiger/contracts';

import { QueueService } from '../../../../infra/queue/queue.service.js';
import {
  PLAN_IN_FORCE,
  type PlanInForcePort,
} from '../../../entitlement/subscriptions/plan-in-force.port.js';
import { BillingStore } from '../../billing/billing.store.js';
import type { BillingSubscriptionRow } from '../../entities/billing.entity.js';
import {
  INVOICE_ARCHIVE_JOB,
  type InvoiceArchiveJob,
} from '../../invoices/invoice-pdf.processor.js';
import { InvoiceStore } from '../../invoices/invoice.store.js';
import { LedgerService } from '../../ledger/ledger.service.js';
import { DunningService } from '../../subscriptions/dunning.service.js';
import {
  adPromptMetadata,
  SubscriptionAttributionService,
} from '../../subscriptions/subscription-attribution.service.js';
import { SubscriptionService } from '../../subscriptions/subscription.service.js';
import { SubscriptionStore } from '../../subscriptions/subscription.store.js';
import {
  currencyOf,
  idOf,
  invoiceCredit,
  invoiceSubscriptionId,
  invoiceTax,
  num,
  objectOf,
  str,
} from '../stripe-events.js';

/** The `transactions.surface` for anything a provider told us about. */
const WEBHOOK_SURFACE: CommerceSurface = 'system';

@Injectable()
export class InvoiceWebhookHandler {
  private readonly logger = new Logger(InvoiceWebhookHandler.name);

  constructor(
    private readonly invoices: InvoiceStore,
    private readonly subscriptions: SubscriptionStore,
    private readonly lifecycle: SubscriptionService,
    private readonly dunning: DunningService,
    private readonly ledger: LedgerService,
    private readonly queues: QueueService,
    @Inject(PLAN_IN_FORCE) private readonly plans: PlanInForcePort,
    private readonly billing: BillingStore,
    // TASK-092g · optional for the suites that build the handler by hand.
    @Optional() private readonly checkouts?: SubscriptionAttributionService,
  ) {}

  async handle(type: string, payload: Record<string, unknown>): Promise<void> {
    const invoice = objectOf(payload);
    const stripeInvoiceId = str(invoice, 'id');
    if (stripeInvoiceId === null) return;

    const subscriptionId = invoiceSubscriptionId(invoice);
    const row =
      subscriptionId === null ? null : await this.subscriptions.findByStripeId(subscriptionId);

    if (row === null) {
      // An invoice for a subscription this platform has no record of — a
      // one-off charge raised in the Stripe dashboard, or a subscription
      // created before a migration. Recorded as unattributed rather than
      // dropped: the finance console's reconciliation counts it.
      this.logger.warn(`${type} for ${stripeInvoiceId} names no subscription this platform holds`);
      return;
    }

    await this.record(row.userId, invoice, stripeInvoiceId);

    if (type === 'invoice.paid' || type === 'invoice.payment_succeeded') {
      await this.onPaid(row, invoice, stripeInvoiceId);
      return;
    }
    if (type === 'invoice.payment_failed') {
      await this.onFailed(row, invoice, stripeInvoiceId);
      return;
    }
    // Every other `invoice.*` is a status change the console shows; the upsert
    // above already carried it.
  }

  /** Mirror the invoice, whatever the event was. */
  private async record(
    userId: string,
    invoice: Record<string, unknown>,
    stripeInvoiceId: string,
  ): Promise<void> {
    await this.invoices.upsert({
      userId,
      stripeInvoiceId,
      number: str(invoice, 'number'),
      status: (str(invoice, 'status') ?? 'draft') as InvoiceStatus,
      amountDue: num(invoice, 'amount_due') ?? 0,
      amountPaid: num(invoice, 'amount_paid') ?? 0,
      taxAmount: invoiceTax(invoice),
      creditAmount: invoiceCredit(invoice),
      currency: currencyOf(invoice) as CurrencyCode,
      periodStart: secondsOf(invoice, 'period_start'),
      periodEnd: secondsOf(invoice, 'period_end'),
    });
  }

  private async onPaid(
    row: BillingSubscriptionRow,
    invoice: Record<string, unknown>,
    stripeInvoiceId: string,
  ): Promise<void> {
    const amountPaid = num(invoice, 'amount_paid') ?? 0;
    const paymentIntentId = idOf(invoice, 'payment_intent');

    if (amountPaid > 0) {
      // Idempotent on the PaymentIntent: a redelivered `invoice.paid` finds the
      // existing ledger row rather than recording the revenue twice.
      await this.ledger.recordPriced({
        type: 'subscription',
        payerId: row.userId,
        payeeId: null,
        amount: amountPaid,
        taxAmount: invoiceTax(invoice),
        currency: currencyOf(invoice) as CurrencyCode,
        ...(await this.attributionOf(row)),
        ...(await this.checkoutOf(row, invoice)),
        provider: 'stripe',
        providerRef: paymentIntentId ?? stripeInvoiceId,
        status: 'succeeded',
      });
    }

    await this.dunning.onPaymentSucceeded(row.id);
    await this.lifecycle.project(row.id);

    const stored = await this.invoices.findByStripeId(stripeInvoiceId);
    if (stored !== null && stored.pdfObjectKey === null) {
      await this.queues.add<InvoiceArchiveJob>(
        'invoice',
        INVOICE_ARCHIVE_JOB,
        { invoiceId: stored.id },
        { idempotencyKey: `invoice-archive:${stored.id}` },
      );
    }
  }

  /**
   * P92a · `MON-5`. What a renewal is attributed to: the plan charged, its
   * audience's stream (whatever the plan's status — a retired plan still
   * renews), and the country it was sold for, falling back to the billing
   * profile's for a row older than `billing_subscriptions.region`.
   */
  private async attributionOf(row: BillingSubscriptionRow): Promise<{
    stream: FeeStream | null;
    region?: string;
    planId: string;
  }> {
    const [audience, profile] = await Promise.all([
      this.plans.audienceOf(row.planId),
      row.region === null ? this.billing.findProfile(row.userId) : Promise.resolve(null),
    ]);
    const region = row.region ?? profile?.country ?? null;
    return {
      stream: subscriptionStreamOf(audience ?? undefined),
      ...(region === null ? {} : { region }),
      planId: row.planId,
    };
  }

  /**
   * TASK-092g · the surface and metadata of a charge. The **first** invoice
   * (`billing_reason: subscription_create`) was caused by a checkout, so it
   * carries what that checkout recorded — its surface and, when one sold it,
   * the "remove ads" prompt. Every later invoice is a renewal nobody was on a
   * screen for, and stays `system`.
   */
  private async checkoutOf(
    row: BillingSubscriptionRow,
    invoice: Record<string, unknown>,
  ): Promise<{ surface: CommerceSurface; metadata: Record<string, string> }> {
    const stripeInvoiceId = str(invoice, 'id') ?? '';
    const base = { surface: WEBHOOK_SURFACE, metadata: { stripe_invoice_id: stripeInvoiceId } };
    if (this.checkouts === undefined || str(invoice, 'billing_reason') !== 'subscription_create') {
      return base;
    }
    const checkout = await this.checkouts.checkoutOf(row.id);
    if (checkout === null) return base;
    return {
      surface: checkout.surface,
      metadata: { ...base.metadata, ...adPromptMetadata(checkout.prompt) },
    };
  }

  private async onFailed(
    row: BillingSubscriptionRow,
    invoice: Record<string, unknown>,
    stripeInvoiceId: string,
  ): Promise<void> {
    /*
     * The *failed* attempt is a ledger row too, and it matters: PDD §13 says
     * every money movement is a `transactions` row, and "we tried to take £8
     * and the card refused" is what makes the finance console's "failures"
     * panel possible at all. It is `failed`, which is a terminal status — the
     * retry is a new PaymentIntent and therefore a new row, so three attempts
     * leave three rows rather than one overwritten one.
     */
    const amountDue = num(invoice, 'amount_due') ?? 0;
    const paymentIntentId = idOf(invoice, 'payment_intent');
    if (amountDue > 0 && paymentIntentId !== null) {
      await this.ledger.recordPriced({
        type: 'subscription',
        payerId: row.userId,
        amount: amountDue,
        taxAmount: 0,
        currency: currencyOf(invoice) as CurrencyCode,
        // P92a · a failed attempt is attributed like the charge it tried to be,
        // so the finance console's failures split by stream, region and plan too.
        ...(await this.attributionOf(row)),
        ...(await this.checkoutOf(row, invoice)),
        provider: 'stripe',
        providerRef: paymentIntentId,
        status: 'failed',
      });
    }

    await this.dunning.onPaymentFailed({
      subscriptionId: row.id,
      invoiceId: stripeInvoiceId,
      amount: amountDue,
    });
  }
}

function secondsOf(source: Record<string, unknown>, key: string): Date | null {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value * 1_000) : null;
}
