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
 *   cache asks), and the billing member is told. A declined card is charged
 *   again only on the days `ads.card_retry_days` states after each decline
 *   (TASK-318, q516) — it ships empty, which is never; the dashboard pays it
 *   on-session either way. Each retry is a new attempt, a new intent and a new
 *   ledger row; the failed ones stay as evidence.
 * - The outcome of a payment that settles later arrives as
 *   `ad.payment.updated`, handled here idempotently.
 *
 * **P101c · an organization's invoice** (ADR-143 §4) is raised by
 * `EnterpriseInvoiceService` under its contract's terms and charged here when
 * it falls due, by the same `charge` and `settled`. Its standing is the
 * contract's `billing_status` rather than an `advertisers` row: a decline makes
 * the contract `past_due` and every one of its campaigns stops serving, and the
 * last failed invoice paid makes it `active` again.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { adCardRetryAt, type TransactionStatus } from '@jeiger/contracts';

import {
  AD_BILLING,
  type AdBillingPort,
  type AdCheckoutResult,
} from '../../commerce/ad-billing/ad-billing.port.js';
import { AdsAnnouncer } from '../ads.announcer.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EnterpriseAdsStore } from '../enterprise/enterprise-ads.store.js';
import type { AdInvoiceRow } from '../entities/ads.entities.js';
import type { EntityManager } from 'typeorm';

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
    private readonly enterprise: EnterpriseAdsStore,
    // TASK-318. Optional so a hand-built service retries nothing, the rule since P79.
    @Optional() private readonly config?: ConfigStore,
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
        );
      });
      for (const invoice of raised) {
        if (invoice.status !== 'pending') continue;
        invoices += 1;
        // The run's own clock, so a retry is counted from the day that was billed.
        // oxlint-disable-next-line no-await-in-loop
        if (!(await this.charge(invoice, now))) failed += 1;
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
   * TASK-318 · charge the declined cards whose retry has come due. Each is
   * moved back to `pending` under its lock — so a second run, or a payment by
   * hand that arrived first, finds nothing to do — and then charged exactly
   * as a new invoice is. Returns how many were tried and how many failed again.
   */
  async retryDue(now: Date, limit = 200): Promise<{ retried: number; failed: number }> {
    const ids = await this.store.invoicesDueForRetry(now, limit);
    let retried = 0;
    let failed = 0;
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one invoice at a time, each under its lock.
      const due = await this.store.transaction(async (manager) => {
        const locked = await this.store.lockInvoice(manager, id);
        if (locked === null || locked.status !== 'failed') return null;
        if (locked.nextRetryAt === null || locked.nextRetryAt.getTime() > now.getTime()) {
          return null;
        }
        await this.store.patchInvoice(manager, id, { status: 'pending', nextRetryAt: null });
        return { ...locked, status: 'pending' as const, nextRetryAt: null };
      });
      if (due === null) continue;
      retried += 1;
      // oxlint-disable-next-line no-await-in-loop
      if (!(await this.charge(due, now))) failed += 1;
    }
    if (retried > 0) this.logger.log(`ad billing: retried ${retried} card(s), ${failed} declined`);
    return { retried, failed };
  }

  /** `ads.card_retry_days` for this invoice; empty is never, and so is a row that cannot be read. */
  private async retrySchedule(invoice: AdInvoiceRow): Promise<readonly number[]> {
    // An organization's invoice follows its contract's net terms, not this schedule.
    if (invoice.contractId !== null || this.config === undefined) return [];
    try {
      return await this.config.get('ads.card_retry_days');
    } catch {
      return [];
    }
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
    if (invoice === null || invoice.businessId === null || invoice.businessId !== businessId) {
      throw new AdsRejectedError('not_found', 'There is no such invoice.');
    }
    return this.payInvoice(invoice, payerUserId, region, paymentMethodId);
  }

  /**
   * P101c · an organization's billing member paying a failed contract invoice
   * by hand — the same on-session way out of `past_due`. Another
   * organization's invoice is the same 404 as none.
   */
  async payOrganizationInvoice(
    organizationId: string,
    invoiceId: string,
    payerUserId: string,
    paymentMethodId: string | undefined,
  ): Promise<AdCheckoutResult> {
    const invoice = await this.store.findInvoice(invoiceId);
    if (invoice?.organizationId !== organizationId) {
      throw new AdsRejectedError('not_found', 'There is no such invoice.');
    }
    return this.payInvoice(invoice, payerUserId, null, paymentMethodId);
  }

  /** Charge one raised invoice now — the net-terms run, when it falls due. `true` unless it failed. */
  async chargeInvoice(invoice: AdInvoiceRow): Promise<boolean> {
    return this.charge(invoice);
  }

  private async payInvoice(
    invoice: AdInvoiceRow,
    payerUserId: string,
    region: string | null,
    paymentMethodId: string | undefined,
  ): Promise<AdCheckoutResult> {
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
      businessId: invoice.businessId,
      amount: Number(invoice.amountMinor),
      currency: invoice.currency as Parameters<AdBillingPort['checkout']>[0]['currency'],
      region,
      reference: invoice.id,
      paymentMethodId,
      idempotencyKey: `ad-invoice:${invoice.id}:${attempt}`,
      metadata: metadataOf(invoice),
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
    // Read before the lock is taken: nothing that needs a connection runs under it (P60).
    const named =
      status === 'succeeded' || this.config === undefined
        ? null
        : await this.store.findInvoice(invoiceId);
    const retrySchedule = named === null ? [] : await this.retrySchedule(named);
    const outcome = await this.store.transaction(async (manager) => {
      const invoice = await this.store.lockInvoice(manager, invoiceId);
      if (invoice === null || invoice.status === 'paid') return null;
      if (invoice.transactionId !== null && invoice.transactionId !== transactionId) return null;

      if (status === 'succeeded') {
        await this.store.patchInvoice(manager, invoice.id, {
          status: 'paid',
          paidAt: new Date(),
          transactionId,
          lastError: null,
          nextRetryAt: null,
        });
        await this.restoreStanding(manager, invoice);
        return null;
      }
      if (status === 'failed' || status === 'cancelled') {
        if (invoice.status === 'failed') return null;
        await this.store.patchInvoice(manager, invoice.id, {
          status: 'failed',
          lastError: status,
          nextRetryAt: adCardRetryAt(retrySchedule, invoice.attempts, new Date(), status),
        });
        await this.markPastDue(manager, invoice);
        return { ...invoice, status: 'failed' as const };
      }
      return null;
    });
    if (outcome !== null) await this.announcer.paymentFailed(outcome);
  }

  /* ---------------------------------------------------------------- private */

  /** Charge one pending invoice. `true` when it did not fail. */
  private async charge(invoice: AdInvoiceRow, now = new Date()): Promise<boolean> {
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
            metadata: metadataOf(invoice),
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

    // failed or no_method: past due until somebody pays it, or the retry does.
    const retrySchedule = await this.retrySchedule(invoice);
    const failed = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockInvoice(manager, invoice.id);
      if (locked === null || locked.status !== 'pending') return null;
      const reason = outcome.status === 'no_method' ? 'no_method' : (outcome.code ?? 'failed');
      await this.store.patchInvoice(manager, invoice.id, {
        status: 'failed',
        lastError: reason,
        nextRetryAt: adCardRetryAt(retrySchedule, attempt, now, reason),
      });
      await this.markPastDue(manager, invoice);
      return { ...locked, status: 'failed' as const, attempts: attempt };
    });
    if (failed !== null) await this.announcer.paymentFailed(failed);
    return false;
  }

  /** The payer stops being served: a business's advertiser row, or an organization's contract. */
  private async markPastDue(manager: EntityManager, invoice: AdInvoiceRow): Promise<void> {
    if (invoice.contractId !== null) {
      await this.enterprise.lockContract(manager, invoice.contractId);
      await this.enterprise.setBillingStatus(manager, invoice.contractId, 'past_due');
      return;
    }
    if (invoice.businessId === null) return;
    await this.store.lockAdvertiser(manager, invoice.businessId);
    await this.store.setAdvertiserStatus(manager, invoice.businessId, 'past_due');
  }

  /** Served again once nothing it owes has failed. */
  private async restoreStanding(manager: EntityManager, invoice: AdInvoiceRow): Promise<void> {
    if (invoice.contractId !== null) {
      await this.enterprise.lockContract(manager, invoice.contractId);
      const unpaid = await this.enterprise.countContractInvoices(manager, invoice.contractId, [
        'failed',
      ]);
      if (unpaid === 0)
        await this.enterprise.setBillingStatus(manager, invoice.contractId, 'active');
      return;
    }
    if (invoice.businessId === null) return;
    await this.store.lockAdvertiser(manager, invoice.businessId);
    const unpaid = await this.store.countInvoices(manager, invoice.businessId, ['failed']);
    if (unpaid === 0) await this.store.setAdvertiserStatus(manager, invoice.businessId, 'active');
  }
}

/** What a charge carries to the payment provider: the period, and whose contract it is. */
function metadataOf(invoice: AdInvoiceRow): Record<string, string> {
  return {
    period_start: invoice.periodStart,
    period_end: invoice.periodEnd,
    ...(invoice.organizationId === null ? {} : { organization_id: invoice.organizationId }),
    ...(invoice.contractId === null ? {} : { contract_id: invoice.contractId }),
  };
}
