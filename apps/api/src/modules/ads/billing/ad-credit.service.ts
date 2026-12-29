/**
 * Ad credits (TASK-318 · `ADS-4`, PRD §12 q1515; PDD §8.17).
 *
 * Advertising given back, never cash. The ledger (`ad_credits`) is
 * append-only: an administrator **grants** a credit with a reason, the daily
 * invoice run **applies** what the balance holds to the auction part of the
 * next invoice (`AdsStore.invoiceUnbilled`, `applyAdCredit`), and a grant made
 * in error is **voided** for whatever of it is still unspent.
 *
 * Every balance is read under the advertiser's credit lock, which the invoice
 * run takes too: a void and a run, or two voids, cannot both take the same
 * money. A grant and a void are audited in the transaction that writes them.
 */

import { Injectable } from '@nestjs/common';
import {
  AdCreditGrantSchema,
  adCreditVoidable,
  type AdCreditEntry,
  type AdCreditGrant,
  type AdCredits,
} from '@jeiger/contracts';

import type { EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore, type AdCreditEntryRow } from '../ads.store.js';

/** How many entries a read answers; the balance is over all of them. */
const ENTRIES_SHOWN = 200;

export function toCreditEntry(row: AdCreditEntryRow): AdCreditEntry {
  return {
    id: row.id,
    kind: row.kind,
    amountMinor: Number(row.amountMinor),
    currency: row.currency.trim() as AdCreditEntry['currency'],
    source: row.source,
    reason: row.reason,
    invoiceId: row.invoiceId,
    grantId: row.grantId,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

@Injectable()
export class AdCreditService {
  constructor(
    private readonly store: AdsStore,
    private readonly audit: AuditService,
  ) {}

  /** What an advertiser holds, per currency, and the entries behind it. */
  async view(businessId: string): Promise<AdCredits> {
    const [balances, entries] = await Promise.all([
      this.store.creditBalances(businessId),
      this.store.listCredits(businessId, ENTRIES_SHOWN),
    ]);
    return {
      balances: balances.map((balance) => ({
        currency: balance.currency.trim() as AdCreditEntry['currency'],
        balanceMinor: balance.balanceMinor,
      })),
      entries: entries.map(toCreditEntry),
    };
  }

  /** Give an advertiser a credit. `actorId` is `null` for one the platform grants itself. */
  async grant(
    businessId: string,
    grant: AdCreditGrant,
    actorId: string | null,
  ): Promise<AdCreditEntry> {
    const row = await this.store.transaction((manager) =>
      this.grantWithin(manager, businessId, grant, actorId),
    );
    return toCreditEntry(row);
  }

  /**
   * TASK-323 · `AD_LEAD_CREDITS`: the campaign a sponsored lead was charged to,
   * for the services module, which may not read it.
   */
  async campaignOf(
    campaignId: string,
  ): Promise<{ readonly businessId: string; readonly currency: string } | null> {
    const campaign = await this.store.findCampaign(campaignId);
    if (campaign === null || campaign.businessId === null) return null;
    return { businessId: campaign.businessId, currency: campaign.currency.trim() };
  }

  /** TASK-323 · `AD_LEAD_CREDITS.grant`: a lead credit, written with the caller's transaction. */
  async grantForLead(
    input: {
      readonly businessId: string;
      readonly currency: string;
      readonly amountMinor: number;
      readonly reason: string;
      readonly actorId: string;
    },
    manager: EntityManager,
  ): Promise<{ readonly creditId: string }> {
    const grant = AdCreditGrantSchema.parse({
      amountMinor: input.amountMinor,
      currency: input.currency,
      source: 'lead',
      reason: input.reason,
    });
    const row = await this.grantWithin(manager, input.businessId, grant, input.actorId);
    return { creditId: row.id };
  }

  /** One grant and its audit row, inside a transaction somebody else may own. */
  private async grantWithin(
    manager: EntityManager,
    businessId: string,
    grant: AdCreditGrant,
    actorId: string | null,
  ): Promise<AdCreditEntryRow> {
    await this.store.lockCredits(manager, businessId);
    const written = await this.store.insertCreditGrant(manager, {
      businessId,
      currency: grant.currency,
      amountMinor: grant.amountMinor,
      source: grant.source,
      reason: grant.reason,
    });
    await this.audit.record(
      {
        actorId,
        action: 'ads.credit.grant',
        entityType: 'ad_credit',
        entityId: written.id,
        before: null,
        after: {
          businessId,
          amountMinor: grant.amountMinor,
          currency: grant.currency,
          source: grant.source,
          reason: grant.reason,
        },
      },
      manager,
    );
    return written;
  }

  /**
   * Take back what is left of a grant. What invoices already spent of it stays
   * spent — they are raised — so the void is for the smaller of the grant and
   * the balance, and a grant with nothing left is refused.
   *
   * @throws AdsRejectedError `not_found`, or `invalid_transition` with the rule that refused it
   */
  async void(creditId: string, reason: string, actorId: string): Promise<AdCreditEntry> {
    const row = await this.store.transaction(async (manager) => {
      const named = await this.store.findCredit(manager, creditId);
      if (named === null) throw new AdsRejectedError('not_found', 'There is no such credit.');
      await this.store.lockCredits(manager, named.businessId);
      // Read again under the lock: another void, or an invoice run, may have moved it.
      const [voided, balance] = await Promise.all([
        this.store.creditIsVoided(manager, named.id),
        this.store.creditBalance(manager, named.businessId, named.currency),
      ]);
      const verdict = adCreditVoidable(
        { kind: named.kind, amountMinor: Number(named.amountMinor) },
        voided,
        balance,
      );
      if ('refusal' in verdict) {
        throw new AdsRejectedError('invalid_transition', 'This credit cannot be voided.', {
          refusal: verdict.refusal,
        });
      }
      const written = await this.store.insertCreditVoid(manager, {
        businessId: named.businessId,
        currency: named.currency,
        amountMinor: verdict.amountMinor,
        grantId: named.id,
        reason,
      });
      await this.audit.record(
        {
          actorId,
          action: 'ads.credit.void',
          entityType: 'ad_credit',
          entityId: named.id,
          before: { amountMinor: Number(named.amountMinor), balanceMinor: balance },
          after: { voidedMinor: verdict.amountMinor, reason },
        },
        manager,
      );
      return written;
    });
    return toCreditEntry(row);
  }
}
