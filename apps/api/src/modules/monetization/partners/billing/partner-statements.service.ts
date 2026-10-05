/**
 * Partner statements (TASK-106b · `MON-3`; feature map §39 "pay monthly
 * membership"; ADR-163).
 *
 * **One statement per certification, month (UTC) and currency.** The billing
 * run, hourly, in order:
 *
 * 1. **raise** a statement for every certification with something to bill this
 *    month — under the certification's billing lock:
 *    - the **membership**, when the certification is `certified` and this
 *      month's membership has not been decided: the `certified_membership` row
 *      in force at the month's start, keyed on the program and the listing's
 *      country, applied to a base of zero (`membershipFeeOf`). Asked once per
 *      month (`partner_membership_months`), so a free month is not asked again
 *      and a priced one is billed once. Not asked while `certified_partners` is
 *      off for the listing's country — a switched-off program sells nothing;
 *    - every **commission entry** recorded before the month began that no
 *      statement carries, claw-backs included, grouped by currency;
 *    - the **credit** the certification's previous statement in that currency
 *      carried forward. A negative total charges nothing and is carried again
 *      (`partnerStatementTermsOf`; PRD §12 q1104);
 * 2. **charge** every pending statement never attempted, claimed with one
 *    conditional update and charged off-session through `PARTNER_BILLING`
 *    **after** commit (P60), keyed `partner-statement:<id>:<attempt>`;
 * 3. **reconcile** every pending statement with a charge in flight by asking
 *    the ledger — the guarantee a lost `partner.payment.updated` needs (P86b).
 *
 * A decline, no card or no billing member makes the statement `failed` and the
 * certification **`past_due`**: the badge and new referred jobs stop
 * (`PartnersStore.certifiedOf` reads only `current` members) and the billing
 * member is told. Nothing is re-charged automatically (q516's rule); a member
 * holding `permission.billing.manage` pays it by hand, and the certification
 * returns to `current` when its last failed statement is paid. `past_due` is
 * not a certification state — no administrator decided it, and paying ends it.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  commissionNetOf,
  membershipFeeOf,
  partnerStatementPayable,
  partnerStatementTermsOf,
  statementMonthOf,
  statementMonthStart,
  type CurrencyCode,
  type TransactionStatus,
} from '@jeiger/contracts';

import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../../business/service-providers/service-providers.port.js';
import {
  PARTNER_BILLING,
  PartnerBillingRejectedError,
  type PartnerBillingPort,
  type PartnerChargeOutcome,
  type PartnerCheckoutResult,
} from '../../../commerce/partner-billing/partner-billing.port.js';
import { FlagsService } from '../../../flags/flags.service.js';
import { FEE_ENGINE, type FeeEnginePort } from '../../fees/fee.port.js';
import { PartnersStore } from '../partners.store.js';
import { PartnerRejectedError } from '../partners.types.js';
import { PartnerBillingAnnouncer } from './partner-billing.announcer.js';
import {
  PartnerBillingStore,
  type StatementRow,
  type UnbilledEntry,
} from './partner-billing.store.js';

/** Certifications raised, and statements charged or reconciled, per run; the next run takes the rest. */
export const PARTNER_BILLING_BATCH = 200;

/**
 * An attempt claimed and never cited — the process died between the claim and
 * the provider's answer — is charged again after this long (ADR-119's figure).
 */
export const STALE_ATTEMPT_MS = 24 * 60 * 60 * 1000;

export interface PartnerBillingRunResult {
  readonly raised: number;
  readonly charged: number;
  readonly failed: number;
  readonly reconciled: number;
}

/** The membership the run decided before taking the lock (P60). */
interface MembershipQuote {
  readonly amountMinor: number;
  readonly currency: CurrencyCode | null;
  readonly feeScheduleId: string | null;
}

const NO_MEMBERSHIP: MembershipQuote = { amountMinor: 0, currency: null, feeScheduleId: null };

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'unknown error';

@Injectable()
export class PartnerStatementsService {
  private readonly logger = new Logger(PartnerStatementsService.name);

  constructor(
    private readonly store: PartnerBillingStore,
    private readonly partners: PartnersStore,
    private readonly announcer: PartnerBillingAnnouncer,
    private readonly flags: FlagsService,
    @Inject(PARTNER_BILLING) private readonly billing: PartnerBillingPort,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
  ) {}

  async run(now = new Date(), limit = PARTNER_BILLING_BATCH): Promise<PartnerBillingRunResult> {
    const month = statementMonthOf(now);
    let raised = 0;
    let errors = 0;
    for (const certificationId of await this.store.certificationsToBill(
      month,
      statementMonthStart(month),
      limit,
    )) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one certification at a time, each under its lock.
        raised += (await this.raise(certificationId, now)).length;
      } catch (error) {
        errors += 1;
        this.logger.error(
          `could not raise ${month} for certification ${certificationId}: ${messageOf(error)}`,
        );
      }
    }

    let charged = 0;
    let failed = 0;
    let reconciled = 0;
    for (const statement of await this.store.pendingStatements(limit)) {
      try {
        if (statement.attempts === 0 || this.stale(statement, now)) {
          // oxlint-disable-next-line no-await-in-loop -- one charge at a time keeps the pool free.
          const outcome = await this.charge(statement);
          if (outcome !== null) charged += 1;
          if (outcome?.status === 'failed' || outcome?.status === 'no_method') failed += 1;
        } else if (statement.transactionId !== null) {
          // oxlint-disable-next-line no-await-in-loop
          if (await this.reconcile(statement)) reconciled += 1;
        }
      } catch (error) {
        errors += 1;
        this.logger.error(
          `could not charge partner statement ${statement.id}: ${messageOf(error)}`,
        );
      }
    }
    if (raised + charged + reconciled > 0) {
      this.logger.log(
        `partner billing: ${String(raised)} raised, ${String(charged)} charged (${String(failed)} failed), ${String(reconciled)} reconciled`,
      );
    }
    if (errors > 0) {
      // The rest were done; failing the job is what makes the retry and the alert see it.
      throw new Error(`the partner billing run failed for ${String(errors)} item(s)`);
    }
    return { raised, charged, failed, reconciled };
  }

  /**
   * Raise this month's statements for one certification. Answers the
   * statements raised — none when there was nothing to bill or another run
   * raised them first.
   */
  async raise(certificationId: string, now = new Date()): Promise<StatementRow[]> {
    const month = statementMonthOf(now);
    const monthStart = statementMonthStart(month);
    const seen = await this.partners.certification(certificationId);
    if (seen === null) return [];

    // Everything another module answers is asked before the lock (P60).
    const country = await this.countryOf(seen.businessId);
    const quote =
      seen.state === 'certified'
        ? await this.membershipQuote(seen.programId, country, monthStart)
        : NO_MEMBERSHIP;
    const billingUserId = await this.store.billingUserOf(seen.businessId);

    return this.store.transaction(async (manager) => {
      await this.store.lockCertificationBilling(certificationId, manager);
      const certification = await this.partners.certification(certificationId, manager);
      if (certification === null) return [];

      // The membership is decided once a month, by the run that first sees the
      // certification `certified`; a state that moved since the quote counts as
      // not certified, and the next run asks again.
      const decideMembership =
        certification.state === 'certified' &&
        seen.state === 'certified' &&
        !(await this.store.membershipDecided(certificationId, month, manager));

      const entries = await this.store.unbilledEntries(certificationId, monthStart, manager);
      const byCurrency = new Map<CurrencyCode, UnbilledEntry[]>();
      for (const entry of entries) {
        byCurrency.set(entry.currency, [...(byCurrency.get(entry.currency) ?? []), entry]);
      }
      const membershipCurrency = decideMembership && quote.amountMinor > 0 ? quote.currency : null;
      if (membershipCurrency !== null && !byCurrency.has(membershipCurrency)) {
        byCurrency.set(membershipCurrency, []);
      }

      const raised: StatementRow[] = [];
      let membershipStatementId: string | null = null;
      for (const [currency, lines] of byCurrency) {
        // oxlint-disable-next-line no-await-in-loop -- one currency at a time, in one transaction.
        if (await this.store.statementExists(certificationId, month, currency, manager)) {
          // This month's statement in this currency is already raised; these
          // entries wait for next month's.
          continue;
        }
        const withMembership = currency === membershipCurrency;
        const terms = partnerStatementTermsOf({
          membershipMinor: withMembership ? quote.amountMinor : 0,
          commissionMinor: commissionNetOf(lines),
          // oxlint-disable-next-line no-await-in-loop
          creditBroughtMinor: await this.store.creditCarriedInto(
            certificationId,
            month,
            currency,
            manager,
          ),
        });
        // oxlint-disable-next-line no-await-in-loop
        const statement = await this.store.insertStatement(manager, {
          certificationId,
          programId: certification.programId,
          businessId: certification.businessId,
          month,
          currency,
          membershipMinor: terms.membershipMinor,
          membershipFeeScheduleId: withMembership ? quote.feeScheduleId : null,
          commissionMinor: terms.commissionMinor,
          creditBroughtMinor: terms.creditBroughtMinor,
          amountMinor: terms.amountMinor,
          creditCarriedMinor: terms.creditCarriedMinor,
          billingUserId,
          status: terms.status,
        });
        // oxlint-disable-next-line no-await-in-loop
        await this.store.insertLines(
          manager,
          statement.id,
          lines.map((line) => line.id),
        );
        if (withMembership) membershipStatementId = statement.id;
        raised.push(statement);
      }

      if (decideMembership) {
        if (membershipCurrency !== null && membershipStatementId === null) {
          // A statement in the membership's currency was raised earlier this
          // month (the member was not `certified` then); the month's membership
          // is not added to it (ADR-163 §2).
          this.logger.warn(
            `certification ${certificationId}: ${month}'s statement in ${membershipCurrency} was already raised; no membership this month`,
          );
        }
        await this.store.recordMembership(manager, {
          certificationId,
          month,
          membershipMinor: membershipStatementId === null ? 0 : quote.amountMinor,
          statementId: membershipStatementId,
        });
      }
      return raised;
    });
  }

  /**
   * Charge one pending statement off-session. `null` when another run claimed
   * the attempt first. Never throws for a decline: a decline makes it `failed`.
   */
  async charge(statement: StatementRow): Promise<PartnerChargeOutcome | null> {
    const claimed = await this.store.claimAttempt(statement.id, statement.attempts);
    if (claimed === null) return null;

    // The payer was fixed when the statement was raised (ADR-119's rule); one chosen
    // since pays the next statement, or this one by hand.
    const payer = claimed.billingUserId;
    const outcome: PartnerChargeOutcome =
      payer === null
        ? { status: 'failed', transactionId: null, code: 'no_billing_member' }
        : await this.billing.chargeSaved({
            payerUserId: payer,
            businessId: claimed.businessId,
            amount: claimed.amountMinor,
            currency: claimed.currency,
            region: await this.countryOf(claimed.businessId),
            reference: claimed.id,
            feeScheduleId: claimed.membershipFeeScheduleId,
            idempotencyKey: `partner-statement:${claimed.id}:${String(claimed.attempts)}`,
            metadata: splitOf(claimed),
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
   * Pay a failed statement by hand, on-session — the way out of `past_due`. A
   * new attempt is a new intent and a new ledger row; the failed one stays as
   * evidence (the P77 rule). The caller holds `permission.billing.manage` at the
   * business (the route asks); they need not be the billing member.
   */
  async payByHand(
    businessId: string,
    statementId: string,
    payerUserId: string,
    paymentMethodId: string | undefined,
  ): Promise<PartnerCheckoutResult> {
    const statement = await this.store.statement(statementId);
    if (statement?.businessId !== businessId) {
      throw new PartnerRejectedError('not_found', 'There is no such statement.');
    }
    if (!partnerStatementPayable(statement.status)) {
      throw new PartnerRejectedError(
        'not_payable',
        `A statement that is ${statement.status} cannot be paid here.`,
      );
    }
    const claimed = await this.store.claimManualAttempt(statement.id, statement.attempts);
    if (claimed === null) {
      throw new PartnerRejectedError(
        'not_payable',
        'This statement changed while it was being paid. Reload it and try again.',
      );
    }
    let result: PartnerCheckoutResult;
    try {
      result = await this.billing.checkout({
        payerUserId,
        businessId,
        amount: claimed.amountMinor,
        currency: claimed.currency,
        region: await this.countryOf(businessId),
        reference: claimed.id,
        feeScheduleId: claimed.membershipFeeScheduleId,
        paymentMethodId,
        idempotencyKey: `partner-statement:${claimed.id}:${String(claimed.attempts)}`,
        metadata: splitOf(claimed),
      });
    } catch (error) {
      if (error instanceof PartnerBillingRejectedError) {
        throw new PartnerRejectedError(error.reason, error.message);
      }
      throw error;
    }
    await this.store.citeTransaction(claimed.id, result.transactionId);
    if (result.status === 'succeeded') {
      await this.settled(claimed.id, 'succeeded', result.transactionId);
    }
    return result;
  }

  /**
   * A payment for a statement settled (`partner.payment.updated`, the
   * reconciliation, or a synchronous answer). Idempotent:
   *
   * - **success** pays the statement whichever attempt it was — the intent named
   *   this statement and the money arrived — and money for a statement
   *   **already paid** is refunded, never kept (P77);
   * - **failure** of the attempt the statement cites fails it; a failure of a
   *   superseded attempt, or of a statement already failed or paid, changes nothing.
   */
  async settled(
    statementId: string,
    status: TransactionStatus,
    transactionId: string,
  ): Promise<void> {
    const found = await this.store.statement(statementId);
    if (found === null) {
      this.logger.warn(
        `a payment settled for partner statement ${statementId}, which does not exist`,
      );
      return;
    }
    if (status === 'succeeded') {
      const refund = await this.store.transaction(async (manager) => {
        await this.store.lockCertificationBilling(found.certificationId, manager);
        const statement = await this.store.statement(statementId, manager, true);
        if (statement === null) return false;
        if (statement.status === 'paid') return statement.transactionId !== transactionId;
        if (statement.status === 'nothing_due') return true;
        await this.store.markPaid(manager, statement.id, transactionId, new Date());
        if ((await this.store.countFailed(statement.certificationId, manager)) === 0) {
          await this.store.setBillingStatus(manager, statement.certificationId, 'current');
        }
        return false;
      });
      if (refund) {
        this.logger.warn(
          `partner statement ${statementId} was already paid; refunding the second payment ${transactionId}`,
        );
        await this.billing.refund(transactionId);
      }
      return;
    }
    if (status === 'failed' || status === 'cancelled') {
      if (found.transactionId !== null && found.transactionId !== transactionId) return;
      await this.fail(statementId, transactionId, status);
    }
  }

  /* ---------------------------------------------------------------- private */

  /**
   * This month's membership for a program in a country: the
   * `certified_membership` row in force at the month's start, program first
   * (`partner_id`), applied to a base of zero. Nothing while the program's flag
   * is off there, and nothing for no row.
   */
  private async membershipQuote(
    programId: string,
    country: string | null,
    monthStart: Date,
  ): Promise<MembershipQuote> {
    const on = await this.flags.isOn('certified_partners', { country: country ?? undefined });
    if (!on) return NO_MEMBERSHIP;
    const [row] = await this.fees.explain({
      stream: 'certified_membership',
      region: country ?? undefined,
      partnerId: programId,
      at: monthStart,
    });
    if (row === undefined) return NO_MEMBERSHIP;
    return {
      amountMinor: membershipFeeOf(row).feeAmount,
      currency: row.currency as CurrencyCode,
      feeScheduleId: row.id,
    };
  }

  /** Ask the ledger about a charge in flight. `true` when it had an outcome to apply. */
  private async reconcile(statement: StatementRow): Promise<boolean> {
    if (statement.transactionId === null) return false;
    const status = await this.billing.statusOf(statement.transactionId);
    if (status === 'succeeded' || status === 'failed' || status === 'cancelled') {
      await this.settled(statement.id, status, statement.transactionId);
      return true;
    }
    return false;
  }

  private stale(statement: StatementRow, now: Date): boolean {
    return (
      statement.attempts > 0 &&
      statement.transactionId === null &&
      now.getTime() - statement.updatedAt.getTime() >= STALE_ATTEMPT_MS
    );
  }

  /** Fail a pending statement and make its certification `past_due`, then tell the billing member. */
  private async fail(
    statementId: string,
    transactionId: string | null,
    reason: string,
  ): Promise<void> {
    const found = await this.store.statement(statementId);
    if (found === null) return;
    const failed = await this.store.transaction(async (manager) => {
      await this.store.lockCertificationBilling(found.certificationId, manager);
      const statement = await this.store.statement(statementId, manager, true);
      if (statement?.status !== 'pending') return null;
      if (
        transactionId !== null &&
        statement.transactionId !== null &&
        statement.transactionId !== transactionId
      ) {
        return null;
      }
      await this.store.markFailed(manager, statement.id, reason);
      await this.store.setBillingStatus(manager, statement.certificationId, 'past_due');
      return statement;
    });
    if (failed === null) return;
    await this.announcer.paymentFailed({ ...failed, status: 'failed', lastError: reason });
  }

  private async countryOf(businessId: string): Promise<string | null> {
    const facts = await this.providers.describe([businessId]).catch(() => undefined);
    return facts?.get(businessId)?.country ?? null;
  }
}

/** The split q759 puts in the ledger metadata: one row, its parts named. */
function splitOf(statement: StatementRow): Record<string, string> {
  return {
    month: statement.month,
    certification_id: statement.certificationId,
    program_id: statement.programId,
    membership_minor: String(statement.membershipMinor),
    commission_minor: String(statement.commissionMinor),
    credit_brought_minor: String(statement.creditBroughtMinor),
  };
}
