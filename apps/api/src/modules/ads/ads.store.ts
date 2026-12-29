/**
 * Every read and write of the ads tables (P79). Nothing outside this module
 * touches them; every other module's facts arrive through a port.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import type {
  AdActor,
  AdAdvertiserStatus,
  AdCampaignKind,
  AdCampaignStatus,
  AdInvoiceStatus,
  AdCreditKind,
  AdCreditSource,
  AdPackageWrite,
  AdPlacement,
  AdRevenueLine,
  AdSubjectType,
} from '@jeiger/contracts';
import {
  adChannelInvoiceSplit,
  adInvoiceTotalOf,
  applyAdCredit,
  emailSendMillisOf,
  syndicatedToInvoice,
} from '@jeiger/contracts';

import {
  AdCampaignRow,
  AdCampaignTransitionRow,
  AdDailyStatRow,
  AdInvoiceRow,
  AdPackagePriceRow,
  AdPackageRow,
  AdvertiserRow,
} from './entities/ads.entities.js';

/** One `ad_credits` entry as the store reads it (TASK-318). Amounts arrive as text. */
export interface AdCreditEntryRow {
  readonly id: string;
  readonly businessId: string;
  readonly currency: string;
  readonly kind: AdCreditKind;
  readonly amountMinor: string;
  readonly source: AdCreditSource | null;
  readonly reason: string | null;
  readonly invoiceId: string | null;
  readonly grantId: string | null;
  readonly createdAt: Date;
}

const CREDIT_COLUMNS = `id, business_id AS "businessId", currency, kind,
  amount_minor::text AS "amountMinor", source, reason, invoice_id AS "invoiceId",
  grant_id AS "grantId", created_at AS "createdAt"`;

export type NewCampaign = Omit<
  AdCampaignRow,
  | 'id'
  | 'status'
  | 'reviewStatus'
  | 'reviewNote'
  | 'reviewReason'
  | 'quality'
  | 'statusNote'
  | 'createdAt'
  | 'updatedAt'
  | 'paymentTransactionId'
  | 'audienceId'
> & {
  readonly status: AdCampaignStatus;
  /** P101g · only an `enterprise` campaign names one (`ad_campaigns_audience_check`). */
  readonly audienceId?: string | null;
};

export type CampaignPatch = Partial<
  Pick<
    AdCampaignRow,
    | 'name'
    | 'objective'
    | 'subjectType'
    | 'subjectId'
    | 'placements'
    | 'targeting'
    | 'bidModel'
    | 'bidMinor'
    | 'dailyBudgetMinor'
    | 'monthlyBudgetMinor'
    | 'pacing'
    | 'impressionsPerDay'
    | 'clicksPerDay'
    | 'startsAt'
    | 'endsAt'
    | 'headline'
    | 'body'
    | 'imageMediaId'
    | 'cta'
    | 'reviewStatus'
    | 'reviewNote'
    | 'reviewReason'
    | 'quality'
    | 'statusNote'
    | 'paymentTransactionId'
    // P101c · a draft enterprise campaign may change its product, and so its line.
    | 'contractLineId'
    | 'enterpriseProduct'
    // P101g · a draft enterprise campaign may change its audience.
    | 'audienceId'
  >
>;

export interface CampaignActor {
  readonly type: AdActor;
  readonly id: string | null;
}

export interface CampaignFilter {
  readonly status?: AdCampaignStatus | undefined;
  readonly kind?: AdCampaignKind | undefined;
  readonly businessId?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** One statistics row as the flush computes it. */
export interface StatCounters {
  readonly campaignId: string;
  readonly day: string;
  readonly placement: AdPlacement;
  readonly impressions: number;
  readonly clicks: number;
  readonly invalidClicks: number;
  readonly spendMillis: number;
  readonly leads: number;
  readonly conversions: number;
}

/** An advertiser's unbilled completed days in one currency. */
export interface UnbilledSpend {
  readonly businessId: string;
  readonly currency: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly spendMillis: number;
}

/** A campaign's `region` as a split's market: `char(2)` padding trimmed, `null` kept. */
function market(region: string | null): string | null {
  return region === null ? null : region.trim();
}

@Injectable()
export class AdsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ------------------------------------------------------------ advertisers */

  async findAdvertiser(businessId: string, manager?: EntityManager): Promise<AdvertiserRow | null> {
    return (manager ?? this.dataSource.manager)
      .getRepository(AdvertiserRow)
      .findOneBy({ businessId });
  }

  async lockAdvertiser(manager: EntityManager, businessId: string): Promise<AdvertiserRow | null> {
    return manager
      .getRepository(AdvertiserRow)
      .createQueryBuilder('advertiser')
      .setLock('pessimistic_write')
      .where('advertiser.business_id = :businessId', { businessId })
      .getOne();
  }

  async upsertAdvertiser(
    manager: EntityManager,
    businessId: string,
    billingUserId: string | null,
  ): Promise<AdvertiserRow> {
    await manager.query(
      `INSERT INTO advertisers (business_id, billing_user_id) VALUES ($1, $2)
       ON CONFLICT (business_id) DO UPDATE SET billing_user_id = EXCLUDED.billing_user_id, updated_at = now()`,
      [businessId, billingUserId],
    );
    return manager.getRepository(AdvertiserRow).findOneByOrFail({ businessId });
  }

  async ensureAdvertiser(manager: EntityManager, businessId: string): Promise<void> {
    await manager.query(
      `INSERT INTO advertisers (business_id) VALUES ($1) ON CONFLICT (business_id) DO NOTHING`,
      [businessId],
    );
  }

  async setAdvertiserStatus(
    manager: EntityManager,
    businessId: string,
    status: AdAdvertiserStatus,
  ): Promise<void> {
    await manager
      .getRepository(AdvertiserRow)
      .update({ businessId }, { status, updatedAt: new Date() });
  }

  async listAdvertisers(filter: {
    readonly status?: AdAdvertiserStatus | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly rows: AdvertiserRow[]; readonly total: number }> {
    const [rows, total] = await this.dataSource.getRepository(AdvertiserRow).findAndCount({
      ...(filter.status === undefined ? {} : { where: { status: filter.status } }),
      order: { createdAt: 'DESC' },
      take: filter.limit,
      skip: filter.offset,
    });
    return { rows, total };
  }

  /** Businesses whose ads this person pays for — for erasure and export. */
  async advertisersBilledBy(userId: string): Promise<AdvertiserRow[]> {
    return this.dataSource.getRepository(AdvertiserRow).findBy({ billingUserId: userId });
  }

  async detachBillingUser(userId: string): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const detached = await manager
        .getRepository(AdvertiserRow)
        .update({ billingUserId: userId }, { billingUserId: null, updatedAt: new Date() });
      await manager
        .getRepository(AdInvoiceRow)
        .update({ billingUserId: userId }, { billingUserId: null });
      await manager.query(`UPDATE ad_campaigns SET created_by = NULL WHERE created_by = $1`, [
        userId,
      ]);
      await manager
        .getRepository(AdCampaignTransitionRow)
        .update({ actorId: userId }, { actorId: null });
      return detached.affected ?? 0;
    });
  }

  /* -------------------------------------------------------------- campaigns */

  async insertCampaign(
    manager: EntityManager,
    campaign: NewCampaign,
    actor: CampaignActor,
  ): Promise<AdCampaignRow> {
    const repository = manager.getRepository(AdCampaignRow);
    const inserted = await repository.insert(campaign);
    const id = (inserted.identifiers[0] as { id: string }).id;
    await this.appendTransition(manager, id, null, campaign.status, actor, null);
    return repository.findOneByOrFail({ id });
  }

  async findCampaign(id: string, manager?: EntityManager): Promise<AdCampaignRow | null> {
    return (manager ?? this.dataSource.manager).getRepository(AdCampaignRow).findOneBy({ id });
  }

  async lockCampaign(manager: EntityManager, id: string): Promise<AdCampaignRow | null> {
    return manager
      .getRepository(AdCampaignRow)
      .createQueryBuilder('campaign')
      .setLock('pessimistic_write')
      .where('campaign.id = :id', { id })
      .getOne();
  }

  async lockCampaignByPayment(
    manager: EntityManager,
    transactionId: string,
  ): Promise<AdCampaignRow | null> {
    return manager
      .getRepository(AdCampaignRow)
      .createQueryBuilder('campaign')
      .setLock('pessimistic_write')
      .where('campaign.payment_transaction_id = :transactionId', { transactionId })
      .getOne();
  }

  async campaignsOf(businessId: string): Promise<AdCampaignRow[]> {
    return this.dataSource.getRepository(AdCampaignRow).find({
      where: { businessId },
      order: { createdAt: 'DESC' },
      take: 200,
    });
  }

  /**
   * `AUTH-6` for an organizer's boosts (P87a).
   *
   * They name a **person**, so erasure must detach them — and they cannot be
   * deleted: `ad_campaign_transitions` and `ad_daily_stats` reference them
   * `ON DELETE RESTRICT`, and the transition log is append-only by trigger.
   * So the boosts are **cancelled first and detached second**, in one
   * transaction and in that order, which is what `ad_campaigns_owner_check`
   * insists on: a row with no owner has been cancelled.
   *
   * Cancelling also takes any live boost out of serving, which is the part that
   * matters beyond the column: nothing should keep advertising on behalf of an
   * account that no longer exists. The money already taken stays in
   * `transactions`, where commerce's own retention decides it.
   */
  async cancelAndDetachOrganizer(userId: string): Promise<{ cancelled: number; detached: number }> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AdCampaignRow);
      const cancelled = await repository
        .createQueryBuilder()
        .update(AdCampaignRow)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where('organizer_user_id = :userId', { userId })
        .andWhere(`status <> 'cancelled'`)
        .execute();
      const detached = await repository
        .createQueryBuilder()
        .update(AdCampaignRow)
        .set({ organizerUserId: null })
        .where('organizer_user_id = :userId', { userId })
        .execute();
      return { cancelled: cancelled.affected ?? 0, detached: detached.affected ?? 0 };
    });
  }

  /** P87a: one organizer's boosts, newest first. */
  async campaignsOfOrganizer(organizerUserId: string, limit = 100): Promise<AdCampaignRow[]> {
    return this.dataSource.getRepository(AdCampaignRow).find({
      where: { organizerUserId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /**
   * How many boosts this organizer has in flight (P87a, `ads.organizer_boosts_max`).
   *
   * "In flight" is every status that is neither finished nor refused — a row
   * waiting for its card counts, because a buyer who abandons a checkout must
   * not be able to mint campaigns without limit. `completed`, `cancelled` and
   * `rejected` do not.
   */
  async liveBoostCount(organizerUserId: string, manager?: EntityManager): Promise<number> {
    return (manager ?? this.dataSource)
      .getRepository(AdCampaignRow)
      .createQueryBuilder('campaign')
      .where('campaign.organizer_user_id = :organizerUserId', { organizerUserId })
      .andWhere(`campaign.status IN ('awaiting_payment', 'in_review', 'active', 'paused')`)
      .getCount();
  }

  /**
   * Which of these subjects a live, approved promotion is running on right now
   * (P87a). The one read behind `SPONSORED_SUBJECTS`.
   *
   * Deliberately the same predicate as `servingCampaigns` minus the placement
   * and targeting filters: `featured` says "somebody paid for this to rank
   * higher", which is true of a running promotion whoever it reaches. A paused
   * or suspended campaign is not running, so it is not featured either.
   */
  async promotedSubjectIds(
    subjectType: AdSubjectType,
    subjectIds: readonly string[],
    now: Date,
  ): Promise<string[]> {
    if (subjectIds.length === 0) return [];
    const rows = await this.dataSource
      .getRepository(AdCampaignRow)
      .createQueryBuilder('campaign')
      .select('DISTINCT campaign.subject_id', 'id')
      .where(`campaign.kind <> 'auction'`)
      .andWhere('campaign.subject_type = :subjectType', { subjectType })
      .andWhere('campaign.subject_id IN (:...subjectIds)', { subjectIds: [...subjectIds] })
      .andWhere(`campaign.status = 'active'`)
      .andWhere(`campaign.review_status = 'approved'`)
      .andWhere('(campaign.starts_at IS NULL OR campaign.starts_at <= :now)', { now })
      .andWhere('(campaign.ends_at IS NULL OR campaign.ends_at > :now)', { now })
      .getRawMany<{ id: string }>();
    return rows.map((row) => row.id);
  }

  async listCampaigns(
    filter: CampaignFilter,
  ): Promise<{ readonly rows: AdCampaignRow[]; readonly total: number }> {
    const where: Record<string, unknown> = {};
    if (filter.status !== undefined) where['status'] = filter.status;
    if (filter.kind !== undefined) where['kind'] = filter.kind;
    if (filter.businessId !== undefined) where['businessId'] = filter.businessId;
    const [rows, total] = await this.dataSource.getRepository(AdCampaignRow).findAndCount({
      where,
      // The review queue reads oldest first; everything else newest first.
      order: { createdAt: filter.status === 'in_review' ? 'ASC' : 'DESC' },
      take: filter.limit,
      skip: filter.offset,
    });
    return { rows, total };
  }

  async patchCampaign(manager: EntityManager, id: string, patch: CampaignPatch): Promise<void> {
    const set = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    if (Object.keys(set).length === 0) return;
    await manager.getRepository(AdCampaignRow).update({ id }, { ...set, updatedAt: new Date() });
  }

  /** Write a status (and its columns) and append the log row, in the caller's transaction. */
  async transition(
    manager: EntityManager,
    campaign: AdCampaignRow,
    to: AdCampaignStatus,
    actor: CampaignActor,
    note: string | null,
    patch: CampaignPatch = {},
  ): Promise<void> {
    await manager.getRepository(AdCampaignRow).update(
      { id: campaign.id },
      {
        ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
        status: to,
        updatedAt: new Date(),
      },
    );
    await this.appendTransition(manager, campaign.id, campaign.status, to, actor, note);
  }

  private async appendTransition(
    manager: EntityManager,
    campaignId: string,
    from: AdCampaignStatus | null,
    to: AdCampaignStatus,
    actor: CampaignActor,
    note: string | null,
  ): Promise<void> {
    await manager.getRepository(AdCampaignTransitionRow).insert({
      campaignId,
      fromStatus: from,
      toStatus: to,
      actorType: actor.type,
      actorId: actor.id,
      note: note === null ? null : note.slice(0, 500),
    });
  }

  async transitionsOf(campaignId: string): Promise<AdCampaignTransitionRow[]> {
    return this.dataSource
      .getRepository(AdCampaignTransitionRow)
      .find({ where: { campaignId }, order: { at: 'ASC' } });
  }

  /**
   * What the auction may serve now: live, approved, inside its window. The
   * advertiser's billing standing and the subject's liveness are checked by
   * the candidate cache, which asks their owners.
   */
  async servingCampaigns(now: Date): Promise<AdCampaignRow[]> {
    return this.dataSource
      .getRepository(AdCampaignRow)
      .createQueryBuilder('campaign')
      .where(`campaign.status = 'active'`)
      .andWhere(`campaign.review_status = 'approved'`)
      .andWhere('(campaign.starts_at IS NULL OR campaign.starts_at <= :now)', { now })
      .andWhere('(campaign.ends_at IS NULL OR campaign.ends_at > :now)', { now })
      .getMany();
  }

  /** Campaigns whose window has ended but which still say they run. */
  async dueToComplete(now: Date, limit: number): Promise<string[]> {
    const rows = await this.dataSource
      .getRepository(AdCampaignRow)
      .createQueryBuilder('campaign')
      .select('campaign.id', 'id')
      .where(`campaign.status IN ('active', 'paused', 'suspended')`)
      .andWhere('campaign.ends_at IS NOT NULL AND campaign.ends_at <= :now', { now })
      .limit(limit)
      .getRawMany<{ id: string }>();
    return rows.map((row) => row.id);
  }

  async advertisersOfStatus(businessIds: readonly string[]): Promise<Map<string, AdvertiserRow>> {
    if (businessIds.length === 0) return new Map();
    const rows = await this.dataSource
      .getRepository(AdvertiserRow)
      .findBy({ businessId: In([...businessIds]) });
    return new Map(rows.map((row) => [row.businessId, row]));
  }

  /* --------------------------------------------------------------- packages */

  async listPackages(
    activeOnly: boolean,
  ): Promise<{ readonly row: AdPackageRow; readonly prices: AdPackagePriceRow[] }[]> {
    const rows = await this.dataSource.getRepository(AdPackageRow).find({
      ...(activeOnly ? { where: { active: true } } : {}),
      order: { createdAt: 'ASC' },
    });
    return this.withPrices(rows);
  }

  async findPackage(
    id: string,
    manager?: EntityManager,
  ): Promise<{ readonly row: AdPackageRow; readonly prices: AdPackagePriceRow[] } | null> {
    const row = await (manager ?? this.dataSource.manager)
      .getRepository(AdPackageRow)
      .findOneBy({ id });
    if (row === null) return null;
    return (await this.withPrices([row], manager))[0] ?? null;
  }

  async savePackage(
    manager: EntityManager,
    id: string | null,
    write: AdPackageWrite,
    actorId: string,
  ): Promise<string> {
    const repository = manager.getRepository(AdPackageRow);
    const fields = {
      code: write.code,
      kind: write.kind,
      name: write.name,
      description: write.description ?? null,
      durationDays: write.durationDays,
      active: write.active,
      updatedBy: actorId,
    };
    let packageId = id;
    if (packageId === null) {
      const inserted = await repository.insert(fields);
      packageId = (inserted.identifiers[0] as { id: string }).id;
    } else {
      await repository.update({ id: packageId }, { ...fields, updatedAt: new Date() });
      await manager.query(`DELETE FROM ad_package_prices WHERE package_id = $1`, [packageId]);
    }
    for (const price of write.prices) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction, a handful of rows.
      await manager.query(
        `INSERT INTO ad_package_prices (package_id, country, currency, amount_minor) VALUES ($1, $2, $3, $4)`,
        [packageId, price.country, price.currency, price.amountMinor],
      );
    }
    return packageId;
  }

  /**
   * Every package's prices — read as **raw rows, never through the repository**
   * (P87e).
   *
   * `ad_package_prices` has no single-column key: its logical key is
   * `(package_id, country)` and `country` is null for the global price, which
   * is why `AdPackagePriceRow` declares `package_id` alone as its
   * `@PrimaryColumn` (a TypeORM primary may not be null). TypeORM's identity
   * map deduplicates a `find` by **the declared primary key**, so a package
   * with a global price and a country price came back with exactly *one* of
   * them, whichever the driver returned first.
   *
   * Every earlier test and every earlier walk priced a package once, so
   * nothing saw it until the Boosts/Spotlights console created a package with
   * two prices and the answer disagreed with the table (PRD §12 q681). It was
   * not cosmetic: `packagePriceFor` resolves the buyer's country against this
   * list, so a market with its own price was charged the global one — or told
   * the package is not sold there, when it is.
   */
  private async withPrices(
    rows: AdPackageRow[],
    manager?: EntityManager,
  ): Promise<{ readonly row: AdPackageRow; readonly prices: AdPackagePriceRow[] }[]> {
    if (rows.length === 0) return [];
    const raw = await (manager ?? this.dataSource.manager).query<
      { package_id: string; country: string | null; currency: string; amount_minor: string }[]
    >(
      `SELECT package_id, country, currency, amount_minor
         FROM ad_package_prices
        WHERE package_id = ANY($1::uuid[])
        ORDER BY country NULLS FIRST`,
      [rows.map((row) => row.id)],
    );
    const prices = raw.map((price) => ({
      packageId: price.package_id,
      country: price.country,
      currency: price.currency,
      amountMinor: price.amount_minor,
    })) satisfies AdPackagePriceRow[];
    return rows.map((row) => ({
      row,
      prices: prices.filter((price) => price.packageId === row.id),
    }));
  }

  /* ------------------------------------------------------------- statistics */

  /**
   * Copy counters into their rows. `GREATEST`, because the counters are
   * absolute and a flush racing another must never move a figure backwards;
   * and spend is frozen once an invoice has billed the row — a click counted
   * after the invoice is the advertiser's (it under-bills, never over-bills).
   */
  async upsertStats(rows: readonly StatCounters[]): Promise<void> {
    for (const row of rows) {
      // oxlint-disable-next-line no-await-in-loop -- a batch of ≤ FLUSH_BATCH small upserts.
      await this.dataSource.query(
        `INSERT INTO ad_daily_stats
           (campaign_id, day, placement, impressions, clicks, invalid_clicks, spend_millis, leads, conversions)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (campaign_id, day, placement) DO UPDATE SET
           impressions    = GREATEST(ad_daily_stats.impressions, EXCLUDED.impressions),
           clicks         = GREATEST(ad_daily_stats.clicks, EXCLUDED.clicks),
           invalid_clicks = GREATEST(ad_daily_stats.invalid_clicks, EXCLUDED.invalid_clicks),
           spend_millis   = CASE WHEN ad_daily_stats.invoice_id IS NULL
                                 THEN GREATEST(ad_daily_stats.spend_millis, EXCLUDED.spend_millis)
                                 ELSE ad_daily_stats.spend_millis END,
           leads          = GREATEST(ad_daily_stats.leads, EXCLUDED.leads),
           conversions    = GREATEST(ad_daily_stats.conversions, EXCLUDED.conversions),
           updated_at     = now()`,
        [
          row.campaignId,
          row.day,
          row.placement,
          row.impressions,
          row.clicks,
          row.invalidClicks,
          row.spendMillis,
          row.leads,
          row.conversions,
        ],
      );
    }
  }

  /** Impressions and clicks since a day, per campaign — the auction's CTR input. */
  async performanceSince(
    campaignIds: readonly string[],
    sinceDay: string,
  ): Promise<Map<string, { impressions: number; clicks: number }>> {
    if (campaignIds.length === 0) return new Map();
    const rows = (await this.dataSource.query(
      `SELECT campaign_id, sum(impressions)::text AS impressions, sum(clicks)::text AS clicks
         FROM ad_daily_stats WHERE campaign_id = ANY($1::uuid[]) AND day >= $2
        GROUP BY campaign_id`,
      [campaignIds, sinceDay],
    )) as { campaign_id: string; impressions: string; clicks: string }[];
    return new Map(
      rows.map((row) => [
        row.campaign_id,
        { impressions: Number(row.impressions), clicks: Number(row.clicks) },
      ]),
    );
  }

  async statsBetween(campaignId: string, from: string, to: string): Promise<AdDailyStatRow[]> {
    return this.dataSource
      .getRepository(AdDailyStatRow)
      .createQueryBuilder('stat')
      .where('stat.campaign_id = :campaignId', { campaignId })
      .andWhere('stat.day BETWEEN :from AND :to', { from, to })
      .orderBy('stat.day', 'ASC')
      .addOrderBy('stat.placement', 'ASC')
      .getMany();
  }

  /* --------------------------------------------------------------- invoices */

  /** Advertisers with unbilled auction spend on a day that has ended in its campaign's zone. */
  /**
   * Advertisers with something to invoice (TASK-106k widened it): completed
   * days of auction spend in the campaign's zone, email send groups of a
   * completed UTC day no invoice has claimed, or syndicated days whose
   * unbilled difference nets positive in a currency — an advertiser whose
   * only difference is a restatement downwards owes nothing yet and takes no
   * batch slot.
   */
  async advertisersWithUnbilled(now: Date, limit: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT business_id FROM (
         SELECT DISTINCT c.business_id
           FROM ad_daily_stats s JOIN ad_campaigns c ON c.id = s.campaign_id
          WHERE s.invoice_id IS NULL AND c.kind = 'auction' AND s.spend_millis > 0
            AND s.day < ($1::timestamptz AT TIME ZONE c.timezone)::date
         UNION
         SELECT b.business_id
           FROM email_ad_sends s JOIN email_ad_bookings b ON b.id = s.booking_id
          WHERE s.recipients > 0 AND b.price_per_thousand_minor > 0
            AND s.day < ($1::timestamptz AT TIME ZONE 'UTC')::date
            AND NOT EXISTS (SELECT 1 FROM ad_invoice_email_lines l WHERE l.send_id = s.id)
         UNION
         SELECT owed.business_id FROM (
           SELECT c.business_id, d.currency,
                  d.gross_minor - COALESCE((SELECT sum(l.gross_minor) FROM ad_invoice_syndication_lines l
                                             WHERE l.daily_id = d.id), 0) AS delta
             FROM ad_syndication_daily d JOIN ad_campaigns c ON c.id = d.campaign_id
            WHERE c.business_id IS NOT NULL
              AND d.day < ($1::timestamptz AT TIME ZONE 'UTC')::date) owed
          GROUP BY owed.business_id, owed.currency
         HAVING sum(owed.delta) > 0
       ) candidates
       WHERE business_id IS NOT NULL
       LIMIT $2`,
      [now, limit],
    )) as { business_id: string }[];
    return rows.map((row) => row.business_id);
  }

  /**
   * Bill one advertiser's completed days: one invoice per currency, and every
   * row it covers claimed by it — in the caller's transaction, under the
   * advertiser's lock, so two runs cannot bill a day twice. TASK-106k: the
   * invoice carries three parts (`adInvoiceTotalOf`), each rounded down on its
   * own — the auction's spend (rows marked with the invoice), the email send
   * groups at their bookings' frozen price (one `ad_invoice_email_lines` row
   * per group, `UNIQUE (send_id)`), and each syndicated day's difference from
   * what earlier invoices billed (`ad_invoice_syndication_lines`, netted by
   * `syndicatedToInvoice`). A currency whose total rounds to nothing claims
   * nothing and waits.
   */
  async invoiceUnbilled(
    manager: EntityManager,
    businessId: string,
    billingUserId: string | null,
    now: Date,
  ): Promise<AdInvoiceRow[]> {
    const auctionGroups = (await manager.query(
      `SELECT c.currency, min(s.day)::text AS period_start, max(s.day)::text AS period_end,
              sum(s.spend_millis)::text AS spend_millis
         FROM ad_daily_stats s JOIN ad_campaigns c ON c.id = s.campaign_id
        WHERE c.business_id = $1 AND c.kind = 'auction' AND s.invoice_id IS NULL
          AND s.spend_millis > 0
          AND s.day < ($2::timestamptz AT TIME ZONE c.timezone)::date
        GROUP BY c.currency`,
      [businessId, now],
    )) as { currency: string; period_start: string; period_end: string; spend_millis: string }[];
    const sends = (await manager.query(
      `SELECT s.id, s.booking_id, s.day::text AS day, s.recipients, b.price_per_thousand_minor::text AS price,
              b.currency, c.region
         FROM email_ad_sends s
         JOIN email_ad_bookings b ON b.id = s.booking_id
         JOIN ad_campaigns c ON c.id = b.campaign_id
        WHERE b.business_id = $1 AND s.recipients > 0
          AND s.day < ($2::timestamptz AT TIME ZONE 'UTC')::date
          AND NOT EXISTS (SELECT 1 FROM ad_invoice_email_lines l WHERE l.send_id = s.id)
        ORDER BY s.day, s.id`,
      [businessId, now],
    )) as {
      id: string;
      booking_id: string;
      day: string;
      recipients: number;
      price: string;
      currency: string;
      region: string | null;
    }[];
    const days = (await manager.query(
      `SELECT d.id, d.day::text AS day, d.currency, d.gross_minor::text AS gross,
              d.network_share_minor::text AS share, c.region,
              COALESCE(sum(l.gross_minor), 0)::text AS billed_gross,
              COALESCE(sum(l.share_minor), 0)::text AS billed_share
         FROM ad_syndication_daily d
         JOIN ad_campaigns c ON c.id = d.campaign_id
         LEFT JOIN ad_invoice_syndication_lines l ON l.daily_id = d.id
        WHERE c.business_id = $1 AND d.day < ($2::timestamptz AT TIME ZONE 'UTC')::date
        GROUP BY d.id, c.region
        ORDER BY d.day, d.id`,
      [businessId, now],
    )) as {
      id: string;
      day: string;
      currency: string;
      gross: string;
      share: string;
      region: string | null;
      billed_gross: string;
      billed_share: string;
    }[];

    const currencies = [
      ...new Set([
        ...auctionGroups.map((group) => group.currency),
        ...sends.map((send) => send.currency),
        ...days.map((day) => day.currency),
      ]),
    ].toSorted();
    const invoices: AdInvoiceRow[] = [];
    for (const currency of currencies) {
      const auction = auctionGroups.find((group) => group.currency === currency);
      const emailSends = sends
        .filter((send) => send.currency === currency)
        .map((send) => ({
          id: send.id,
          bookingId: send.booking_id,
          day: send.day,
          recipients: Number(send.recipients),
          price: send.price,
          region: send.region,
          millis: emailSendMillisOf(Number(send.price), Number(send.recipients)),
        }));
      const syndicatedDays = days.filter((day) => day.currency === currency);
      const syndicated = syndicatedToInvoice(
        syndicatedDays.map((day) => ({
          dailyId: day.id,
          grossMinor: Number(day.gross),
          shareMinor: Number(day.share),
          billedGrossMinor: Number(day.billed_gross),
          billedShareMinor: Number(day.billed_share),
        })),
      );
      const spendMillis = Number(auction?.spend_millis ?? 0);
      const emailMillis = emailSends.reduce((sum, send) => sum + send.millis, 0);
      const gross = adInvoiceTotalOf({
        spendMillis,
        emailMillis,
        syndicatedMinor: syndicated.grossMinor,
      });
      // Less than a minor unit so far (a few CPM impressions, a handful of
      // sends): leave everything unclaimed and let it accumulate.
      if (gross.amountMinor === 0) continue;
      // TASK-318 · a credit buys back auction spend before anything is charged.
      // The balance is read under the credit lock, which a grant and a void take
      // too, so two runs or a run and a void cannot spend the same credit.
      // oxlint-disable-next-line no-await-in-loop -- one per currency.
      await this.lockCredits(manager, businessId);
      // oxlint-disable-next-line no-await-in-loop
      const balance = await this.creditBalance(manager, businessId, currency);
      const { total, creditMinor } = applyAdCredit(gross, balance);
      // Covered in full: nothing to charge, so it is settled as it is raised.
      const covered = total.amountMinor === 0;

      const claimedDays = new Set(syndicated.lines.map((line) => line.dailyId));
      const dayStrings = [
        ...(auction === undefined ? [] : [auction.period_start, auction.period_end]),
        ...emailSends.map((send) => send.day),
        ...syndicatedDays.filter((day) => claimedDays.has(day.id)).map((day) => day.day),
      ].toSorted();
      const repository = manager.getRepository(AdInvoiceRow);
      // oxlint-disable-next-line no-await-in-loop -- one per currency.
      const inserted = await repository.insert({
        businessId,
        billingUserId,
        currency,
        periodStart: dayStrings[0] ?? '',
        periodEnd: dayStrings.at(-1) ?? '',
        amountMinor: String(total.amountMinor),
        spendMillis: String(spendMillis),
        emailMillis: String(emailMillis),
        emailMinor: String(total.emailMinor),
        syndicatedMinor: String(total.syndicatedMinor),
        syndicatedShareMinor: String(syndicated.shareMinor),
        creditMinor: String(creditMinor),
        status: covered ? 'paid' : 'pending',
        ...(covered ? { paidAt: now } : {}),
      });
      const id = (inserted.identifiers[0] as { id: string }).id;
      if (creditMinor > 0) {
        // oxlint-disable-next-line no-await-in-loop
        await manager.query(
          `INSERT INTO ad_credits (business_id, currency, kind, amount_minor, invoice_id)
           VALUES ($1, $2, 'apply', $3, $4)`,
          [businessId, currency, String(creditMinor), id],
        );
      }
      if (auction !== undefined) {
        // oxlint-disable-next-line no-await-in-loop
        await manager.query(
          `UPDATE ad_daily_stats s SET invoice_id = $1
             FROM ad_campaigns c
            WHERE c.id = s.campaign_id AND c.business_id = $2 AND c.kind = 'auction'
              AND c.currency = $3 AND s.invoice_id IS NULL
              AND s.day < ($4::timestamptz AT TIME ZONE c.timezone)::date`,
          [id, businessId, currency, now],
        );
      }
      if (emailSends.length > 0) {
        // oxlint-disable-next-line no-await-in-loop
        await manager.query(
          `INSERT INTO ad_invoice_email_lines
             (invoice_id, send_id, booking_id, recipients, price_per_thousand_minor, millis)
           SELECT $1, u.send_id, u.booking_id, u.recipients, u.price, u.millis
             FROM unnest($2::uuid[], $3::uuid[], $4::int[], $5::bigint[], $6::bigint[])
                  AS u(send_id, booking_id, recipients, price, millis)`,
          [
            id,
            emailSends.map((send) => send.id),
            emailSends.map((send) => send.bookingId),
            emailSends.map((send) => send.recipients),
            emailSends.map((send) => send.price),
            emailSends.map((send) => String(send.millis)),
          ],
        );
      }
      if (syndicated.lines.length > 0) {
        // oxlint-disable-next-line no-await-in-loop
        await manager.query(
          `INSERT INTO ad_invoice_syndication_lines (invoice_id, daily_id, gross_minor, share_minor)
           SELECT $1, u.daily_id, u.gross, u.share
             FROM unnest($2::uuid[], $3::bigint[], $4::bigint[]) AS u(daily_id, gross, share)`,
          [
            id,
            syndicated.lines.map((line) => line.dailyId),
            syndicated.lines.map((line) => String(line.grossMinor)),
            syndicated.lines.map((line) => String(line.shareMinor)),
          ],
        );
      }
      // TASK-092h · the CPC/CPM and per-market split of this one charge, from
      // the rows it just claimed, frozen with the invoice (q512, q786); the
      // email and syndicated lines beside them (TASK-106k).
      // oxlint-disable-next-line no-await-in-loop
      const parts = (await manager.query(
        `SELECT c.bid_model, c.region, sum(s.spend_millis)::text AS spend_millis
           FROM ad_daily_stats s JOIN ad_campaigns c ON c.id = s.campaign_id
          WHERE s.invoice_id = $1 AND c.bid_model IS NOT NULL
          GROUP BY c.bid_model, c.region`,
        [id],
      )) as { bid_model: AdRevenueLine; region: string | null; spend_millis: string }[];
      const split = adChannelInvoiceSplit({
        total,
        auction: parts.map((part) => ({
          bidModel: part.bid_model,
          market: market(part.region),
          spendMillis: Number(part.spend_millis),
        })),
        email: emailSends.map((send) => ({ market: market(send.region), millis: send.millis })),
        syndicated: syndicatedDays
          .filter((day) => claimedDays.has(day.id))
          .map((day) => ({
            market: market(day.region),
            grossMinor: Number(day.gross) - Number(day.billed_gross),
          })),
      });
      // oxlint-disable-next-line no-await-in-loop
      await manager.query(`UPDATE ad_invoices SET split_json = $2::jsonb WHERE id = $1`, [
        id,
        JSON.stringify(split),
      ]);
      // oxlint-disable-next-line no-await-in-loop
      invoices.push(await repository.findOneByOrFail({ id }));
    }
    return invoices;
  }

  /*
   * ------------------------------------------------------------ ad credits
   * TASK-318 · `ad_credits` is read and written here by name: an append-only
   * ledger has no row to load, patch and save.
   */

  /** Held to the end of the transaction by everything that reads or moves a balance. */
  async lockCredits(manager: EntityManager, businessId: string): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `ad-credits:${businessId}`,
    ]);
  }

  async creditBalance(
    manager: EntityManager | undefined,
    businessId: string,
    currency: string,
  ): Promise<number> {
    const rows = (await (manager ?? this.dataSource.manager).query(
      `SELECT COALESCE(sum(CASE WHEN kind = 'grant' THEN amount_minor ELSE -amount_minor END), 0)::text AS balance
         FROM ad_credits WHERE business_id = $1 AND currency = $2`,
      [businessId, currency],
    )) as { balance: string }[];
    return Number(rows[0]?.balance ?? 0);
  }

  /** Every currency this advertiser holds or held a credit in, with what is left. */
  async creditBalances(businessId: string): Promise<{ currency: string; balanceMinor: number }[]> {
    const rows = (await this.dataSource.query(
      `SELECT currency,
              sum(CASE WHEN kind = 'grant' THEN amount_minor ELSE -amount_minor END)::text AS balance
         FROM ad_credits WHERE business_id = $1 GROUP BY currency ORDER BY currency`,
      [businessId],
    )) as { currency: string; balance: string }[];
    return rows.map((row) => ({ currency: row.currency, balanceMinor: Number(row.balance) }));
  }

  async insertCreditGrant(
    manager: EntityManager,
    grant: {
      readonly businessId: string;
      readonly currency: string;
      readonly amountMinor: number;
      readonly source: AdCreditSource;
      readonly reason: string;
    },
  ): Promise<AdCreditEntryRow> {
    const rows = (await manager.query(
      `INSERT INTO ad_credits (business_id, currency, kind, amount_minor, source, reason)
       VALUES ($1, $2, 'grant', $3, $4, $5)
       RETURNING ${CREDIT_COLUMNS}`,
      [grant.businessId, grant.currency, String(grant.amountMinor), grant.source, grant.reason],
    )) as AdCreditEntryRow[];
    return rows[0] as AdCreditEntryRow;
  }

  async insertCreditVoid(
    manager: EntityManager,
    entry: {
      readonly businessId: string;
      readonly currency: string;
      readonly amountMinor: number;
      readonly grantId: string;
      readonly reason: string;
    },
  ): Promise<AdCreditEntryRow> {
    const rows = (await manager.query(
      `INSERT INTO ad_credits (business_id, currency, kind, amount_minor, grant_id, reason)
       VALUES ($1, $2, 'void', $3, $4, $5)
       RETURNING ${CREDIT_COLUMNS}`,
      [entry.businessId, entry.currency, String(entry.amountMinor), entry.grantId, entry.reason],
    )) as AdCreditEntryRow[];
    return rows[0] as AdCreditEntryRow;
  }

  async findCredit(manager: EntityManager, id: string): Promise<AdCreditEntryRow | null> {
    const rows = (await manager.query(`SELECT ${CREDIT_COLUMNS} FROM ad_credits WHERE id = $1`, [
      id,
    ])) as AdCreditEntryRow[];
    return rows[0] ?? null;
  }

  async creditIsVoided(manager: EntityManager, grantId: string): Promise<boolean> {
    const rows = (await manager.query(
      `SELECT 1 FROM ad_credits WHERE kind = 'void' AND grant_id = $1 LIMIT 1`,
      [grantId],
    )) as unknown[];
    return rows.length > 0;
  }

  /** Newest first. */
  async listCredits(businessId: string, limit: number): Promise<AdCreditEntryRow[]> {
    return (await this.dataSource.query(
      `SELECT ${CREDIT_COLUMNS} FROM ad_credits
        WHERE business_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      [businessId, limit],
    )) as AdCreditEntryRow[];
  }

  /**
   * TASK-092h · paid invoices whose payment landed in `[from, to)`, with their
   * split — raw, because the column is read by this report alone.
   */
  async paidInvoicesBetween(
    from: Date,
    to: Date,
  ): Promise<{ currency: string; amount: number; split: unknown }[]> {
    const rows = (await this.dataSource.query(
      `SELECT currency, amount_minor::text AS amount, split_json
         FROM ad_invoices
        WHERE status = 'paid' AND paid_at >= $1 AND paid_at < $2`,
      [from, to],
    )) as { currency: string; amount: string; split_json: unknown }[];
    return rows.map((row) => ({
      currency: row.currency,
      amount: Number(row.amount),
      split: row.split_json,
    }));
  }

  async findInvoice(id: string, manager?: EntityManager): Promise<AdInvoiceRow | null> {
    return (manager ?? this.dataSource.manager).getRepository(AdInvoiceRow).findOneBy({ id });
  }

  /** TASK-318 · a business's failed invoices whose retry has come due, oldest first. */
  async invoicesDueForRetry(now: Date, limit: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT id FROM ad_invoices
        WHERE status = 'failed' AND contract_id IS NULL
          AND next_retry_at IS NOT NULL AND next_retry_at <= $1
        ORDER BY next_retry_at, id LIMIT $2`,
      [now, limit],
    )) as { id: string }[];
    return rows.map((row) => row.id);
  }

  async lockInvoice(manager: EntityManager, id: string): Promise<AdInvoiceRow | null> {
    return manager
      .getRepository(AdInvoiceRow)
      .createQueryBuilder('invoice')
      .setLock('pessimistic_write')
      .where('invoice.id = :id', { id })
      .getOne();
  }

  async patchInvoice(
    manager: EntityManager,
    id: string,
    patch: Partial<
      Pick<
        AdInvoiceRow,
        'status' | 'transactionId' | 'attempts' | 'lastError' | 'paidAt' | 'nextRetryAt'
      >
    >,
  ): Promise<void> {
    await manager.getRepository(AdInvoiceRow).update({ id }, { ...patch, updatedAt: new Date() });
  }

  async invoicesOf(businessId: string, limit = 100): Promise<AdInvoiceRow[]> {
    return this.dataSource
      .getRepository(AdInvoiceRow)
      .find({ where: { businessId }, order: { createdAt: 'DESC' }, take: limit });
  }

  /** TASK-320 · businesses' advertising invoices for the console, newest first. */
  async listInvoices(filter: {
    readonly businessId?: string | undefined;
    readonly status?: AdInvoiceStatus | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ rows: AdInvoiceRow[]; total: number }> {
    const query = this.dataSource
      .getRepository(AdInvoiceRow)
      .createQueryBuilder('invoice')
      // An organization's invoice is its contract's, on Enterprise Ads.
      .where('invoice.business_id IS NOT NULL');
    if (filter.businessId !== undefined) {
      query.andWhere('invoice.business_id = :businessId', { businessId: filter.businessId });
    }
    if (filter.status !== undefined) {
      query.andWhere('invoice.status = :status', { status: filter.status });
    }
    const [rows, total] = await query
      .orderBy('invoice.created_at', 'DESC')
      .addOrderBy('invoice.id', 'DESC')
      .take(filter.limit)
      .skip(filter.offset)
      .getManyAndCount();
    return { rows, total };
  }

  async countInvoices(
    manager: EntityManager,
    businessId: string,
    statuses: readonly AdInvoiceStatus[],
  ): Promise<number> {
    return manager.getRepository(AdInvoiceRow).countBy({ businessId, status: In([...statuses]) });
  }
}
