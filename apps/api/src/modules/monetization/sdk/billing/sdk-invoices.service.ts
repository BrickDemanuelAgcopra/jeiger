/**
 * SDK licence invoices and rev-share statements (TASK-107d · `MON-4`; feature
 * map §39 "SDK license manager, keys, usage metering, revenue-share"; ADR-173).
 *
 * **One bill per licence, UTC month and kind:**
 *
 * - the **invoice** (`licence`) is raised by the hourly run for every month
 *   `sdkBillingMonths` owes once its usage is final, priced by the
 *   `sdk_licence` `fee_schedule` row keyed on the licensee partner, on the
 *   month's metered calls, as of the month's last instant (q1193);
 * - the **statement** (`rev_share`) is raised when the licensee declares its
 *   gross for an owed month, priced by the `sdk_rev_share` row on that gross
 *   in its currency and capped at it (q1194, q1195).
 *
 * The billing run, hourly (`sdk.billing_cron`, `api-worker`), in order:
 *
 * 1. **raise** each owed month's invoice under the licence's billing lock
 *    (`UNIQUE (licence_id, month, kind)` is the last word);
 * 2. **charge** every pending bill never attempted, claimed with one
 *    conditional update and charged off-session through `SDK_BILLING`, keyed
 *    `sdk-invoice:<id>:<attempt>`;
 * 3. **reconcile** every pending bill with a charge in flight by asking the
 *    ledger — the guarantee a lost `sdk.payment.updated` needs (P86b).
 *
 * A decline, no card or no payer fails the bill and makes the licence
 * **`past_due`**: the engine gateway refuses its keys (402) until a member
 * holding `permission.billing.manage` pays the bill by hand, and the licence
 * returns to `current` when its last failed bill is paid. Nothing re-charges
 * automatically (q516's rule) and `past_due` is never a licence state (the
 * P106b rule) — paying ends it; no administrator has to (q1196).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  sdkBillingMonths,
  sdkInvoicePayable,
  sdkLicenceInvoiceTermsOf,
  sdkMonthBounds,
  sdkRevShareTermsOf,
  type AdminSdkInvoice,
  type CurrencyCode,
  type FeeScheduleRow,
  type FeeStream,
  type SdkInvoice,
  type SdkInvoiceKind,
  type SdkInvoicePayment,
  type SdkInvoiceStatus,
  type SdkRevShareDeclaration,
  type TransactionStatus,
} from '@jeiger/contracts';

import {
  SDK_BILLING,
  SdkBillingRejectedError,
  type SdkBillingPort,
  type SdkChargeOutcome,
} from '../../../commerce/sdk-billing/sdk-billing.port.js';
import { BusinessService } from '../../../business/listing/business.service.js';
import { RbacService } from '../../../config/rbac/rbac.service.js';
import { SDK_LICENSEES, type SdkLicenseesPort } from '../../affiliates/sdk-licensees.port.js';
import { FEE_ENGINE, type FeeEnginePort } from '../../fees/fee.port.js';
import { SdkStore } from '../sdk.store.js';
import { SdkRejectedError, type SdkLicenceRow } from '../sdk.types.js';
import { SdkBillingStore, type SdkInvoiceRow } from './sdk-billing.store.js';

/** Months raised, and bills charged or reconciled, per run; the next run takes the rest. */
export const SDK_BILLING_BATCH = 200;

/**
 * An attempt claimed and never cited — the process died between the claim and
 * the provider's answer — is charged again after this long (ADR-119's figure).
 */
export const SDK_STALE_ATTEMPT_MS = 24 * 60 * 60 * 1000;

export const SDK_BILLING_PERMISSION = 'permission.billing.manage' as const;

export interface SdkBillingRunResult {
  readonly raised: number;
  readonly charged: number;
  readonly failed: number;
  readonly reconciled: number;
}

const STREAM: Readonly<Record<SdkInvoiceKind, FeeStream>> = {
  licence: 'sdk_licence',
  rev_share: 'sdk_rev_share',
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';

@Injectable()
export class SdkInvoicesService {
  private readonly logger = new Logger(SdkInvoicesService.name);

  constructor(
    private readonly store: SdkBillingStore,
    private readonly licences: SdkStore,
    private readonly businesses: BusinessService,
    private readonly rbac: RbacService,
    @Inject(SDK_LICENSEES) private readonly licensees: SdkLicenseesPort,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(SDK_BILLING) private readonly billing: SdkBillingPort,
  ) {}

  /* --------------------------------------------------------------- the run */

  async run(now = new Date(), limit = SDK_BILLING_BATCH): Promise<SdkBillingRunResult> {
    let raised = 0;
    let errors = 0;
    for (const due of await this.store.billableMonths(now, limit)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one licence month at a time, each under its lock.
        if ((await this.raise(due.licenceId, due.month, now)) !== null) raised += 1;
      } catch (error) {
        errors += 1;
        this.logger.error(
          `could not invoice SDK licence ${due.licenceId} for ${due.month}: ${messageOf(error)}`,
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
        this.logger.error(`could not charge SDK bill ${invoice.id}: ${messageOf(error)}`);
      }
    }
    if (raised + charged + reconciled > 0) {
      this.logger.log(
        `SDK billing: ${String(raised)} raised, ${String(charged)} charged (${String(failed)} failed), ${String(reconciled)} reconciled`,
      );
    }
    if (errors > 0) {
      // The rest were done; failing the job is what makes the retry and the alert see it.
      throw new Error(`the SDK billing run failed for ${String(errors)} item(s)`);
    }
    return { raised, charged, failed, reconciled };
  }

  /**
   * Raise a licence month's invoice if it is owed, its usage is final and it
   * has none. Answers the invoice raised — `null` when another caller raised
   * it first, or it is not owed or not final yet.
   */
  async raise(licenceId: string, month: string, now = new Date()): Promise<SdkInvoiceRow | null> {
    const licence = await this.licences.licence(licenceId);
    if (licence === null || !sdkBillingMonths(licence, now).includes(month)) return null;
    // Asked before the lock (P60): the partner, its business and the price.
    const parties = await this.partiesOf(licence);
    const row = await this.priceRow('licence', licence.partnerId, parties.region, month);

    return this.store.transaction(async (manager) => {
      await this.store.lockLicenceBilling(licenceId, manager);
      if ((await this.store.invoiceFor(licenceId, month, 'licence', manager)) !== null) {
        return null;
      }
      const usage = await this.store.monthFinal(licenceId, month, manager);
      if (!usage.final) return null;
      const terms = sdkLicenceInvoiceTermsOf(row, usage.calls);
      const locked = await this.licences.licence(licenceId, manager);
      return this.store.insertInvoice(manager, {
        licenceId,
        partnerId: licence.partnerId,
        businessId: parties.businessId,
        month,
        kind: 'licence',
        base: usage.calls,
        currency: (row?.currency as CurrencyCode | undefined) ?? null,
        // Cited even when it prices nothing, so the console can say which row decided.
        feeScheduleId: row?.id ?? null,
        amountMinor: terms.amountMinor,
        // The payer is fixed when the bill is raised (ADR-119's rule); one
        // chosen since pays the next bill, or this one by hand.
        payerUserId: locked?.payerUserId ?? licence.payerUserId,
        declaredBy: null,
        status: terms.status,
      });
    });
  }

  /**
   * Charge one pending bill off-session. `null` when another caller claimed
   * the attempt first. Never throws for a decline: a decline makes it `failed`.
   */
  async charge(invoice: SdkInvoiceRow): Promise<SdkChargeOutcome | null> {
    const claimed = await this.store.claimAttempt(invoice.id, invoice.attempts);
    if (claimed === null) return null;

    const outcome = await this.chargeClaimed(claimed);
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

  /* -------------------------------------------------------------- licensee */

  /**
   * The licensee's rev-share statement for an ended month the licence owes
   * (q1195): priced at once and charged by the next run. Declared once; the
   * caller holds `permission.billing.manage` at the business (the route asks).
   */
  async declare(
    licence: SdkLicenceRow,
    input: SdkRevShareDeclaration,
    userId: string,
    now = new Date(),
  ): Promise<SdkInvoice> {
    if (!sdkBillingMonths(licence, now).includes(input.month)) {
      throw new SdkRejectedError(
        'month_not_billable',
        'A statement is declared for a month that has ended and that the licence was in force for.',
      );
    }
    const parties = await this.partiesOf(licence);
    const found = await this.priceRow('rev_share', licence.partnerId, parties.region, input.month);
    // A row in another currency prices nothing (the brand rev-share's rule).
    const row = found?.currency === input.currency ? found : null;
    const terms = sdkRevShareTermsOf(row, input.grossMinor);

    const declared = await this.store.transaction(async (manager) => {
      await this.store.lockLicenceBilling(licence.id, manager);
      const locked = await this.licences.licence(licence.id, manager);
      return this.store.insertInvoice(manager, {
        licenceId: licence.id,
        partnerId: licence.partnerId,
        businessId: parties.businessId,
        month: input.month,
        kind: 'rev_share',
        base: input.grossMinor,
        currency: input.currency,
        feeScheduleId: row?.id ?? null,
        amountMinor: terms.amountMinor,
        payerUserId: locked?.payerUserId ?? licence.payerUserId,
        declaredBy: userId,
        status: terms.status,
      });
    });
    if (declared === null) {
      throw new SdkRejectedError(
        'already_declared',
        `The statement for ${input.month} was already declared.`,
      );
    }
    return invoiceView(declared);
  }

  /**
   * Make the caller the payer of a licence's next bills. They must manage
   * billing at the business (the route asks; this asks again) and have a
   * saved card — whoever is charged agrees to it (the P101c rule).
   */
  async takeOverPayer(businessId: string, licence: SdkLicenceRow, userId: string): Promise<void> {
    if (!(await this.rbac.can(userId, SDK_BILLING_PERMISSION, businessId))) {
      throw new SdkRejectedError(
        'not_billing_member',
        'Only a member who manages billing for the business can pay its licences.',
      );
    }
    if (!(await this.billing.hasSavedMethod(userId))) {
      throw new SdkRejectedError(
        'no_payment_method',
        'Save a card first: the licence’s bills are charged to it.',
      );
    }
    await this.store.setPayer(licence.id, userId);
  }

  /**
   * Pay a failed bill by hand, on-session — the way out of `past_due`. A new
   * attempt is a new intent and a new ledger row; the failed one stays as
   * evidence (the P77 rule). The caller holds `permission.billing.manage` at
   * the business (the route asks); they need not be the licence's payer.
   */
  async payByHand(
    businessId: string,
    licenceId: string,
    invoiceId: string,
    payerUserId: string,
    paymentMethodId: string | undefined,
  ): Promise<SdkInvoicePayment> {
    const invoice = await this.store.invoice(invoiceId);
    if (invoice?.businessId !== businessId || invoice.licenceId !== licenceId) {
      throw notFound();
    }
    if (!sdkInvoicePayable(invoice.status)) {
      throw new SdkRejectedError(
        'not_payable',
        `A bill that is ${invoice.status} cannot be paid here.`,
      );
    }
    const claimed = await this.store.claimManualAttempt(invoice.id, invoice.attempts);
    if (claimed === null) {
      throw new SdkRejectedError(
        'not_payable',
        'This bill changed while it was being paid. Reload it and try again.',
      );
    }
    const { currency, feeScheduleId } = chargeable(claimed);
    let result;
    try {
      result = await this.billing.checkout({
        kind: claimed.kind,
        payerUserId,
        businessId,
        amount: claimed.amountMinor,
        currency,
        region: await this.regionOf(businessId),
        reference: claimed.id,
        feeScheduleId,
        paymentMethodId,
        idempotencyKey: `sdk-invoice:${claimed.id}:${String(claimed.attempts)}`,
        metadata: metadataOf(claimed),
      });
    } catch (error) {
      // Nothing was charged: the bill is still failed, as it was.
      if (error instanceof SdkBillingRejectedError) {
        throw new SdkRejectedError(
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
   * A payment for a bill settled (`sdk.payment.updated`, the reconciliation,
   * or a synchronous answer). Idempotent:
   *
   * - **success** pays the bill whichever attempt it was — the intent named
   *   this bill and the money arrived — and money for a bill **already paid**
   *   (or that owed nothing) is refunded, never kept (P77);
   * - **failure** of the attempt the bill cites fails it; a failure of a
   *   superseded attempt, or of a bill already failed or paid, changes nothing.
   */
  async settled(
    invoiceId: string,
    status: TransactionStatus,
    transactionId: string,
  ): Promise<void> {
    const found = await this.store.invoice(invoiceId);
    if (found === null) {
      this.logger.warn(`a payment settled for SDK bill ${invoiceId}, which does not exist`);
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
          `SDK bill ${invoiceId} was already paid; refunding the second payment ${transactionId}`,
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
  ): Promise<{ items: SdkInvoice[]; nextAfter: string | null }> {
    const listed = await this.page({ licenceId, businessId, kind: null, status: null, ...page });
    return { items: listed.rows.map(invoiceView), nextAfter: listed.nextAfter };
  }

  async getForBusiness(
    businessId: string,
    licenceId: string,
    invoiceId: string,
  ): Promise<SdkInvoice> {
    const invoice = await this.store.invoice(invoiceId);
    if (invoice?.businessId !== businessId || invoice.licenceId !== licenceId) throw notFound();
    return invoiceView(invoice);
  }

  /** The console's list: every licence's bills, or one licence's, kind's or status's. */
  async list(filter: {
    readonly licenceId: string | null;
    readonly kind: SdkInvoiceKind | null;
    readonly status: SdkInvoiceStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ items: AdminSdkInvoice[]; nextAfter: string | null }> {
    const listed = await this.page({ ...filter, businessId: null });
    return { items: listed.rows.map(adminInvoiceView), nextAfter: listed.nextAfter };
  }

  async get(invoiceId: string): Promise<AdminSdkInvoice> {
    const invoice = await this.store.invoice(invoiceId);
    if (invoice === null) throw notFound();
    return adminInvoiceView(invoice);
  }

  /* --------------------------------------------------------------- private */

  private async page(filter: {
    readonly licenceId: string | null;
    readonly businessId: string | null;
    readonly kind: SdkInvoiceKind | null;
    readonly status: SdkInvoiceStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<{ rows: SdkInvoiceRow[]; nextAfter: string | null }> {
    const rows = await this.store.invoices({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    return {
      rows: page,
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** The off-session charge of a claimed attempt; no payer fails it as `no_billing_member`. */
  private async chargeClaimed(claimed: SdkInvoiceRow): Promise<SdkChargeOutcome> {
    if (claimed.payerUserId === null) {
      return { status: 'failed', transactionId: null, code: 'no_billing_member' };
    }
    const { currency, feeScheduleId } = chargeable(claimed);
    return this.billing.chargeSaved({
      kind: claimed.kind,
      payerUserId: claimed.payerUserId,
      businessId: claimed.businessId,
      amount: claimed.amountMinor,
      currency,
      region: await this.regionOf(claimed.businessId),
      reference: claimed.id,
      feeScheduleId,
      idempotencyKey: `sdk-invoice:${claimed.id}:${String(claimed.attempts)}`,
      metadata: metadataOf(claimed),
    });
  }

  /** Ask the ledger about a charge in flight. `true` when it had an outcome to apply. */
  private async reconcile(invoice: SdkInvoiceRow): Promise<boolean> {
    if (invoice.transactionId === null) return false;
    const status = await this.billing.statusOf(invoice.transactionId);
    if (status === 'succeeded' || status === 'failed' || status === 'cancelled') {
      await this.settled(invoice.id, status, invoice.transactionId);
      return true;
    }
    return false;
  }

  private stale(invoice: SdkInvoiceRow, now: Date): boolean {
    return (
      invoice.attempts > 0 &&
      invoice.transactionId === null &&
      now.getTime() - invoice.updatedAt.getTime() >= SDK_STALE_ATTEMPT_MS
    );
  }

  /** Fail a pending bill and make its licence `past_due`, which stops its keys. */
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
      this.logger.warn(`SDK bill ${invoiceId} failed (${reason}); the licence is past due`);
    }
  }

  /** The licensee's business and its region. A licence's partner is always a business (q1187). */
  private async partiesOf(
    licence: SdkLicenceRow,
  ): Promise<{ readonly businessId: string; readonly region: string | null }> {
    const partner = await this.licensees.partner(licence.partnerId);
    if (partner?.businessId == null) {
      throw new Error(`SDK licence ${licence.id}'s partner ${licence.partnerId} is no business`);
    }
    return { businessId: partner.businessId, region: await this.regionOf(partner.businessId) };
  }

  /**
   * The row that prices a kind for the licensee in a month, as of the month's
   * last instant — a row edited mid-month applies to the month it is in force
   * at the end of (the API overage's rule). `null` for none.
   */
  private async priceRow(
    kind: SdkInvoiceKind,
    partnerId: string,
    region: string | null,
    month: string,
  ): Promise<FeeScheduleRow | null> {
    const [row] = await this.fees.explain({
      stream: STREAM[kind],
      partnerId,
      ...(region === null ? {} : { region }),
      at: new Date(sdkMonthBounds(month).until.getTime() - 1),
    });
    return row ?? null;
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

/** What a pending or failed bill is charged in, and the row that priced it — both set when it owes anything. */
function chargeable(invoice: SdkInvoiceRow): {
  readonly currency: CurrencyCode;
  readonly feeScheduleId: string;
} {
  if (invoice.currency === null || invoice.feeScheduleId === null) {
    // `sdk_invoices_priced_check` and `_currency_check` make this unreachable.
    throw new Error(`SDK bill ${invoice.id} owes money but names no price`);
  }
  return { currency: invoice.currency, feeScheduleId: invoice.feeScheduleId };
}

function metadataOf(invoice: SdkInvoiceRow): Record<string, string> {
  return {
    licence_id: invoice.licenceId,
    month: invoice.month,
    kind: invoice.kind,
    partner_id: invoice.partnerId,
  };
}

function notFound(): SdkRejectedError {
  return new SdkRejectedError('not_found', 'No such bill.');
}

export function invoiceView(row: SdkInvoiceRow): SdkInvoice {
  return {
    id: row.id,
    licenceId: row.licenceId,
    kind: row.kind,
    month: row.month,
    calls: row.kind === 'licence' ? row.base : null,
    grossMinor: row.kind === 'rev_share' ? row.base : null,
    currency: row.currency,
    amountMinor: row.amountMinor,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
  };
}

function adminInvoiceView(row: SdkInvoiceRow): AdminSdkInvoice {
  return {
    ...invoiceView(row),
    partnerId: row.partnerId,
    businessId: row.businessId,
    payerUserId: row.payerUserId,
    feeScheduleId: row.feeScheduleId,
    transactionId: row.transactionId,
    declaredBy: row.declaredBy,
  };
}
