/**
 * Billing auction spend (P79 · `ADS-1` "billing"; feature map §26; PDD §13;
 * ADR-087 §4, PRD §12 q501).
 *
 * **Postpaid, daily, bounded.** The daily `ads-billing` job invoices each
 * advertiser's *completed* days — a day that has ended in the campaign's own
 * zone — and charges the billing member's saved card off-session through
 * `AD_BILLING`. The most an advertiser can owe unbilled is therefore about a
 * day's budget per campaign, which is what makes postpaid safe to offer.
 *
 * - The invoice rows are written under the advertiser's lock with the
 *   statistics rows they cover marked in the same transaction, so two runs
 *   cannot bill a day twice; the charge happens after commit (nothing that
 *   needs a connection runs while a row lock is held — the P60 rule).
 * - A decline, no card or no billing member makes the invoice `failed` and the
 *   advertiser `past_due`: every auction campaign stops serving (the candidate
 *   cache asks), and the billing member is told. There is no automatic
 *   re-charge of a declined card (q516); the dashboard pays it on-session.
 * - The outcome of a payment that settles later arrives as
 *   `ad.payment.updated`, handled here idempotently.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { millisToMinor, type TransactionStatus } from '@jeiger/contracts';

import {
  AD_BILLING,
  type AdBillingPort,
  type AdCheckoutResult,
} from '../../commerce/ad-billing/ad-billing.port.js';
import { AdsAnnouncer } from '../ads.announcer.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import type { AdInvoiceRow } from '../entities/ads.entities.js';

export interface BillingRunResult {
  readonly advertisers: number;
  readonly invoices: number;
  readonly failed: number;
}

@Injectable()
export class AdInvoiceService {
  private readonly logger = new Logger(AdInvoiceService.name);

  constructor(
    private readonly store: AdsStore,
    private readonly announcer: AdsAnnouncer,
    @Inject(AD_BILLING) private readonly billing: AdBillingPort,
  ) {}

  /** The daily run. Returns what it did, for the job's log line. */
  async run(now: Date, limit = 500): Promise<BillingRunResult> {
    const businessIds = await this.store.advertisersWithUnbilled(now, limit);
    let invoices = 0;
    let failed = 0;
    for (const businessId of businessIds) {
      // oxlint-disable-next-line no-await-in-loop -- one advertiser at a time, each under its lock.
      const raised = await this.store.transaction(async (manager) => {
        const advertiser = await this.store.lockAdvertiser(manager, businessId);
        return this.store.invoiceUnbilled(
          manager,
          businessId,
          advertiser?.billingUserId ?? null,
          now,
          millisToMinor,
        );
      });
      for (const invoice of raised) {
        if (invoice.status !== 'pending') continue;
        invoices += 1;
        // oxlint-disable-next-line no-await-in-loop
        if (!(await this.charge(invoice))) failed += 1;
      }
    }
    if (businessIds.length > 0) {
      this.logger.log(
        `ad billing: ${businessIds.length} advertiser(s), ${invoices} invoice(s), ${failed} failed`,
      );
    }
    return { advertisers: businessIds.length, invoices, failed };
  }

  /**
   * Pay a failed invoice by hand, on-session — the `past_due` way out. A new
   * attempt is a new intent and a new ledger row; the failed one stays as
   * evidence (the P77 rule).
   */
  async payByHand(
    businessId: string,
    invoiceId: string,
    payerUserId: string,
    region: string | null,
    paymentMethodId: string | undefined,
  ): Promise<AdCheckoutResult> {
    const invoice = await this.store.findInvoice(invoiceId);
    if (invoice?.businessId !== businessId) {
      throw new AdsRejectedError('not_found', 'There is no such invoice.');
    }
    if (invoice.status !== 'failed') {
      throw new AdsRejectedError(
        'not_payable',
        `An invoice that is ${invoice.status} cannot be paid here.`,
      );
    }
    const attempt = invoice.attempts + 1;
    const result = await this.billing.checkout({
      type: 'ad_spend',
      payerUserId,
      businessId,
      amount: Number(invoice.amountMinor),
      currency: invoice.currency as Parameters<AdBillingPort['checkout']>[0]['currency'],
      region,
      reference: invoice.id,
      paymentMethodId,
      idempotencyKey: `ad-invoice:${invoice.id}:${attempt}`,
      metadata: { period_start: invoice.periodStart, period_end: invoice.periodEnd },
    });
    await this.store.transaction((manager) =>
      this.store.patchInvoice(manager, invoice.id, {
        transactionId: result.transactionId,
        attempts: attempt,
      }),
    );
    if (result.status === 'succeeded')
      await this.settled(invoice.id, 'succeeded', result.transactionId);
    return result;
  }

  /**
   * An invoice's payment settled (`ad.payment.updated`, or a synchronous
   * answer). Idempotent: a paid invoice stays paid, and a late failure of an
   * attempt that has since been superseded changes nothing.
   */
  async settled(
    invoiceId: string,
    status: TransactionStatus,
    transactionId: string,
  ): Promise<void> {
    const outcome = await this.store.transaction(async (manager) => {
      const invoice = await this.store.lockInvoice(manager, invoiceId);
      if (invoice === null || invoice.status === 'paid' || invoice.status === 'void') return null;
      if (invoice.transactionId !== null && invoice.transactionId !== transactionId) return null;

      if (status === 'succeeded') {
        await this.store.patchInvoice(manager, invoice.id, {
          status: 'paid',
          paidAt: new Date(),
          transactionId,
          lastError: null,
        });
        await this.store.lockAdvertiser(manager, invoice.businessId);
        const unpaid = await this.store.countInvoices(manager, invoice.businessId, ['failed']);
        if (unpaid === 0)
          await this.store.setAdvertiserStatus(manager, invoice.businessId, 'active');
        return null;
      }
      if (status === 'failed' || status === 'cancelled') {
        if (invoice.status === 'failed') return null;
        await this.store.patchInvoice(manager, invoice.id, { status: 'failed', lastError: status });
        await this.store.lockAdvertiser(manager, invoice.businessId);
        await this.store.setAdvertiserStatus(manager, invoice.businessId, 'past_due');
        return { ...invoice, status: 'failed' as const };
      }
      return null;
    });
    if (outcome !== null) await this.announcer.paymentFailed(outcome);
  }

  /* ---------------------------------------------------------------- private */

  /** Charge one pending invoice. `true` when it did not fail. */
  private async charge(invoice: AdInvoiceRow): Promise<boolean> {
    const payer = invoice.billingUserId;
    const attempt = invoice.attempts + 1;
    const outcome =
      payer === null
        ? ({ status: 'no_method', transactionId: null } as const)
        : await this.billing.chargeSaved({
            payerUserId: payer,
            businessId: invoice.businessId,
            amount: Number(invoice.amountMinor),
            currency: invoice.currency as Parameters<AdBillingPort['chargeSaved']>[0]['currency'],
            region: null,
            reference: invoice.id,
            idempotencyKey: `ad-invoice:${invoice.id}:${attempt}`,
            metadata: { period_start: invoice.periodStart, period_end: invoice.periodEnd },
          });

    await this.store.transaction((manager) =>
      this.store.patchInvoice(manager, invoice.id, {
        transactionId: outcome.transactionId,
        attempts: attempt,
      }),
    );

    if (outcome.status === 'succeeded' && outcome.transactionId !== null) {
      await this.settled(invoice.id, 'succeeded', outcome.transactionId);
      return true;
    }
    if (outcome.status === 'pending') return true;

    // failed or no_method: past due until somebody pays it.
    const failed = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockInvoice(manager, invoice.id);
      if (locked === null || locked.status !== 'pending') return null;
      const reason = outcome.status === 'no_method' ? 'no_method' : (outcome.code ?? 'failed');
      await this.store.patchInvoice(manager, invoice.id, { status: 'failed', lastError: reason });
      await this.store.lockAdvertiser(manager, invoice.businessId);
      await this.store.setAdvertiserStatus(manager, invoice.businessId, 'past_due');
      return { ...locked, status: 'failed' as const, attempts: attempt };
    });
    if (failed !== null) await this.announcer.paymentFailed(failed);
    return false;
  }
}
