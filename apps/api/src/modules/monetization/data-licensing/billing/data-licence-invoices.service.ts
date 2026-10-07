/**
 * Data licence invoices (TASK-106j · `MON-3`; feature map §39 "licensing
 * terms"; ADR-168).
 *
 * **One invoice per licence and delivery period.** The fee is the price the
 * licensee accepted, frozen with the terms (`data_licences_terms_guard`):
 *
 * - an **export** owes it once, as soon as its term has begun;
 * - a **feed** owes it for every ISO week or UTC month its term touches,
 *   whole, as each begins (`dataLicenceBillingPeriods`; PRD §12 q1161).
 *
 * The billing run, hourly (`data_licensing.billing_cron`, `api-worker`), in
 * order:
 *
 * 1. **raise** every period owed by now that has no invoice, under the
 *    licence's billing lock (`UNIQUE (licence_id, period)` is the last word);
 * 2. **charge** every pending invoice never attempted, claimed with one
 *    conditional update and charged off-session through
 *    `DATA_LICENCE_BILLING`, keyed `data-licence-invoice:<id>:<attempt>`;
 * 3. **reconcile** every pending invoice with a charge in flight by asking the
 *    ledger — the guarantee a lost `data_licence.payment.updated` needs (P86b).
 *
 * A release asked for in a period does steps 1 and 2 for **that** period
 * itself ({@link settleFor}), so a licensee never waits for the run: the
 * period's table is made only once its invoice is `paid` (or `nothing_due`).
 *
 * A decline, no card or no payer fails the invoice and makes the licence
 * **`past_due`**: nothing more is delivered under it. Nothing is re-charged
 * automatically (q516's rule); a member holding `permission.billing.manage`
 * pays it by hand, and the licence returns to `current` when its last failed
 * invoice is paid. `past_due` is not a licence state — no administrator
 * decided it, and paying ends it (the P106b rule).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  dataLicenceBillingPeriods,
  dataLicenceInvoicePayable,
  dataLicenceInvoiceSettled,
  dataLicenceInvoiceTermsOf,
  type AdminDataLicenceInvoice,
  type CurrencyCode,
  type DataLicenceInvoice,
  type DataLicenceInvoicePayment,
  type DataLicenceInvoiceStatus,
  type TransactionStatus,
} from '@jeiger/contracts';

import {
  DATA_LICENCE_BILLING,
  DataLicenceBillingRejectedError,
  type DataLicenceBillingPort,
  type DataLicenceChargeOutcome,
} from '../../../commerce/data-licence-billing/data-licence-billing.port.js';
import { BusinessService } from '../../../business/listing/business.service.js';
import { RbacService } from '../../../config/rbac/rbac.service.js';
import { DataLicensingStore, type LicenceRow } from '../data-licensing.store.js';
import { DataLicensingRejectedError } from '../data-licensing.types.js';
import { DataLicenceBillingStore, type InvoiceRow } from './data-licence-billing.store.js';

/** Licences raised, and invoices charged or reconciled, per run; the next run takes the rest. */
export const DATA_LICENCE_BILLING_BATCH = 200;

/**
 * An attempt claimed and never cited — the process died between the claim and
 * the provider's answer — is charged again after this long (ADR-119's figure).
 */
export const STALE_ATTEMPT_MS = 24 * 60 * 60 * 1000;

export const BILLING_PERMISSION = 'permission.billing.manage' as const;

export interface DataLicenceBillingRunResult {
  readonly raised: number;
  readonly charged: number;
  readonly failed: number;
  readonly reconciled: number;
}

const AGREED = new Set(['active', 'expired', 'terminated']);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';

@Injectable()
export class DataLicenceInvoicesService {
  private readonly logger = new Logger(DataLicenceInvoicesService.name);

  constructor(
    private readonly store: DataLicenceBillingStore,
    private readonly licensing: DataLicensingStore,
    private readonly businesses: BusinessService,
    private readonly rbac: RbacService,
    @Inject(DATA_LICENCE_BILLING) private readonly billing: DataLicenceBillingPort,
  ) {}

  /* --------------------------------------------------------------- the run */

  async run(
    now = new Date(),
    limit = DATA_LICENCE_BILLING_BATCH,
  ): Promise<DataLicenceBillingRunResult> {
    let raised = 0;
    let errors = 0;
    for (const licence of await this.store.billableLicences(now, limit)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one licence at a time, each under its lock.
        raised += (await this.raise(licence.id, now)).length;
      } catch (error) {
        errors += 1;
        this.logger.error(`could not invoice data licence ${licence.id}: ${messageOf(error)}`);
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
        this.logger.error(
          `could not charge data licence invoice ${invoice.id}: ${messageOf(error)}`,
        );
      }
    }
    if (raised + charged + reconciled > 0) {
      this.logger.log(
        `data licence billing: ${String(raised)} raised, ${String(charged)} charged (${String(failed)} failed), ${String(reconciled)} reconciled`,
      );
    }
    if (errors > 0) {
      // The rest were done; failing the job is what makes the retry and the alert see it.
      throw new Error(`the data licence billing run failed for ${String(errors)} item(s)`);
    }
    return { raised, charged, failed, reconciled };
  }

  /**
   * Raise every period a licence owes by `now` that has no invoice yet.
   * Answers the invoices raised — none when another caller raised them first.
   */
  async raise(licenceId: string, now = new Date()): Promise<InvoiceRow[]> {
    return this.store.transaction(async (manager) => {
      await this.store.lockLicenceBilling(licenceId, manager);
      const licence = await this.licensing.licence(licenceId, manager);
      if (licence === null) return [];
      const owed = owedPeriods(licence, now);
      if (owed.length === 0) return [];
      const invoiced = await this.store.periodsInvoiced(licence.id, manager);
      const terms = dataLicenceInvoiceTermsOf(licence.priceMinor ?? 0);
      const raised: InvoiceRow[] = [];
      for (const period of owed) {
        if (invoiced.has(period)) continue;
        // oxlint-disable-next-line no-await-in-loop -- in order, in one transaction.
        const invoice = await this.store.insertInvoice(manager, {
          licenceId: licence.id,
          businessId: licence.businessId,
          period,
          currency: licence.currency as CurrencyCode,
          priceMinor: licence.priceMinor ?? 0,
          amountMinor: terms.amountMinor,
          // The payer is fixed when the invoice is raised (ADR-119's rule); one
          // chosen since pays the next invoice, or this one by hand.
          payerUserId: licence.payerUserId,
          status: terms.status,
        });
        if (invoice !== null) raised.push(invoice);
      }
      return raised;
    });
  }

  /**
   * Charge one pending invoice off-session. `null` when another caller claimed
   * the attempt first. Never throws for a decline: a decline makes it `failed`.
   */
  async charge(invoice: InvoiceRow): Promise<DataLicenceChargeOutcome | null> {
    const claimed = await this.store.claimAttempt(invoice.id, invoice.attempts);
    if (claimed === null) return null;

    const payer = claimed.payerUserId;
    const outcome: DataLicenceChargeOutcome =
      payer === null
        ? { status: 'failed', transactionId: null, code: 'no_billing_member' }
        : await this.billing.chargeSaved({
            payerUserId: payer,
            businessId: claimed.businessId,
            amount: claimed.amountMinor,
            currency: claimed.currency,
            region: await this.regionOf(claimed.businessId),
            reference: claimed.id,
            idempotencyKey: `data-licence-invoice:${claimed.id}:${String(claimed.attempts)}`,
            metadata: { licence_id: claimed.licenceId, period: claimed.period },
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

  /* ------------------------------------------------------------- delivery */

  /**
   * What a release in `period` needs first: the licence not `past_due`, and
   * the period's invoice raised, charged and settled. Raises and charges it
   * here when the run has not yet, so the first ask in a period never waits
   * an hour. Refuses `past_due` (this or an earlier invoice failed) or
   * `payment_pending` (a charge is still in flight; ask again).
   */
  async settleFor(licence: LicenceRow, period: string, now = new Date()): Promise<void> {
    if (licence.billingStatus === 'past_due') throw pastDue();
    let invoice = await this.store.invoiceFor(licence.id, period);
    if (invoice === null) {
      await this.raise(licence.id, now);
      invoice = await this.store.invoiceFor(licence.id, period);
    }
    if (invoice === null) {
      // The period is not one the licence owes for — it is not in force, which
      // the caller has already refused; never deliver an unbilled period.
      throw new DataLicensingRejectedError(
        'not_in_force',
        'This licence is not in force, so nothing can be delivered under it.',
      );
    }
    if (invoice.status === 'pending' && invoice.attempts === 0) {
      await this.charge(invoice);
      invoice = (await this.store.invoice(invoice.id)) ?? invoice;
    } else if (invoice.status === 'pending' && invoice.transactionId !== null) {
      await this.reconcile(invoice);
      invoice = (await this.store.invoice(invoice.id)) ?? invoice;
    }
    if (dataLicenceInvoiceSettled(invoice.status)) return;
    if (invoice.status === 'failed') throw pastDue();
    throw new DataLicensingRejectedError(
      'payment_pending',
      'This period’s invoice is still being charged. Ask again in a few minutes.',
    );
  }

  /* -------------------------------------------------------------- licensee */

  /**
   * Make the caller the payer of a licence's next invoices. They must manage
   * billing at the business (the route asks; this asks again) and have a
   * saved card — whoever is charged agrees to it (the P101c rule).
   */
  async takeOverPayer(businessId: string, licenceId: string, userId: string): Promise<void> {
    const licence = await this.licensing.licence(licenceId);
    if (licence?.businessId !== businessId) throw notFound();
    if (!(await this.rbac.can(userId, BILLING_PERMISSION, businessId))) {
      throw new DataLicensingRejectedError(
        'invalid_transition',
        'Only a member who manages billing for the business can pay its licences.',
      );
    }
    if (!(await this.billing.hasSavedMethod(userId))) {
      throw new DataLicensingRejectedError(
        'no_payment_method',
        'Save a card first: the licence’s invoices are charged to it.',
      );
    }
    await this.store.setPayer(licence.id, userId);
  }

  /**
   * Pay a failed invoice by hand, on-session — the way out of `past_due`. A
   * new attempt is a new intent and a new ledger row; the failed one stays as
   * evidence (the P77 rule). The caller holds `permission.billing.manage` at
   * the business (the route asks); they need not be the licence's payer.
   */
  async payByHand(
    businessId: string,
    licenceId: string,
    invoiceId: string,
    payerUserId: string,
    paymentMethodId: string | undefined,
  ): Promise<DataLicenceInvoicePayment> {
    const invoice = await this.store.invoice(invoiceId);
    if (invoice?.businessId !== businessId || invoice.licenceId !== licenceId) {
      throw notFound();
    }
    if (!dataLicenceInvoicePayable(invoice.status)) {
      throw new DataLicensingRejectedError(
        'not_payable',
        `An invoice that is ${invoice.status} cannot be paid here.`,
      );
    }
    const claimed = await this.store.claimManualAttempt(invoice.id, invoice.attempts);
    if (claimed === null) {
      throw new DataLicensingRejectedError(
        'not_payable',
        'This invoice changed while it was being paid. Reload it and try again.',
      );
    }
    let result;
    try {
      result = await this.billing.checkout({
        payerUserId,
        businessId,
        amount: claimed.amountMinor,
        currency: claimed.currency,
        region: await this.regionOf(businessId),
        reference: claimed.id,
        paymentMethodId,
        idempotencyKey: `data-licence-invoice:${claimed.id}:${String(claimed.attempts)}`,
        metadata: { licence_id: claimed.licenceId, period: claimed.period },
      });
    } catch (error) {
      // Nothing was charged: the invoice is still failed, as it was.
      if (error instanceof DataLicenceBillingRejectedError) {
        throw new DataLicensingRejectedError(
          error.reason === 'not_configured' ? 'payments_unavailable' : error.reason,
          error.message,
        );
      }
      throw error;
    }
    await this.store.citeTransaction(claimed.id, result.transactionId);
    if (result.status === 'succeeded') {
      await this.settled(claimed.id, 'succeeded', result.transactionId);
    }
    return {
      invoiceId: claimed.id,
      transactionId: result.transactionId,
      status: result.status,
      clientSecret: result.clientSecret,
    };
  }

  /**
   * A payment for an invoice settled (`data_licence.payment.updated`, the
   * reconciliation, or a synchronous answer). Idempotent:
   *
   * - **success** pays the invoice whichever attempt it was — the intent named
   *   this invoice and the money arrived — and money for an invoice **already
   *   paid** (or that owed nothing) is refunded, never kept (P77);
   * - **failure** of the attempt the invoice cites fails it; a failure of a
   *   superseded attempt, or of an invoice already failed or paid, changes nothing.
   */
  async settled(
    invoiceId: string,
    status: TransactionStatus,
    transactionId: string,
  ): Promise<void> {
    const found = await this.store.invoice(invoiceId);
    if (found === null) {
      this.logger.warn(
        `a payment settled for data licence invoice ${invoiceId}, which does not exist`,
      );
      return;
    }
    if (status === 'succeeded') {
      const refund = await this.store.transaction(async (manager) => {
        await this.store.lockLicenceBilling(found.licenceId, manager);
        const invoice = await this.store.invoice(invoiceId, manager, true);
        if (invoice === null) return false;
        if (invoice.status === 'paid') return invoice.transactionId !== transactionId;
        if (invoice.status === 'nothing_due') return true;
        await this.store.markPaid(manager, invoice.id, transactionId, new Date());
        if ((await this.store.countFailed(invoice.licenceId, manager)) === 0) {
          await this.store.setBillingStatus(manager, invoice.licenceId, 'current');
        }
        return false;
      });
      if (refund) {
        this.logger.warn(
          `data licence invoice ${invoiceId} was already paid; refunding the second payment ${transactionId}`,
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

  /* ----------------------------------------------------------------- reads */

  async listForLicence(
    businessId: string,
    licenceId: string,
    page: { readonly after: string | null; readonly limit: number },
  ): Promise<{ items: DataLicenceInvoice[]; nextAfter: string | null }> {
    const licence = await this.licensing.licence(licenceId);
    if (licence?.businessId !== businessId) throw notFound();
    const listed = await this.page({ licenceId, businessId, status: null, ...page });
    return { items: listed.rows.map(invoiceView), nextAfter: listed.nextAfter };
  }

  async getForBusiness(
    businessId: string,
    licenceId: string,
    invoiceId: string,
  ): Promise<DataLicenceInvoice> {
    const invoice = await this.store.invoice(invoiceId);
    if (invoice?.businessId !== businessId || invoice.licenceId !== licenceId) throw notFound();
    return invoiceView(invoice);
  }

  /** The console's list: every licence's invoices, or one licence's or business's. */
  async list(filter: {
    readonly licenceId: string | null;
    readonly businessId: string | null;
    readonly status: DataLicenceInvoiceStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: AdminDataLicenceInvoice[]; nextAfter: string | null }> {
    const listed = await this.page(filter);
    return { items: listed.rows.map(adminInvoiceView), nextAfter: listed.nextAfter };
  }

  async get(invoiceId: string): Promise<AdminDataLicenceInvoice> {
    const invoice = await this.store.invoice(invoiceId);
    if (invoice === null) throw notFound();
    return adminInvoiceView(invoice);
  }

  /* --------------------------------------------------------------- private */

  private async page(filter: {
    readonly licenceId: string | null;
    readonly businessId: string | null;
    readonly status: DataLicenceInvoiceStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ rows: InvoiceRow[]; nextAfter: string | null }> {
    const rows = await this.store.invoices({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    return {
      rows: page,
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** Ask the ledger about a charge in flight. `true` when it had an outcome to apply. */
  private async reconcile(invoice: InvoiceRow): Promise<boolean> {
    if (invoice.transactionId === null) return false;
    const status = await this.billing.statusOf(invoice.transactionId);
    if (status === 'succeeded' || status === 'failed' || status === 'cancelled') {
      await this.settled(invoice.id, status, invoice.transactionId);
      return true;
    }
    return false;
  }

  private stale(invoice: InvoiceRow, now: Date): boolean {
    return (
      invoice.attempts > 0 &&
      invoice.transactionId === null &&
      now.getTime() - invoice.updatedAt.getTime() >= STALE_ATTEMPT_MS
    );
  }

  /** Fail a pending invoice and make its licence `past_due`. */
  private async fail(
    invoiceId: string,
    transactionId: string | null,
    reason: string,
  ): Promise<void> {
    const found = await this.store.invoice(invoiceId);
    if (found === null) return;
    const failed = await this.store.transaction(async (manager) => {
      await this.store.lockLicenceBilling(found.licenceId, manager);
      const invoice = await this.store.invoice(invoiceId, manager, true);
      if (invoice?.status !== 'pending') return false;
      if (
        transactionId !== null &&
        invoice.transactionId !== null &&
        invoice.transactionId !== transactionId
      ) {
        return false;
      }
      await this.store.markFailed(manager, invoice.id, reason);
      await this.store.setBillingStatus(manager, invoice.licenceId, 'past_due');
      return true;
    });
    if (failed) {
      this.logger.warn(
        `data licence invoice ${invoiceId} failed (${reason}); the licence is past due`,
      );
    }
  }

  private async regionOf(businessId: string): Promise<string | null> {
    try {
      const business = await this.businesses.get(businessId);
      return (await this.businesses.configContext(business.locationId)).region ?? null;
    } catch {
      return null;
    }
  }
}

/** The periods an agreed licence owes for by `now`; none for a licence never agreed. */
function owedPeriods(licence: LicenceRow, now: Date): string[] {
  if (
    !AGREED.has(licence.status) ||
    licence.startsAt === null ||
    licence.endsAt === null ||
    licence.currency === null
  ) {
    return [];
  }
  const stoppedAt =
    licence.endedAt !== null && licence.endedAt.getTime() < licence.endsAt.getTime()
      ? licence.endedAt
      : licence.endsAt;
  return dataLicenceBillingPeriods(
    {
      delivery: licence.delivery,
      cadence: licence.cadence,
      startsAt: licence.startsAt,
      endsAt: stoppedAt,
    },
    now,
  );
}

function notFound(): DataLicensingRejectedError {
  return new DataLicensingRejectedError('not_found', 'No such invoice.');
}

function pastDue(): DataLicensingRejectedError {
  return new DataLicensingRejectedError(
    'past_due',
    'An invoice of this licence is unpaid. Pay it to have data delivered again.',
  );
}

export function invoiceView(row: InvoiceRow): DataLicenceInvoice {
  return {
    id: row.id,
    licenceId: row.licenceId,
    businessId: row.businessId,
    period: row.period,
    currency: row.currency,
    amountMinor: row.amountMinor,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
  };
}

function adminInvoiceView(row: InvoiceRow): AdminDataLicenceInvoice {
  return { ...invoiceView(row), payerUserId: row.payerUserId, transactionId: row.transactionId };
}
