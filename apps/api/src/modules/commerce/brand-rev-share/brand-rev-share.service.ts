/* oxlint-disable no-await-in-loop -- a run decides one movement, one brand and
   one payout at a time on purpose: each reversal takes its charge's lock, each
   decision its brand's, and each payout calls Stripe; a parallel batch would
   hold every connection at once. */
/**
 * A white-label brand operator's share of JEIGER's fee, and its payouts —
 * TASK-107i (`MON-4`; feature map §39 "Brand/tenant manager (… payment
 * accounts)"; ADR-171).
 *
 * ## One hourly run, four idempotent steps
 *
 * 1. **Accrue** — every brand charge whose money arrived and that no entry has
 *    decided: the `brand_rev_share` row resolved **by the brand** (its operator
 *    is the partner, ADR-170 §3) at the charge's own instant and region,
 *    applied to JEIGER's fee and capped at it (`brandRevShareAccrualOf`).
 *    Decided once, `UNIQUE (transaction_id)`, unpriced included — a zero entry,
 *    so the next run never asks again.
 * 2. **Reverse** — every settled refund or lost chargeback of an accrued
 *    charge, under the charge's lock: the share of what it returned,
 *    cumulatively rounded down (`brandRevShareReversalOf`).
 * 3. **Decide** — ADR-167's `affiliatePayoutOf` per brand and currency under
 *    the brand's lock, for an operator partner that is `active`; the payout
 *    and one line per entry it claims in one transaction.
 * 4. **Pay** — the ledger `payout` row before the provider, then a Connect
 *    transfer to the operator's business (else account), both keyed
 *    `brand-payout:<id>`, then `paid`.
 *
 * Nothing is decided while `brand.rev_share_hold_days` is unset or a currency
 * has no minimum (q1182). The `white_label` flag is not asked: switching it off
 * stops new storefront traffic, not money already earned.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  affiliateBalanceOf,
  affiliatePayoutOf,
  brandPayoutRetryable,
  brandRevShareAccrualOf,
  brandRevShareReversalOf,
  type BrandPayout,
  type BrandPayoutList,
  type BrandPayoutStatus,
  type BrandRevShare,
  type PayoutAccountOwner,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import {
  BRAND_OPERATORS,
  type BrandOperator,
  type BrandOperatorsPort,
} from '../../monetization/brands/brand-operators.port.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
  type ResolvedFee,
} from '../../monetization/fees/fee.port.js';
import { PAYOUT_ACCOUNTS, type PayoutAccountsPort } from '../connect/payout-accounts.port.js';
import { LEDGER, type LedgerPort } from '../ledger/ledger.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import {
  BrandPayoutNotFoundError,
  BrandPayoutNotRetryableError,
  type BrandRevSharePort,
} from './brand-rev-share.port.js';
import {
  BrandRevShareStore,
  type PayoutLineRow,
  type PayoutRow,
  type UnaccruedChargeRow,
  type UnreversedReturnRow,
} from './brand-rev-share.store.js';

const DAY_MS = 86_400_000;

/** How many movements, brands or payouts one page of a run takes. */
export const BRAND_REV_SHARE_BATCH = 200;
/** How many pages of accruals one run takes before leaving the rest to the next. */
const ACCRUAL_PAGES = 20;

/** What one run did; the next run takes the rest. */
export interface BrandRevShareRunResult {
  readonly accrued: number;
  readonly reversed: number;
  readonly made: number;
  readonly paid: number;
}

@Injectable()
export class BrandRevShareService implements BrandRevSharePort {
  private readonly logger = new Logger(BrandRevShareService.name);

  constructor(
    private readonly store: BrandRevShareStore,
    private readonly config: ConfigStore,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(PAYOUT_ACCOUNTS) private readonly accounts: PayoutAccountsPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    // `@Global()` from `monetization/brands`; absent, the run accrues and pays nobody.
    @Optional() @Inject(BRAND_OPERATORS) private readonly operators?: BrandOperatorsPort,
  ) {}

  /* -------------------------------------------------------------------- run */

  /** The hourly job: accrue, reverse, decide what is owed, pay everything not yet paid. */
  async run(now = new Date(), limit = BRAND_REV_SHARE_BATCH): Promise<BrandRevShareRunResult> {
    const { accrued, reversed } = await this.accrue(limit);

    let made = 0;
    const holdDays = await this.holdDays();
    if (holdDays !== null) {
      const minimums = await this.config.get('brand.rev_share_minimums');
      const maturedBy = new Date(now.getTime() - holdDays * DAY_MS);
      for (const candidate of await this.store.candidates(minimums, maturedBy, limit)) {
        const minimumMinor = minimums[candidate.currency];
        if (minimumMinor === undefined) continue;
        const payout = await this.make(candidate.brandId, candidate.currency, {
          holdDays,
          minimumMinor,
          now,
        });
        if (payout !== null) made += 1;
      }
    }

    let paid = 0;
    for (const payout of await this.store.unpaid(limit)) {
      if (await this.execute(payout.id, now)) paid += 1;
    }
    return { accrued, reversed, made, paid };
  }

  /** Steps 1 and 2: decide every brand movement not yet decided, a page at a time. */
  async accrue(
    limit = BRAND_REV_SHARE_BATCH,
  ): Promise<{ readonly accrued: number; readonly reversed: number }> {
    let accrued = 0;
    for (let page = 0; page < ACCRUAL_PAGES; page += 1) {
      const charges = await this.store.unaccruedCharges(limit);
      for (const charge of charges) if (await this.accrueCharge(charge)) accrued += 1;
      if (charges.length < limit) break;
    }
    let reversed = 0;
    for (let page = 0; page < ACCRUAL_PAGES; page += 1) {
      const returns = await this.store.unreversedReturns(limit);
      for (const row of returns) if (await this.reverseReturn(row)) reversed += 1;
      if (returns.length < limit) break;
    }
    return { accrued, reversed };
  }

  /**
   * The operator's share of one charge, priced as of the charge. A row in
   * another currency than the charge prices nothing (ADR-164's rule): the
   * charge is decided unpriced for good.
   */
  private async accrueCharge(charge: UnaccruedChargeRow): Promise<boolean> {
    let resolved: ResolvedFee | null = null;
    try {
      resolved = await this.fees.resolveFee(
        {
          stream: 'brand_rev_share',
          brandId: charge.brandId,
          ...(charge.region === null ? {} : { region: charge.region }),
          at: charge.createdAt,
        },
        charge.feeMinor,
        charge.currency,
      );
    } catch (error) {
      if (!(error instanceof FeeCurrencyMismatchError)) throw error;
      this.logger.warn(
        `a brand_rev_share row prices in ${error.rowCurrency}, a brand charge in ${error.chargeCurrency}; ` +
          'its share is decided unpriced',
      );
    }
    const row = resolved?.row ?? null;
    return this.store.insertEntry({
      brandId: charge.brandId,
      kind: 'accrual',
      transactionId: charge.id,
      chargeId: charge.id,
      basisMinor: charge.feeMinor,
      amountMinor: brandRevShareAccrualOf(
        charge.feeMinor,
        row === null ? null : (resolved?.feeAmount ?? 0),
      ),
      currency: charge.currency,
      feeScheduleId: row?.id ?? null,
      partnerId: row?.partnerId ?? null,
    });
  }

  /** The share one return of a charge reverses, decided under the charge's lock. */
  private async reverseReturn(row: UnreversedReturnRow): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      await this.store.lockCharge(manager, row.chargeId);
      const share = await this.store.chargeShare(manager, row.chargeId);
      if (share === null) return false;
      return this.store.insertEntry(
        {
          brandId: row.brandId,
          kind: 'reversal',
          transactionId: row.id,
          chargeId: row.chargeId,
          basisMinor: row.amountMinor,
          amountMinor: brandRevShareReversalOf({
            accrualMinor: share.accrualMinor,
            chargeMinor: share.chargeMinor,
            returnedMinor: share.returnedMinor + row.amountMinor,
            reversedMinor: share.reversedMinor,
          }),
          currency: row.currency,
          feeScheduleId: null,
          partnerId: null,
        },
        manager,
      );
    });
  }

  /**
   * Decide one brand's payout in one currency, and claim its entries. `null`
   * when nothing is owed now, or its operator is not an active partner.
   */
  async make(
    brandId: string,
    currency: string,
    rules: { readonly holdDays: number; readonly minimumMinor: number; readonly now: Date },
  ): Promise<PayoutRow | null> {
    const operator = await this.operatorOf(brandId);
    if (operator?.partnerState !== 'active') return null;
    return this.store.transaction(async (manager) => {
      await this.store.lockBrand(manager, brandId);
      const entries = await this.store.unclaimed(brandId, currency, manager);
      const decision = affiliatePayoutOf(entries, rules, rules.now);
      if (decision === null) return null;
      const payout = await this.store.insertPayout(manager, {
        brandId,
        partnerId: operator.partnerId,
        currency,
        amountMinor: decision.amountMinor,
      });
      await this.store.insertLines(manager, payout, decision.entryIds);
      return payout;
    });
  }

  /**
   * Pay one payout. Never throws; the outcome is the row. `true` only for the
   * call that marked it paid.
   */
  async execute(payoutId: string, now = new Date()): Promise<boolean> {
    const payout = await this.store.payout(payoutId);
    if (payout === null || payout.status === 'paid') return false;
    const operator = await this.operatorOf(payout.brandId);
    if (operator?.partnerState !== 'active') {
      await this.store.markFailed(payoutId, 'operator_not_active');
      return false;
    }
    const owner = payeeOf(operator);
    const account =
      owner === null ? null : await this.accounts.payableAccount(owner.type, owner.id);
    if (owner === null || account === null) {
      await this.store.markFailed(payoutId, 'no_payout_account');
      return false;
    }

    const key = `brand-payout:${payoutId}`;
    let transactionId = payout.transactionId;
    if (transactionId === null) {
      try {
        // Idempotent on the key, so two runs racing here share one row. The
        // core's row, not the brand's: it is JEIGER's money leaving, and the
        // operator's own revenue read must not count its payouts as sales.
        const transaction = await this.ledger.record({
          type: 'payout',
          payerId: null,
          payeeId: owner.id,
          amount: payout.amountMinor,
          feeAmount: 0,
          taxAmount: 0,
          currency: payout.currency,
          surface: 'system',
          provider: 'stripe',
          providerRef: key,
          status: 'pending',
          partnerId: operator.partnerId,
          brandId: null,
          metadata: { kind: 'brand_payout', brand_payout_id: payoutId, brand_id: payout.brandId },
        });
        transactionId = transaction.id;
        await this.store.attachTransaction(payoutId, transactionId);
      } catch (error) {
        await this.store.markFailed(payoutId, messageOf(error));
        return false;
      }
    }

    let transferId: string;
    try {
      const transfer = await this.stripe.createTransfer({
        destination: account.stripeAccountId,
        amount: payout.amountMinor,
        currency: payout.currency,
        transferGroup: `brand:${payout.brandId}`,
        idempotencyKey: key,
        metadata: { jeiger_brand_payout_id: payoutId, jeiger_transaction_id: transactionId },
      });
      transferId = transfer.id;
    } catch (error) {
      this.logger.error(`brand payout ${payoutId} failed: ${messageOf(error)}`);
      await this.store.markFailed(payoutId, messageOf(error));
      return false;
    }
    await this.ledger.advance(transactionId, 'succeeded');
    return this.store.markPaid(payoutId, transferId, now);
  }

  /* ------------------------------------------------------------------ reads */

  async ofBrand(
    brandId: string,
    page: { readonly after: string | null; readonly limit: number },
    now = new Date(),
  ): Promise<BrandRevShare> {
    const [holdDays, minimums, unclaimed, list, operator] = await Promise.all([
      this.holdDays(),
      this.config.get('brand.rev_share_minimums'),
      this.store.unclaimed(brandId, null),
      this.list({ brandId, status: null, ...page }),
      this.operatorOf(brandId),
    ]);
    const owner = operator === null ? null : payeeOf(operator);
    const account =
      owner === null ? null : await this.accounts.payableAccount(owner.type, owner.id);
    const currencies = [...new Set(unclaimed.map((entry) => entry.currency))].toSorted();
    return {
      brandId,
      holdDays,
      payoutAccountReady: account !== null,
      balances: currencies.map((currency) => {
        const { payableMinor, holdingMinor } = affiliateBalanceOf(
          unclaimed.filter((entry) => entry.currency === currency),
          holdDays,
          now,
        );
        return { currency, payableMinor, holdingMinor, minimumMinor: minimums[currency] ?? null };
      }),
      ...list,
    };
  }

  async list(filter: {
    readonly brandId: string | null;
    readonly status: BrandPayoutStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<BrandPayoutList> {
    const rows = await this.store.payouts({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    return {
      items: await this.present(page),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(payoutId: string): Promise<BrandPayout> {
    const row = await this.store.payout(payoutId);
    if (row === null) throw new BrandPayoutNotFoundError(payoutId);
    const [view] = await this.present([row]);
    return view as BrandPayout;
  }

  async retry(
    payoutId: string,
  ): Promise<{ readonly before: BrandPayout; readonly after: BrandPayout }> {
    const before = await this.get(payoutId);
    if (!brandPayoutRetryable(before.status)) throw new BrandPayoutNotRetryableError(payoutId);
    await this.execute(payoutId);
    return { before, after: await this.get(payoutId) };
  }

  /* ---------------------------------------------------------------- helpers */

  private async operatorOf(brandId: string): Promise<BrandOperator | null> {
    return (await this.operators?.operatorOf(brandId)) ?? null;
  }

  private async holdDays(): Promise<number | null> {
    try {
      return await this.config.get('brand.rev_share_hold_days');
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }

  private async present(rows: readonly PayoutRow[]): Promise<BrandPayout[]> {
    const lines = await this.store.linesOf(rows.map((row) => row.id));
    return rows.map((row) =>
      payoutView(
        row,
        lines.filter((line) => line.payoutId === row.id),
      ),
    );
  }
}

/** Who an operator's money goes to: the business it is, else the account it is. */
function payeeOf(operator: BrandOperator): { type: PayoutAccountOwner; id: string } | null {
  if (operator.businessId !== null) return { type: 'business', id: operator.businessId };
  if (operator.userId !== null) return { type: 'user', id: operator.userId };
  return null;
}

function payoutView(row: PayoutRow, lines: readonly PayoutLineRow[]): BrandPayout {
  return {
    id: row.id,
    brandId: row.brandId,
    partnerId: row.partnerId,
    currency: row.currency,
    amountMinor: row.amountMinor,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    lines: lines.map((line) => ({
      transactionId: line.transactionId,
      kind: line.kind,
      basisMinor: line.basisMinor,
      amountMinor: line.amountMinor,
      createdAt: line.createdAt.toISOString(),
    })),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
