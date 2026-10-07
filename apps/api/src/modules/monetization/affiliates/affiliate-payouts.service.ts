/* oxlint-disable no-await-in-loop -- a run decides and pays one partner at a
   time on purpose: each decision takes the partner's lock, and each payout
   calls Stripe; a parallel batch would hold every connection at once. */
/**
 * Paying affiliates — TASK-106i (`MON-4`; feature map §39 "payouts"; ADR-167).
 *
 * ## Two steps, each idempotent
 *
 * 1. **Decide** (`make`): under the partner's advisory lock, read the entries
 *    no payout has claimed, ask `affiliatePayoutOf` (hold, minimum, reversals
 *    carried at once), and write the payout with **one line per entry**
 *    (`UNIQUE (entry_id)`) in the same transaction. An entry is therefore on
 *    one payout or none, whatever runs race.
 * 2. **Pay** (`execute`): the ledger row before the provider (`payout`, keyed
 *    `affiliate-payout:<id>` so a retry finds it), then a Connect transfer with
 *    the same key as its Stripe idempotency key — so a retry, a second run or
 *    a console press can never send the money twice — then `paid`.
 *
 * ## What stops a payout
 *
 * Nothing is decided while `affiliates.payout_hold_days` is unset or a
 * currency has no minimum (PRD §12 q1155). A payout is made and paid only for
 * an `active` partner — a suspended one's money waits, claimed, until it is
 * reinstated (q1156). No payable Connect account is `no_payout_account`,
 * retried every run. The `affiliates` flag is **not** asked: it stops new
 * clicks and attributions; switching it off must not strand money already
 * earned.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  affiliateBalanceOf,
  affiliatePayoutOf,
  affiliatePayoutRetryable,
  type AffiliatePayout,
  type AffiliatePayoutList,
  type AffiliatePayoutStatus,
  type BusinessAffiliatePayouts,
  type PayoutAccountOwner,
} from '@jeiger/contracts';

import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../../commerce/connect/payout-accounts.port.js';
import { LEDGER, type LedgerPort } from '../../commerce/ledger/ledger.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../../commerce/stripe/stripe.gateway.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import {
  AFFILIATE_AUDIT_ACTIONS,
  AFFILIATE_AUDIT_ENTITY_TYPES,
  AFFILIATE_PAYOUT_BATCH,
} from './affiliates.constants.js';
import {
  AffiliatePayoutsStore,
  type PayoutLineRow,
  type PayoutRow,
} from './affiliate-payouts.store.js';
import { AffiliatesStore, type PartnerRow } from './affiliates.store.js';
import { AffiliateRejectedError } from './affiliates.types.js';

const DAY_MS = 86_400_000;

/** What one run did; the next run takes the rest. */
export interface AffiliatePayoutRunResult {
  readonly made: number;
  readonly paid: number;
}

@Injectable()
export class AffiliatePayoutsService {
  private readonly logger = new Logger(AffiliatePayoutsService.name);

  constructor(
    private readonly store: AffiliatePayoutsStore,
    private readonly partners: AffiliatesStore,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    @Inject(PAYOUT_ACCOUNTS) private readonly accounts: PayoutAccountsPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  /* -------------------------------------------------------------------- run */

  /** The hourly job: decide what is owed, then pay everything not yet paid. */
  async run(now = new Date(), limit = AFFILIATE_PAYOUT_BATCH): Promise<AffiliatePayoutRunResult> {
    let made = 0;
    const holdDays = await this.holdDays();
    if (holdDays !== null) {
      const minimums = await this.config.get('affiliates.payout_minimums');
      const maturedBy = new Date(now.getTime() - holdDays * DAY_MS);
      for (const candidate of await this.store.candidates(minimums, maturedBy, limit)) {
        const minimumMinor = minimums[candidate.currency];
        if (minimumMinor === undefined) continue;
        const payout = await this.make(candidate.partnerId, candidate.currency, {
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
    return { made, paid };
  }

  /**
   * Decide one partner's payout in one currency, and claim its entries. `null`
   * when nothing is owed now (or the partner is not active).
   */
  async make(
    partnerId: string,
    currency: string,
    rules: { readonly holdDays: number; readonly minimumMinor: number; readonly now: Date },
  ): Promise<PayoutRow | null> {
    return this.store.transaction(async (manager) => {
      await this.store.lockPartner(manager, partnerId);
      const partner = await this.partners.partner(partnerId, manager);
      if (partner?.state !== 'active') return null;
      const entries = await this.store.unclaimed(partnerId, currency, manager);
      const decision = affiliatePayoutOf(entries, rules, rules.now);
      if (decision === null) return null;
      const claimed = new Set(decision.entryIds);
      const payout = await this.store.insertPayout(manager, {
        partnerId,
        currency,
        amountMinor: decision.amountMinor,
      });
      await this.store.insertLines(
        manager,
        payout,
        entries.filter((entry) => claimed.has(entry.id)),
      );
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
    const partner = await this.partners.partner(payout.partnerId);
    if (partner?.state !== 'active') {
      await this.store.markFailed(payoutId, 'partner_not_active');
      return false;
    }
    const owner = payeeOf(partner);
    const account =
      owner === null ? null : await this.accounts.payableAccount(owner.type, owner.id);
    if (owner === null || account === null) {
      await this.store.markFailed(payoutId, 'no_payout_account');
      return false;
    }

    const key = `affiliate-payout:${payoutId}`;
    let transactionId = payout.transactionId;
    if (transactionId === null) {
      try {
        // Idempotent on the key, so two runs racing here share one row.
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
          partnerId: partner.id,
          metadata: { kind: 'affiliate_payout', affiliate_payout_id: payoutId },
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
        transferGroup: `affiliate-partner:${partner.id}`,
        idempotencyKey: key,
        metadata: { jeiger_affiliate_payout_id: payoutId, jeiger_transaction_id: transactionId },
      });
      transferId = transfer.id;
    } catch (error) {
      this.logger.error(`affiliate payout ${payoutId} failed: ${messageOf(error)}`);
      await this.store.markFailed(payoutId, messageOf(error));
      return false;
    }
    await this.ledger.advance(transactionId, 'succeeded');
    return this.store.markPaid(payoutId, transferId, now);
  }

  /* ------------------------------------------------------------------- admin */

  async list(filter: {
    readonly partnerId: string | null;
    readonly status: AffiliatePayoutStatus | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<AffiliatePayoutList> {
    const rows = await this.store.payouts({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    return {
      items: await this.present(page),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(payoutId: string): Promise<AffiliatePayout> {
    const row = await this.store.payout(payoutId);
    if (row === null) throw notFound();
    const [view] = await this.present([row]);
    return view as AffiliatePayout;
  }

  /** Try a failed payout again now — the same ledger row and the same transfer key. */
  async retry(payoutId: string, actorId: string, now = new Date()): Promise<AffiliatePayout> {
    const before = await this.store.payout(payoutId);
    if (before === null) throw notFound();
    if (!affiliatePayoutRetryable(before.status)) {
      throw new AffiliateRejectedError('not_retryable', 'Only a failed payout is tried again.');
    }
    await this.execute(payoutId, now);
    const after = await this.get(payoutId);
    await this.store.transaction((manager) =>
      this.audit.record(
        {
          actorId,
          action: AFFILIATE_AUDIT_ACTIONS.payoutRetry,
          entityType: AFFILIATE_AUDIT_ENTITY_TYPES.payout,
          entityId: payoutId,
          before: { status: before.status, attempts: before.attempts },
          after: { status: after.status, attempts: after.attempts, lastError: after.lastError },
        },
        manager,
      ),
    );
    return after;
  }

  /* ---------------------------------------------------------------- business */

  /** A partner's balance per currency and its payouts, newest first. */
  async ofPartner(
    partnerId: string,
    page: { readonly after: string | null; readonly limit: number },
    now = new Date(),
  ): Promise<BusinessAffiliatePayouts> {
    const [holdDays, minimums, unclaimed, list] = await Promise.all([
      this.holdDays(),
      this.config.get('affiliates.payout_minimums'),
      this.store.unclaimed(partnerId, null),
      this.list({ partnerId, status: null, ...page }),
    ]);
    const currencies = [...new Set(unclaimed.map((entry) => entry.currency))].toSorted();
    return {
      holdDays,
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

  /* ----------------------------------------------------------------- helpers */

  private async holdDays(): Promise<number | null> {
    try {
      return await this.config.get('affiliates.payout_hold_days');
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }

  private async present(rows: readonly PayoutRow[]): Promise<AffiliatePayout[]> {
    const lines = await this.store.linesOf(rows.map((row) => row.id));
    return rows.map((row) =>
      payoutView(
        row,
        lines.filter((line) => line.payoutId === row.id),
      ),
    );
  }
}

/** Who a partner's money goes to: the business it is, else the account it is. */
function payeeOf(partner: PartnerRow): { type: PayoutAccountOwner; id: string } | null {
  if (partner.businessId !== null) return { type: 'business', id: partner.businessId };
  if (partner.userId !== null) return { type: 'user', id: partner.userId };
  return null;
}

function payoutView(row: PayoutRow, lines: readonly PayoutLineRow[]): AffiliatePayout {
  return {
    id: row.id,
    partnerId: row.partnerId,
    currency: row.currency,
    amountMinor: row.amountMinor,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    lines: lines.map((line) => ({
      conversionId: line.conversionId,
      kind: line.kind,
      amountMinor: line.amountMinor,
      createdAt: line.createdAt.toISOString(),
    })),
  };
}

function notFound(): AffiliateRejectedError {
  return new AffiliateRejectedError('not_found', 'No such payout.');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
