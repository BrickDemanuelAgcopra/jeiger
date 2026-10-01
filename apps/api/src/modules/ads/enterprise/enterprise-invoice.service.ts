/**
 * Invoicing an organization's contract (P101c · `ADS-3`; feature map §39
 * "invoicing terms"; ADR-143 §4).
 *
 * The daily `ads-billing` job runs this after P79's run. For each contract
 * that was ever accepted, under its lock:
 *
 * 1. **metered spend** — the `ad_daily_stats` spend of its campaigns on days
 *    before the first day that is not yet billable (`contractBillableBefore`:
 *    today for `daily` invoicing, the first of this month for `monthly`);
 * 2. **flat monthly fees** — every month of the term that ended before today
 *    and before the contract did (`completedContractMonths`), per flat line,
 *    once (`ad_contract_fees`' primary key);
 * 3. one invoice for both, **due** `netDays` after the period's last day in
 *    the contract's zone (`invoiceDueAt`), the rows it covers claimed in the
 *    same transaction so two runs cannot bill anything twice.
 *
 * Then every raised invoice whose due date has passed and that nobody has
 * charged is charged off-session to the billing member who accepted the
 * contract, through `AdInvoiceService` — the same `charge` and `settled` a
 * business's invoice takes, so a decline makes the contract `past_due` and
 * every one of its campaigns stops serving.
 *
 * A contract that ended still gets its last invoices: ending stops spending,
 * it never forgives what was spent.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  addDays,
  completedContractMonths,
  contractBillableBefore,
  contractToday,
  invoiceDueAt,
  millisToMinor,
} from '@jeiger/contracts';

import { AdInvoiceService } from '../billing/ad-invoice.service.js';
import type { AdContractLineRow, AdContractRow, AdInvoiceRow } from '../entities/ads.entities.js';
import { EnterpriseAdsStore, type RaisedContractInvoice } from './enterprise-ads.store.js';

export interface EnterpriseBillingRunResult {
  readonly contracts: number;
  readonly invoices: number;
  readonly charged: number;
  readonly failed: number;
}

@Injectable()
export class EnterpriseInvoiceService {
  private readonly logger = new Logger(EnterpriseInvoiceService.name);

  constructor(
    private readonly store: EnterpriseAdsStore,
    private readonly invoices: AdInvoiceService,
  ) {}

  async run(now: Date, limit = 500): Promise<EnterpriseBillingRunResult> {
    const contractIds = await this.store.billableContracts(limit);
    let raised = 0;
    for (const contractId of contractIds) {
      // oxlint-disable-next-line no-await-in-loop -- one contract at a time, each under its lock.
      if ((await this.raise(contractId, now)) !== null) raised += 1;
    }

    let charged = 0;
    let failed = 0;
    const due = await this.store.invoicesDue(now, limit);
    for (const invoice of due) {
      // oxlint-disable-next-line no-await-in-loop -- one charge at a time, the P79 run's posture.
      if (await this.invoices.chargeInvoice(invoice)) charged += 1;
      else failed += 1;
    }
    if (raised + due.length > 0) {
      this.logger.log(
        `enterprise ad billing: ${contractIds.length} contract(s), ${raised} invoice(s) raised, ` +
          `${charged} charged, ${failed} failed`,
      );
    }
    return { contracts: contractIds.length, invoices: raised, charged, failed };
  }

  /** Raise this contract's next invoice, if it owes anything yet. */
  async raise(contractId: string, now: Date): Promise<AdInvoiceRow | null> {
    return this.store.transaction(async (manager) => {
      const contract = await this.store.lockContract(manager, contractId);
      if (contract === null || contract.acceptedAt === null) return null;
      const today = contractToday(now, contract.timezone);
      const before = contractBillableBefore(contract.invoicePeriod, today);
      const lines = (await this.store.linesOf([contract.id], manager)).get(contract.id) ?? [];

      const spend = await this.store.unbilledSpend(manager, contract.id, before);
      const fees = await this.feesOwed(manager, contract, lines, today);
      const spendMinor = spend === null ? 0 : millisToMinor(spend.millis);
      // Less than a minor unit of spend and no fee: let it accumulate into a charge worth making.
      if (spendMinor === 0 && fees.length === 0) return null;

      const starts = [
        ...(spend === null || spendMinor === 0 ? [] : [spend.from]),
        ...fees.map((fee) => `${fee.month}-01`),
      ].toSorted();
      const ends = [
        ...(spend === null || spendMinor === 0 ? [] : [spend.to]),
        ...fees.map((fee) => lastDayOf(fee.month)),
      ].toSorted();
      const periodStart = starts[0] ?? today;
      const periodEnd = ends.at(-1) ?? today;
      const invoice: RaisedContractInvoice = {
        periodStart,
        periodEnd,
        spendMillis: spendMinor === 0 ? 0 : (spend?.millis ?? 0),
        fees,
        dueAt: invoiceDueAt(periodEnd, contract.netDays, contract.timezone),
      };
      return this.store.raiseInvoice(manager, contract, invoice, before);
    });
  }

  /** Every flat line's months that have ended — before today and before the contract did — not yet billed. */
  private async feesOwed(
    manager: Parameters<EnterpriseAdsStore['billedFees']>[0],
    contract: AdContractRow,
    lines: readonly AdContractLineRow[],
    today: string,
  ): Promise<RaisedContractInvoice['fees']> {
    const flat = lines.filter((line) => line.pricing === 'flat_monthly');
    if (flat.length === 0) return [];
    // A month is owed when it ended before the contract did: an end mid-month owes that month nothing.
    const until =
      contract.endedAt === null
        ? today
        : ([today, contractToday(contract.endedAt, contract.timezone)].toSorted()[0] ?? today);
    const months = completedContractMonths(contract.startsOn, contract.endsOn, until);
    const billed = await this.store.billedFees(
      manager,
      flat.map((line) => line.id),
    );
    return flat.flatMap((line) =>
      months
        .filter((month) => !billed.has(`${line.id}|${month}`))
        .map((month) => ({ lineId: line.id, month, amountMinor: Number(line.priceMinor) })),
    );
  }
}

/** `YYYY-MM` → its last day. */
function lastDayOf(month: string): string {
  const [year, value] = month.split('-').map(Number) as [number, number];
  const next =
    value === 12 ? `${year + 1}-01-01` : `${year}-${String(value + 1).padStart(2, '0')}-01`;
  return addDays(next, -1);
}
