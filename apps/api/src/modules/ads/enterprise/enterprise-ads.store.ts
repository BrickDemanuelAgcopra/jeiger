/**
 * The enterprise half of the ads module's tables (P101c · `ADS-3`; ADR-143):
 * `ad_contracts`, `ad_contract_lines`, `ad_contract_fees`, an organization's
 * campaigns and its invoices. Beside `AdsStore` rather than in it so the P79
 * store keeps reading one owner's rows; nothing outside `modules/ads` reads
 * either.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  millisToMinor,
  type AdContractBillingStatus,
  type AdContractLineWrite,
  type AdContractStatus,
  type AdInvoiceStatus,
} from '@jeiger/contracts';
import { In, type DataSource, type EntityManager } from 'typeorm';

import {
  AdCampaignRow,
  AdContractFeeRow,
  AdContractLineRow,
  AdContractRow,
  AdInvoiceRow,
} from '../entities/ads.entities.js';

export type NewContract = Pick<
  AdContractRow,
  | 'organizationId'
  | 'currency'
  | 'timezone'
  | 'invoicePeriod'
  | 'netDays'
  | 'startsOn'
  | 'endsOn'
  | 'note'
  | 'createdBy'
>;

export type ContractPatch = Partial<
  Pick<
    AdContractRow,
    | 'status'
    | 'billingStatus'
    | 'currency'
    | 'timezone'
    | 'invoicePeriod'
    | 'netDays'
    | 'startsOn'
    | 'endsOn'
    | 'note'
    | 'billingUserId'
    | 'acceptedBy'
    | 'acceptedAt'
    | 'endedBy'
    | 'endedAt'
    | 'endNote'
  >
>;

/** A contract with its lines. */
export interface ContractWithLines {
  readonly contract: AdContractRow;
  readonly lines: readonly AdContractLineRow[];
}

/** One raised contract invoice: what it covers and what it is owed for. */
export interface RaisedContractInvoice {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly spendMillis: number;
  readonly fees: readonly {
    readonly lineId: string;
    readonly month: string;
    readonly amountMinor: number;
  }[];
  readonly dueAt: Date;
}

@Injectable()
export class EnterpriseAdsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ------------------------------------------- location budgets (TASK-335) */

  /** campaign → (location → daily budget, minor units). Campaigns with none are absent. */
  async locationBudgetsOf(
    campaignIds: readonly string[],
  ): Promise<Map<string, Map<string, number>>> {
    const byCampaign = new Map<string, Map<string, number>>();
    if (campaignIds.length === 0) return byCampaign;
    const rows = await this.dataSource.query<
      { campaignId: string; businessId: string; dailyBudgetMinor: string }[]
    >(
      `SELECT campaign_id AS "campaignId", business_id AS "businessId",
              daily_budget_minor AS "dailyBudgetMinor"
         FROM ad_campaign_location_budgets
        WHERE campaign_id = ANY($1::uuid[])
        ORDER BY business_id`,
      [[...campaignIds]],
    );
    for (const row of rows) {
      const budgets = byCampaign.get(row.campaignId) ?? new Map<string, number>();
      budgets.set(row.businessId, Number(row.dailyBudgetMinor));
      byCampaign.set(row.campaignId, budgets);
    }
    return byCampaign;
  }

  /** Replace a campaign's whole list in one transaction: a location left out has no budget. */
  async replaceLocationBudgets(
    campaignId: string,
    budgets: readonly { readonly businessId: string; readonly dailyBudgetMinor: number }[],
    actorId: string,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(`DELETE FROM ad_campaign_location_budgets WHERE campaign_id = $1`, [
        campaignId,
      ]);
      if (budgets.length === 0) return;
      await manager.query(
        `INSERT INTO ad_campaign_location_budgets
           (campaign_id, business_id, daily_budget_minor, updated_by)
         SELECT $1, row.business_id, row.amount, $4
           FROM unnest($2::uuid[], $3::bigint[]) AS row(business_id, amount)`,
        [
          campaignId,
          budgets.map((row) => row.businessId),
          budgets.map((row) => row.dailyBudgetMinor),
          actorId,
        ],
      );
    });
  }

  /* -------------------------------------------------------------- contracts */

  async insertContract(
    manager: EntityManager,
    contract: NewContract,
    lines: readonly AdContractLineWrite[],
  ): Promise<AdContractRow> {
    const repository = manager.getRepository(AdContractRow);
    const inserted = await repository.insert({ ...contract, status: 'offered' });
    const id = (inserted.identifiers[0] as { id: string }).id;
    await this.insertLines(manager, id, lines);
    return repository.findOneByOrFail({ id });
  }

  /** Replace an offered contract's lines. Nothing references a line before acceptance. */
  async replaceLines(
    manager: EntityManager,
    contractId: string,
    lines: readonly AdContractLineWrite[],
  ): Promise<void> {
    await manager.getRepository(AdContractLineRow).delete({ contractId });
    await this.insertLines(manager, contractId, lines);
  }

  async findContract(id: string, manager?: EntityManager): Promise<AdContractRow | null> {
    return (manager ?? this.dataSource.manager).getRepository(AdContractRow).findOneBy({ id });
  }

  async lockContract(manager: EntityManager, id: string): Promise<AdContractRow | null> {
    return manager
      .getRepository(AdContractRow)
      .createQueryBuilder('contract')
      .setLock('pessimistic_write')
      .where('contract.id = :id', { id })
      .getOne();
  }

  async patchContract(manager: EntityManager, id: string, patch: ContractPatch): Promise<void> {
    await manager.getRepository(AdContractRow).update({ id }, { ...patch, updatedAt: new Date() });
  }

  async linesOf(
    contractIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, AdContractLineRow[]>> {
    const byContract = new Map<string, AdContractLineRow[]>(contractIds.map((id) => [id, []]));
    if (contractIds.length === 0) return byContract;
    const rows = await (manager ?? this.dataSource.manager)
      .getRepository(AdContractLineRow)
      .find({ where: { contractId: In([...contractIds]) }, order: { product: 'ASC' } });
    for (const row of rows) byContract.get(row.contractId)?.push(row);
    return byContract;
  }

  async findLine(id: string, manager?: EntityManager): Promise<AdContractLineRow | null> {
    return (manager ?? this.dataSource.manager).getRepository(AdContractLineRow).findOneBy({ id });
  }

  async contractsOf(organizationId: string, limit = 100): Promise<AdContractRow[]> {
    return this.dataSource
      .getRepository(AdContractRow)
      .find({ where: { organizationId }, order: { createdAt: 'DESC' }, take: limit });
  }

  /** The organization's one open contract (offered or active), if any (q976). */
  async openContractOf(
    organizationId: string,
    manager?: EntityManager,
  ): Promise<AdContractRow | null> {
    return (manager ?? this.dataSource.manager)
      .getRepository(AdContractRow)
      .findOneBy({ organizationId, status: In(['offered', 'active']) });
  }

  async listContracts(filter: {
    readonly status?: AdContractStatus | undefined;
    readonly organizationId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly rows: AdContractRow[]; readonly total: number }> {
    const where = {
      ...(filter.status === undefined ? {} : { status: filter.status }),
      ...(filter.organizationId === undefined ? {} : { organizationId: filter.organizationId }),
    };
    const [rows, total] = await this.dataSource.getRepository(AdContractRow).findAndCount({
      where,
      order: { createdAt: 'DESC' },
      take: filter.limit,
      skip: filter.offset,
    });
    return { rows, total };
  }

  /** Every active contract with its lines — the candidate cache's read. */
  async activeContracts(): Promise<ContractWithLines[]> {
    const contracts = await this.dataSource
      .getRepository(AdContractRow)
      .findBy({ status: 'active' });
    const lines = await this.linesOf(contracts.map((contract) => contract.id));
    return contracts.map((contract) => ({ contract, lines: lines.get(contract.id) ?? [] }));
  }

  /** Active contracts whose term ended before `today` in their zone. */
  async contractsPastTerm(now: Date, limit: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT id FROM ad_contracts
        WHERE status = 'active' AND ends_on IS NOT NULL
          AND ends_on < ($1::timestamptz AT TIME ZONE timezone)::date
        LIMIT $2`,
      [now, limit],
    )) as { id: string }[];
    return rows.map((row) => row.id);
  }

  async setBillingStatus(
    manager: EntityManager,
    contractId: string,
    status: AdContractBillingStatus,
  ): Promise<void> {
    await manager
      .getRepository(AdContractRow)
      .update({ id: contractId }, { billingStatus: status, updatedAt: new Date() });
  }

  /* -------------------------------------------------------------- campaigns */

  async campaignsOfOrganization(organizationId: string, limit = 200): Promise<AdCampaignRow[]> {
    return this.dataSource.getRepository(AdCampaignRow).find({
      where: { organizationId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /** The campaigns still able to run under a contract's lines — ended with it. */
  async runningCampaignsOfContract(
    manager: EntityManager,
    contractId: string,
  ): Promise<AdCampaignRow[]> {
    return manager
      .getRepository(AdCampaignRow)
      .createQueryBuilder('campaign')
      .setLock('pessimistic_write')
      .innerJoin(AdContractLineRow, 'line', 'line.id = campaign.contract_line_id')
      .where('line.contract_id = :contractId', { contractId })
      .andWhere(`campaign.status NOT IN ('completed', 'cancelled')`)
      .getMany();
  }

  /* --------------------------------------------------------------- invoices */

  /** Contracts that have ever been accepted — the invoice run's candidates. */
  async billableContracts(limit: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT id FROM ad_contracts WHERE accepted_at IS NOT NULL ORDER BY accepted_at LIMIT $1`,
      [limit],
    )) as { id: string }[];
    return rows.map((row) => row.id);
  }

  /**
   * The contract's metered spend not yet invoiced on days before `before` (a
   * local date in the contract's zone): the span it covers and the total.
   */
  async unbilledSpend(
    manager: EntityManager,
    contractId: string,
    before: string,
  ): Promise<{ readonly from: string; readonly to: string; readonly millis: number } | null> {
    const rows = (await manager.query(
      `SELECT min(s.day)::text AS from_day, max(s.day)::text AS to_day,
              coalesce(sum(s.spend_millis), 0)::text AS millis
         FROM ad_daily_stats s
         JOIN ad_campaigns c ON c.id = s.campaign_id
         JOIN ad_contract_lines l ON l.id = c.contract_line_id
        WHERE l.contract_id = $1 AND s.invoice_id IS NULL AND s.spend_millis > 0
          AND s.day < $2::date`,
      [contractId, before],
    )) as { from_day: string | null; to_day: string | null; millis: string }[];
    const row = rows[0];
    if (row?.from_day == null || row.to_day == null) return null;
    return { from: row.from_day, to: row.to_day, millis: Number(row.millis) };
  }

  /** Which of these `(line, month)` flat fees have already been invoiced. */
  async billedFees(manager: EntityManager, lineIds: readonly string[]): Promise<Set<string>> {
    if (lineIds.length === 0) return new Set();
    const rows = await manager
      .getRepository(AdContractFeeRow)
      .findBy({ contractLineId: In([...lineIds]) });
    return new Set(rows.map((row) => `${row.contractLineId}|${row.month}`));
  }

  /**
   * Raise one invoice for a contract, and claim what it covers — the spend
   * rows and the fee months — in the caller's transaction, under the
   * contract's lock, so two runs cannot invoice anything twice.
   */
  async raiseInvoice(
    manager: EntityManager,
    contract: AdContractRow,
    raised: RaisedContractInvoice,
    before: string,
  ): Promise<AdInvoiceRow> {
    const feesMinor = raised.fees.reduce((sum, fee) => sum + fee.amountMinor, 0);
    const amount = millisToMinor(raised.spendMillis) + feesMinor;
    const repository = manager.getRepository(AdInvoiceRow);
    const inserted = await repository.insert({
      businessId: null,
      organizationId: contract.organizationId,
      contractId: contract.id,
      billingUserId: contract.billingUserId,
      currency: contract.currency,
      periodStart: raised.periodStart,
      periodEnd: raised.periodEnd,
      amountMinor: String(amount),
      spendMillis: String(raised.spendMillis),
      feesMinor: String(feesMinor),
      dueAt: raised.dueAt,
      status: 'pending',
    });
    const id = (inserted.identifiers[0] as { id: string }).id;
    if (raised.spendMillis > 0) {
      await manager.query(
        `UPDATE ad_daily_stats s SET invoice_id = $1
           FROM ad_campaigns c, ad_contract_lines l
          WHERE c.id = s.campaign_id AND l.id = c.contract_line_id AND l.contract_id = $2
            AND s.invoice_id IS NULL AND s.spend_millis > 0 AND s.day < $3::date`,
        [id, contract.id, before],
      );
    }
    if (raised.fees.length > 0) {
      await manager.getRepository(AdContractFeeRow).insert(
        raised.fees.map((fee) => ({
          contractLineId: fee.lineId,
          month: fee.month,
          amountMinor: String(fee.amountMinor),
          invoiceId: id,
        })),
      );
    }
    return repository.findOneByOrFail({ id });
  }

  /** Raised organization invoices whose net terms have run out and that nobody has charged. */
  async invoicesDue(now: Date, limit: number): Promise<AdInvoiceRow[]> {
    return this.dataSource
      .getRepository(AdInvoiceRow)
      .createQueryBuilder('invoice')
      .where(`invoice.status = 'pending'`)
      .andWhere('invoice.transaction_id IS NULL')
      .andWhere('invoice.organization_id IS NOT NULL')
      .andWhere('invoice.due_at <= :now', { now })
      .orderBy('invoice.due_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  async invoicesOfOrganization(organizationId: string, limit = 100): Promise<AdInvoiceRow[]> {
    return this.dataSource
      .getRepository(AdInvoiceRow)
      .find({ where: { organizationId }, order: { createdAt: 'DESC' }, take: limit });
  }

  async countContractInvoices(
    manager: EntityManager,
    contractId: string,
    statuses: readonly AdInvoiceStatus[],
  ): Promise<number> {
    return manager.getRepository(AdInvoiceRow).countBy({ contractId, status: In([...statuses]) });
  }

  /* ------------------------------------------------------------ data rights */

  /** `AUTH-6`: the account's name leaves every contract; the contracts stay. */
  async forgetAccount(manager: EntityManager, userId: string): Promise<number> {
    const result = (await manager.query(
      `UPDATE ad_contracts SET
          billing_user_id = CASE WHEN billing_user_id = $1 THEN NULL ELSE billing_user_id END,
          accepted_by = CASE WHEN accepted_by = $1 THEN NULL ELSE accepted_by END,
          ended_by = CASE WHEN ended_by = $1 THEN NULL ELSE ended_by END,
          created_by = CASE WHEN created_by = $1 THEN NULL ELSE created_by END,
          updated_at = now()
        WHERE $1 IN (billing_user_id, accepted_by, ended_by, created_by)`,
      [userId],
    )) as [unknown, number];
    return result[1];
  }

  /** `AUTH-6`: the contracts this account accepted, for its export. */
  async contractsAcceptedBy(userId: string): Promise<AdContractRow[]> {
    return this.dataSource.getRepository(AdContractRow).find({
      where: { acceptedBy: userId },
      order: { createdAt: 'ASC' },
    });
  }

  /* ---------------------------------------------------------------- private */

  private async insertLines(
    manager: EntityManager,
    contractId: string,
    lines: readonly AdContractLineWrite[],
  ): Promise<void> {
    if (lines.length === 0) return;
    await manager.getRepository(AdContractLineRow).insert(
      lines.map((line) => ({
        contractId,
        product: line.product,
        pricing: line.pricing,
        priceMinor: String(line.priceMinor),
        dailyCapMinor: line.dailyCapMinor == null ? null : String(line.dailyCapMinor),
        locationIds: [...line.locationIds],
      })),
    );
  }
}
