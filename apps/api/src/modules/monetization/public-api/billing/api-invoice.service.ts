/**
 * Invoicing the public API (P91b · `MON-3`, `MON-1`; feature map §39
 * "invoicing"; ADR-119 §2–§4).
 *
 * **One invoice per closed application-month.** The hourly rollup closes a
 * month at its first run after the month ends and never writes it again
 * (ADR-118 §9), so the billing run can raise an invoice from it knowing the
 * figures will not move. The invoice **fixes its terms when it is raised** — the
 * tier's monthly price (read then: q755's tier, q754's one currency), the
 * overage the rollup priced, and the billing member who will pay — so a tier
 * edited afterwards cannot change what is owed.
 *
 * The billing run, in order:
 *
 * 1. **raise** every closed month without an invoice, under the application's
 *    billing lock, `ON CONFLICT DO NOTHING` on `(application_id, month)` — two
 *    runs raise one invoice;
 * 2. **charge** every pending invoice never attempted: claim the attempt with one
 *    conditional update (so two runs cannot both charge), then `API_BILLING`
 *    off-session **after** commit (P60), keyed `api-invoice:<id>:<attempt>`;
 * 3. **reconcile** every pending invoice with a charge in flight by asking the
 *    ledger (`API_BILLING.statusOf`) — the guarantee a lost `api.payment.updated`
 *    needs (P86b).
 *
 * A decline, no card or no billing member makes the invoice `failed` and the
 * application `past_due`: the gateway answers 402 and the billing member is
 * told. Nothing is re-charged automatically (q516's rule); a member holding
 * `permission.billing.manage` pays it by hand, and the application returns to
 * `current` when its last failed invoice is paid. Every change to an
 * application's `billing_status` takes its billing lock first, so a payment and
 * a decline for two invoices of one application cannot race each other into
 * the wrong standing.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { apiInvoiceTerms, type TransactionStatus } from '@jeiger/contracts';

import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../../business/service-providers/service-providers.port.js';
import {
  API_BILLING,
  type ApiBillingPort,
  type ApiChargeOutcome,
  type ApiCheckoutResult,
} from '../../../commerce/api-billing/api-billing.port.js';
import { PublicApiRejectedError } from '../public-api.errors.js';
import { ownerOf, ownsRow } from '../public-api.owner.js';
import { PublicApiStore } from '../public-api.store.js';
import type { ApiInvoiceRow, ApiOwner, ApiUsageMonthlyRow } from '../public-api.types.js';
import { ApiBillingAnnouncer } from './api-billing.announcer.js';
import { ApiBillingStore } from './api-billing.store.js';

/** Invoices raised, charged or reconciled per run; the next run takes the rest. */
export const BILLING_BATCH = 200;

/**
 * An attempt claimed and never cited — the process died between the claim and
 * the provider's answer — is charged again after this long. Long enough that a
 * charge which did reach Stripe has announced itself (the webhook's
 * `jeiger_api_invoice` settles an invoice whatever it cites).
 */
export const STALE_ATTEMPT_MS = 24 * 60 * 60 * 1000;

export interface BillingRunResult {
  readonly raised: number;
  readonly charged: number;
  readonly failed: number;
  readonly reconciled: number;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';

@Injectable()
export class ApiInvoiceService {
  private readonly logger = new Logger(ApiInvoiceService.name);

  constructor(
    private readonly store: ApiBillingStore,
    private readonly api: PublicApiStore,
    private readonly announcer: ApiBillingAnnouncer,
    @Inject(API_BILLING) private readonly billing: ApiBillingPort,
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
  ) {}

  async run(now = new Date(), limit = BILLING_BATCH): Promise<BillingRunResult> {
    let raised = 0;
    let errors = 0;
    for (const month of await this.store.closedMonthsToInvoice(limit)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one application at a time, each under its lock.
        if ((await this.raise(month)) !== null) raised += 1;
      } catch (error) {
        errors += 1;
        this.logger.error(
          `could not invoice ${month.applicationId} for ${month.month}: ${messageOf(error)}`,
        );
      }
    }

    let charged = 0;
    let failed = 0;
    let reconciled = 0;
    for (const invoice of await this.store.pendingInvoices(limit)) {
      try {
        if (invoice.attempts === 0 || this.stale(invoice, now)) {
          // oxlint-disable-next-line no-await-in-loop -- one charge at a time keeps the pool free.
          const outcome = await this.charge(invoice);
          if (outcome !== null) charged += 1;
          if (outcome?.status === 'failed' || outcome?.status === 'no_method') failed += 1;
        } else if (invoice.transactionId !== null) {
          // oxlint-disable-next-line no-await-in-loop
          if (await this.reconcile(invoice)) reconciled += 1;
        }
      } catch (error) {
        errors += 1;
        this.logger.error(`could not charge API invoice ${invoice.id}: ${messageOf(error)}`);
      }
    }
    if (raised + charged + reconciled > 0) {
      this.logger.log(
        `API billing: ${String(raised)} raised, ${String(charged)} charged (${String(failed)} failed), ${String(reconciled)} reconciled`,
      );
    }
    if (errors > 0) {
      // The rest were done; failing the job is what makes the retry and the alert see it.
      throw new Error(`the API billing run failed for ${String(errors)} invoice(s)`);
    }
    return { raised, charged, failed, reconciled };
  }

  /**
   * Raise the invoice for one closed month, its terms fixed now. `null` when it
   * already exists. The tier and the business are read **before** the lock (P60).
   */
  async raise(month: ApiUsageMonthlyRow): Promise<ApiInvoiceRow | null> {
    if (month.status !== 'closed') return null;
    const [application, plan] = await Promise.all([
      this.api.findApplication(month.applicationId),
      this.api.findPlan(month.apiPlanId),
    ]);
    if (application === null) throw new Error(`month ${month.month} names a missing application`);
    if (plan === null) throw new Error(`month ${month.month} names a missing tier`);
    if (plan.currency !== month.currency) {
      // A tier's currency changed after its month closed: pricing one currency's
      // overage in another would be a number nobody agreed to. Left unbilled,
      // loudly, for a person (q754).
      throw new Error(
        `tier ${plan.id} is priced in ${plan.currency} but ${month.month} was metered in ${month.currency}`,
      );
    }
    const owner = ownerOf(application);
    const account = await this.store.findAccount(owner);
    const terms = apiInvoiceTerms(plan.priceMinor, month.overageAmountMinor);

    return this.store.transaction(async (manager) => {
      await this.store.lockApplicationBilling(application.id, manager);
      return this.store.insertInvoice(
        {
          applicationId: application.id,
          month: month.month,
          owner,
          apiPlanId: plan.id,
          planPriceMinor: terms.planPriceMinor,
          overageCalls: month.overageCalls,
          overageAmountMinor: terms.overageAmountMinor,
          amountMinor: terms.amountMinor,
          currency: month.currency,
          billingUserId: account?.billingUserId ?? null,
          status: terms.status,
        },
        manager,
      );
    });
  }

  /**
   * Charge one pending invoice off-session. `null` when another run claimed the
   * attempt first. Never throws for a decline: a decline makes it `failed`.
   */
  async charge(invoice: ApiInvoiceRow): Promise<ApiChargeOutcome | null> {
    const claimed = await this.store.claimAttempt(invoice.id, invoice.attempts);
    if (claimed === null) return null;

    const payer = claimed.billingUserId;
    const outcome: ApiChargeOutcome =
      payer === null
        ? { status: 'failed', transactionId: null, code: 'no_billing_member' }
        : await this.billing.chargeSaved({
            payerUserId: payer,
            businessId: claimed.businessId,
            amount: claimed.amountMinor,
            currency: claimed.currency,
            region: await this.countryOf(ownerOf(claimed)),
            reference: claimed.id,
            idempotencyKey: `api-invoice:${claimed.id}:${String(claimed.attempts)}`,
            metadata: {
              ...networkMetadata(claimed),
              month: claimed.month,
              application_id: claimed.applicationId,
              plan_price_minor: String(claimed.planPriceMinor),
              overage_amount_minor: String(claimed.overageAmountMinor),
            },
          });
    if (outcome.transactionId !== null) {
      await this.store.citeTransaction(claimed.id, outcome.transactionId);
    }

    if (outcome.status === 'succeeded' && outcome.transactionId !== null) {
      await this.settled(claimed.id, 'succeeded', outcome.transactionId);
    } else if (outcome.status === 'failed' || outcome.status === 'no_method') {
      await this.fail(
        claimed.id,
        outcome.transactionId,
        outcome.status === 'no_method' ? 'no_method' : (outcome.code ?? 'failed'),
      );
    }
    return outcome;
  }

  /**
   * Pay a failed invoice by hand, on-session — the way out of `past_due`. A new
   * attempt is a new intent and a new ledger row; the failed one stays as
   * evidence (the P77 rule). The caller holds `permission.billing.manage` at the
   * business, or `permission.network.manage` at the network (P100h; the route
   * asks); they need not be the billing member.
   */
  async payByHand(
    owner: ApiOwner,
    invoiceId: string,
    payerUserId: string,
    paymentMethodId: string | undefined,
  ): Promise<ApiCheckoutResult> {
    const invoice = await this.store.findInvoice(invoiceId);
    if (invoice === null || !ownsRow(owner, invoice)) {
      throw new PublicApiRejectedError('not_found', 'There is no such invoice.');
    }
    if (invoice.status !== 'failed') {
      throw new PublicApiRejectedError(
        'not_payable',
        `An invoice that is ${invoice.status} cannot be paid here.`,
      );
    }
    const claimed = await this.store.claimManualAttempt(invoice.id, invoice.attempts);
    if (claimed === null) {
      throw new PublicApiRejectedError(
        'not_payable',
        'This invoice changed while it was being paid. Reload it and try again.',
      );
    }
    const result = await this.billing.checkout({
      payerUserId,
      businessId: claimed.businessId,
      amount: claimed.amountMinor,
      currency: claimed.currency,
      region: await this.countryOf(owner),
      reference: claimed.id,
      paymentMethodId,
      idempotencyKey: `api-invoice:${claimed.id}:${String(claimed.attempts)}`,
      metadata: {
        ...networkMetadata(claimed),
        month: claimed.month,
        application_id: claimed.applicationId,
      },
    });
    await this.store.citeTransaction(claimed.id, result.transactionId);
    if (result.status === 'succeeded') {
      await this.settled(claimed.id, 'succeeded', result.transactionId);
    }
    return result;
  }

  /**
   * A payment for an invoice settled (`api.payment.updated`, the reconciliation,
   * or a synchronous answer). Idempotent:
   *
   * - **success** pays the invoice whichever attempt it was — the intent named
   *   this invoice and the money arrived — and money for an invoice **already
   *   paid** is refunded, never kept (P77);
   * - **failure** of the attempt the invoice cites fails it; a failure of a
   *   superseded attempt, or of an invoice already failed or paid, changes nothing.
   */
  async settled(
    invoiceId: string,
    status: TransactionStatus,
    transactionId: string,
  ): Promise<void> {
    const found = await this.store.findInvoice(invoiceId);
    if (found === null) {
      this.logger.warn(`a payment settled for API invoice ${invoiceId}, which does not exist`);
      return;
    }
    if (status === 'succeeded') {
      const refund = await this.store.transaction(async (manager) => {
        await this.store.lockApplicationBilling(found.applicationId, manager);
        const invoice = await this.store.lockInvoice(invoiceId, manager);
        if (invoice === null) return false;
        if (invoice.status === 'paid') return invoice.transactionId !== transactionId;
        if (invoice.status === 'nothing_due') return true;
        await this.store.markPaid(invoice.id, transactionId, new Date(), manager);
        if ((await this.store.countFailed(invoice.applicationId, manager)) === 0) {
          await this.store.setBillingStatus(invoice.applicationId, 'current', manager);
        }
        return false;
      });
      if (refund) {
        this.logger.warn(
          `API invoice ${invoiceId} was already paid; refunding the second payment ${transactionId}`,
        );
        await this.billing.refund(transactionId);
      }
      return;
    }
    if (status === 'failed' || status === 'cancelled') {
      if (found.transactionId !== null && found.transactionId !== transactionId) return;
      await this.fail(invoiceId, transactionId, status);
    }
  }

  /* ---------------------------------------------------------------- private */

  /** Ask the ledger about a charge in flight. `true` when it had an outcome to apply. */
  private async reconcile(invoice: ApiInvoiceRow): Promise<boolean> {
    if (invoice.transactionId === null) return false;
    const status = await this.billing.statusOf(invoice.transactionId);
    if (status === 'succeeded' || status === 'failed' || status === 'cancelled') {
      await this.settled(invoice.id, status, invoice.transactionId);
      return true;
    }
    return false;
  }

  private stale(invoice: ApiInvoiceRow, now: Date): boolean {
    return (
      invoice.attempts > 0 &&
      invoice.transactionId === null &&
      now.getTime() - invoice.updatedAt.getTime() >= STALE_ATTEMPT_MS
    );
  }

  /** Fail a pending invoice and make its application `past_due`, then tell the billing member. */
  private async fail(
    invoiceId: string,
    transactionId: string | null,
    reason: string,
  ): Promise<void> {
    const found = await this.store.findInvoice(invoiceId);
    if (found === null) return;
    const failed = await this.store.transaction(async (manager) => {
      await this.store.lockApplicationBilling(found.applicationId, manager);
      const invoice = await this.store.lockInvoice(invoiceId, manager);
      if (invoice?.status !== 'pending') return null;
      if (
        transactionId !== null &&
        invoice.transactionId !== null &&
        invoice.transactionId !== transactionId
      ) {
        return null;
      }
      await this.store.markFailed(invoice.id, reason, manager);
      await this.store.setBillingStatus(invoice.applicationId, 'past_due', manager);
      return invoice;
    });
    if (failed === null) return;
    const application = await this.api.findApplication(failed.applicationId).catch(() => null);
    await this.announcer.paymentFailed(
      { ...failed, status: 'failed', lastError: reason },
      application?.name ?? 'Your application',
    );
  }

  /** A business's listing country; a network has none (P100h), so its fees resolve globally. */
  private async countryOf(owner: ApiOwner): Promise<string | null> {
    if (owner.type === 'network') return null;
    const facts = await this.providers.describe([owner.id]).catch(() => undefined);
    return facts?.get(owner.id)?.country ?? null;
  }
}

/**
 * P100h · a network's invoice names its network in the ledger metadata, as a
 * business's names its business (commerce adds `business_id` itself).
 */
function networkMetadata(invoice: ApiInvoiceRow): Record<string, string> {
  return invoice.networkId === null ? {} : { network_id: invoice.networkId };
}
