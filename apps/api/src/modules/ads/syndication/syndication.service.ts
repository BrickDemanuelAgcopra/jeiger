/**
 * Syndicated advertising (P106e · `MON-3`; feature map §39 "Syndicated /
 * off-platform advertising"; ADR-166 §1–§3).
 *
 * - **Networks** are the Super Admin's: created as `draft`, activated only when
 *   their adapter is registered here (`no_adapter`), retired for good. Each
 *   write is audited inside its own transaction.
 * - **Opting in** is a business's, per auction campaign, behind
 *   `@Requires('ads.campaigns')` and the `ads_syndication` switch (asked here,
 *   under `ads`). Withdrawing and reading are never gated, so a switch turned
 *   off stops new reach without trapping a business in it.
 * - **The sweep** (the minutely flush) carries each opted-in, live campaign to
 *   every active network and withdraws the ones nobody wants any more; the
 *   pure `syndicationActionFor` decides each pair. A switch turned off is a
 *   withdrawal of everything at the next sweep: spend at a network is not
 *   invoiced yet (q1127), so nothing may keep spending once an operator says
 *   stop.
 * - **The ingest** (the daily billing run) asks each active network for
 *   yesterday's delivery, parses it, and fixes the network's share of each
 *   campaign-day the first time it is reported — the `ad_syndication_share`
 *   row keyed on the network, resolved once and frozen by a trigger. A
 *   restated day moves the figures under the terms it already has.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AdNetworkDeliveryRowSchema,
  adDestinationOf,
  canTransitionAdNetwork,
  referralFeeTermsOf,
  syndicationActionFor,
  syndicationShareOf,
  type AdCampaignStatus,
  type AdNetwork,
  type AdNetworkList,
  type AdNetworkPatch,
  type AdNetworkReach,
  type AdNetworkStatus,
  type AdNetworkWrite,
  type AdSyndicationReport,
  type FlagContext,
  type ReferralFeeTerms,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';
import { AdCandidateCache } from '../serving/ad-candidate.cache.js';
import { AdNetworkRegistry } from './ad-network.registry.js';
import {
  NETWORK_KEY_UNIQUE,
  SyndicationStore,
  type DailyFigures,
  type NetworkRow,
  type SweepPair,
} from './syndication.store.js';

export const NETWORK_AUDIT_ACTIONS = {
  create: 'ads.network.create',
  update: 'ads.network.update',
  activate: 'ads.network.activate',
  retire: 'ads.network.retire',
} as const;

/** A campaign that can never run again cannot be syndicated or booked. */
export const CLOSED_CAMPAIGN_STATUSES: ReadonlySet<AdCampaignStatus> = new Set([
  'rejected',
  'cancelled',
  'completed',
]);

/** A failed sync is retried after this long — implementation shape, not a product rule. */
const RETRY_GAP_MS = 60 * 60_000;
/** The most days of delivery a business's reach view lists. */
const REACH_DAYS = 120;

export interface SweepResult {
  readonly synced: number;
  readonly withdrawn: number;
  readonly failed: number;
}

export interface IngestResult {
  readonly networks: number;
  readonly days: number;
  readonly skipped: number;
}

@Injectable()
export class SyndicationService {
  private readonly logger = new Logger(SyndicationService.name);

  constructor(
    private readonly store: SyndicationStore,
    private readonly ads: AdsStore,
    private readonly registry: AdNetworkRegistry,
    private readonly candidates: AdCandidateCache,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
  ) {}

  /* --------------------------------------------------------------- networks */

  async listNetworks(): Promise<AdNetworkList> {
    return {
      items: (await this.store.networks()).map((row) => this.toNetwork(row)),
      adapters: this.registry.keys(),
    };
  }

  async createNetwork(write: AdNetworkWrite, adminId: string): Promise<AdNetwork> {
    try {
      const row = await this.store.transaction(async (manager) => {
        const created = await this.store.insertNetwork(manager, { ...write, createdBy: adminId });
        await this.audit.record(
          {
            actorId: adminId,
            action: NETWORK_AUDIT_ACTIONS.create,
            entityType: 'ad_network',
            entityId: created.id,
            before: null,
            after: { key: created.key, name: created.name, adapter: created.adapter },
          },
          manager,
        );
        return created;
      });
      return this.toNetwork(row);
    } catch (error) {
      if (isUniqueViolation(error, NETWORK_KEY_UNIQUE)) {
        throw new AdsRejectedError('network_key_taken', 'Another network already has that key.');
      }
      throw error;
    }
  }

  /** The name may change while it lives; the adapter only while it is a draft. */
  async updateNetwork(id: string, patch: AdNetworkPatch, adminId: string): Promise<AdNetwork> {
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockNetwork(manager, id);
      if (locked === null) throw new AdsRejectedError('not_found', 'There is no such network.');
      if (locked.status === 'retired') {
        throw new AdsRejectedError('invalid_transition', 'A retired network is not changed.');
      }
      if (patch.adapter !== undefined && locked.status !== 'draft') {
        throw new AdsRejectedError(
          'invalid_transition',
          'The adapter of an active network is not changed; retire it and add another.',
        );
      }
      const updated = await this.store.patchNetwork(manager, id, {
        name: patch.name,
        adapter: patch.adapter,
        now: new Date(),
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: NETWORK_AUDIT_ACTIONS.update,
          entityType: 'ad_network',
          entityId: id,
          before: { name: locked.name, adapter: locked.adapter },
          after: { name: updated.name, adapter: updated.adapter },
        },
        manager,
      );
      return updated;
    });
    return this.toNetwork(row);
  }

  async activateNetwork(id: string, adminId: string): Promise<AdNetwork> {
    return this.moveNetwork(id, 'active', adminId);
  }

  async retireNetwork(id: string, adminId: string): Promise<AdNetwork> {
    return this.moveNetwork(id, 'retired', adminId);
  }

  private async moveNetwork(id: string, to: AdNetworkStatus, adminId: string): Promise<AdNetwork> {
    const row = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockNetwork(manager, id);
      if (locked === null) throw new AdsRejectedError('not_found', 'There is no such network.');
      if (!canTransitionAdNetwork(locked.status, to)) {
        throw new AdsRejectedError(
          'invalid_transition',
          `A ${locked.status} network cannot become ${to}.`,
          {
            from: locked.status,
            to,
          },
        );
      }
      if (to === 'active' && !this.registry.has(locked.adapter)) {
        throw new AdsRejectedError(
          'no_adapter',
          `No adapter "${locked.adapter}" is installed, so this network cannot run campaigns.`,
        );
      }
      const moved = await this.store.patchNetwork(manager, id, { status: to, now: new Date() });
      await this.audit.record(
        {
          actorId: adminId,
          action: to === 'active' ? NETWORK_AUDIT_ACTIONS.activate : NETWORK_AUDIT_ACTIONS.retire,
          entityType: 'ad_network',
          entityId: id,
          before: { status: locked.status },
          after: { status: moved.status },
        },
        manager,
      );
      return moved;
    });
    return this.toNetwork(row);
  }

  /* ------------------------------------------------------------- businesses */

  async reachOf(
    businessId: string,
    campaignId: string,
    flags: FlagContext,
  ): Promise<AdNetworkReach> {
    const campaign = await this.ownCampaign(businessId, campaignId);
    const [optIn, syndications, days, available] = await Promise.all([
      this.store.optIn(campaignId),
      this.store.syndicationsOf(campaignId),
      this.store.daysOf(campaignId, REACH_DAYS),
      this.switchedOn({ ...flags, country: campaign.region ?? flags.country }),
    ]);
    return {
      campaignId,
      available,
      optedIn: optIn !== null && optIn.withdrawnAt === null,
      optedInAt: optIn?.optedInAt.toISOString() ?? null,
      withdrawnAt: optIn?.withdrawnAt?.toISOString() ?? null,
      currency: campaign.currency,
      networks: syndications.map((row) => ({
        networkId: row.networkId,
        name: row.networkName,
        status: row.status,
        syncedAt: row.syncedAt?.toISOString() ?? null,
      })),
      // Delivery and what was spent — never the network's share, which is JEIGER's terms.
      days: days.map((row) => ({
        day: row.day,
        networkId: row.networkId,
        impressions: row.impressions,
        clicks: row.clicks,
        spendMinor: row.grossMinor,
      })),
    };
  }

  /** @throws AdsRejectedError `syndication_unavailable` (404), `not_found`, `campaign_not_eligible` */
  async optIn(
    businessId: string,
    campaignId: string,
    actorId: string,
    flags: FlagContext,
  ): Promise<AdNetworkReach> {
    const campaign = await this.ownCampaign(businessId, campaignId);
    if (!(await this.switchedOn({ ...flags, country: campaign.region ?? flags.country }))) {
      throw new AdsRejectedError('syndication_unavailable', 'Network reach is not available here.');
    }
    if (campaign.kind !== 'auction' || CLOSED_CAMPAIGN_STATUSES.has(campaign.status)) {
      throw new AdsRejectedError(
        'campaign_not_eligible',
        'Only an auction campaign that can still run may reach partner networks.',
      );
    }
    await this.store.transaction((manager) =>
      this.store.optInTo(manager, campaignId, businessId, actorId, new Date()),
    );
    return this.reachOf(businessId, campaignId, flags);
  }

  /** Never gated: the next sweep withdraws the campaign from every network. */
  async withdraw(
    businessId: string,
    campaignId: string,
    actorId: string,
    flags: FlagContext,
  ): Promise<AdNetworkReach> {
    await this.ownCampaign(businessId, campaignId);
    await this.store.withdraw(campaignId, actorId, new Date());
    return this.reachOf(businessId, campaignId, flags);
  }

  /* ------------------------------------------------------------------ sweep */

  async sweep(now: Date, limit: number): Promise<SweepResult> {
    const optedIn = await this.store.optedInCampaigns(limit * 10);
    const live = new Set(
      (await this.candidates.candidates(now))
        .filter((candidate) => candidate.kind === 'auction' && candidate.owner.type === 'business')
        .map((candidate) => candidate.campaignId),
    );
    const switches = new Map<string, boolean>();
    for (const { region } of optedIn) {
      const key = region ?? '';
      if (!switches.has(key)) {
        // oxlint-disable-next-line no-await-in-loop -- one question per country, cached in the map.
        switches.set(key, await this.switchedOn(region === null ? {} : { country: region }));
      }
    }
    const switchOf = new Map(
      optedIn.map(({ campaignId, region }) => [campaignId, switches.get(region ?? '') ?? false]),
    );
    const wanted = optedIn
      .filter(({ campaignId }) => live.has(campaignId) && switchOf.get(campaignId) === true)
      .map(({ campaignId }) => campaignId);

    const pairs = await this.store.sweepPairs({
      wanted,
      retryBefore: new Date(now.getTime() - RETRY_GAP_MS),
      limit,
    });
    let synced = 0;
    let withdrawn = 0;
    let failed = 0;
    for (const pair of pairs) {
      const action = syndicationActionFor(pair.current, {
        switchedOn: switchOf.get(pair.campaignId) ?? false,
        optedIn: pair.optedIn,
        campaignLive: live.has(pair.campaignId),
        networkActive: pair.networkStatus === 'active',
        adapterRegistered: this.registry.has(pair.adapter),
      });
      if (action === 'none') continue;
      // oxlint-disable-next-line no-await-in-loop -- one vendor call at a time, each recorded.
      const ok = await this.act(pair, action, now);
      if (!ok) failed += 1;
      else if (action === 'sync') synced += 1;
      else withdrawn += 1;
    }
    if (synced + withdrawn + failed > 0) {
      this.logger.log(`syndication: ${synced} synced, ${withdrawn} withdrawn, ${failed} failed`);
    }
    return { synced, withdrawn, failed };
  }

  private async act(pair: SweepPair, action: 'sync' | 'withdraw', now: Date): Promise<boolean> {
    const adapter = this.registry.get(pair.adapter);
    if (adapter === undefined) return false;
    try {
      if (action === 'withdraw') {
        if (pair.externalRef !== null) await adapter.withdraw(pair.externalRef);
        await this.store.markWithdrawn(pair.campaignId, pair.networkId, now);
        return true;
      }
      const campaign = await this.ads.findCampaign(pair.campaignId);
      if (campaign === null) return false;
      const { externalRef } = await adapter.upsert(await this.syndicated(campaign));
      if (typeof externalRef !== 'string' || externalRef.length === 0 || externalRef.length > 200) {
        throw new Error('the adapter answered no usable reference');
      }
      await this.store.markSynced(pair.campaignId, pair.networkId, externalRef, now);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `syndication ${action} of ${pair.campaignId} at ${pair.networkId} failed: ${message}`,
      );
      await this.store.markFailed(pair.campaignId, pair.networkId, action, message, now);
      return false;
    }
  }

  private async syndicated(campaign: AdCampaignRow) {
    const base = (await this.config.get('notification.web_base_url')).replace(/\/+$/u, '');
    const subject = { type: campaign.subjectType, id: campaign.subjectId };
    return {
      campaignId: campaign.id,
      subject,
      headline: campaign.headline,
      body: campaign.body,
      cta: campaign.cta,
      destinationUrl: `${base}${adDestinationOf(subject)}`,
      dailyBudgetMinor: Number(campaign.dailyBudgetMinor ?? 0),
      currency: campaign.currency,
      region: campaign.region,
      endsAt: campaign.endsAt,
    };
  }

  /* ----------------------------------------------------------------- ingest */

  /** Yesterday (UTC) from every active network whose adapter is here. */
  async ingest(now: Date): Promise<IngestResult> {
    const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const from = new Date(until.getTime() - 86_400_000);
    const day = from.toISOString().slice(0, 10);
    let networks = 0;
    let days = 0;
    let skipped = 0;
    for (const network of await this.store.networks()) {
      const adapter = network.status === 'active' ? this.registry.get(network.adapter) : undefined;
      if (adapter === undefined) continue;
      // oxlint-disable-next-line no-await-in-loop -- one network at a time.
      const refs = await this.store.referencesDuring(network.id, from, until);
      if (refs.length === 0) continue;
      networks += 1;
      let answer: readonly unknown[];
      try {
        // oxlint-disable-next-line no-await-in-loop
        answer = await adapter.report(
          day,
          refs.map((ref) => ref.externalRef),
        );
      } catch (error) {
        this.logger.warn(
          `network ${network.key} did not report ${day}: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      const campaignOf = new Map(refs.map((ref) => [ref.externalRef, ref.campaignId]));
      for (const raw of answer) {
        const parsed = AdNetworkDeliveryRowSchema.safeParse(raw);
        const campaignId = parsed.success ? campaignOf.get(parsed.data.externalRef) : undefined;
        if (!parsed.success || campaignId === undefined) {
          skipped += 1;
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- each day under its own terms.
        if (await this.recordDay(network, campaignId, day, parsed.data, from, now)) days += 1;
        else skipped += 1;
      }
    }
    if (networks > 0) {
      this.logger.log(
        `syndication ${day}: ${networks} network(s), ${days} day(s), ${skipped} skipped`,
      );
    }
    return { networks, days, skipped };
  }

  private async recordDay(
    network: NetworkRow,
    campaignId: string,
    day: string,
    row: { impressions: number; clicks: number; grossMinor: number; currency: string },
    dayStart: Date,
    now: Date,
  ): Promise<boolean> {
    const campaign = await this.ads.findCampaign(campaignId);
    if (campaign === null) return false;
    if (row.currency !== campaign.currency) {
      this.logger.error(
        `network ${network.key} reported ${campaignId} in ${row.currency}, the campaign is in ${campaign.currency}; skipped`,
      );
      return false;
    }
    const existing = await this.store.daily(network.id, campaignId, day);
    if (existing !== null) {
      await this.store.restateDaily(existing.id, figuresOf(row, existing.feeTerms), now);
      return true;
    }
    const terms = await this.shareTerms(network, campaign, row, dayStart);
    const inserted = await this.store.insertDaily({
      networkId: network.id,
      campaignId,
      day,
      currency: campaign.currency,
      feeScheduleId: terms?.feeScheduleId ?? null,
      feeTerms: terms,
      figures: figuresOf(row, terms),
      now,
    });
    if (inserted) return true;
    // Reported by a concurrent run between the read and the insert: restate under its terms.
    const raced = await this.store.daily(network.id, campaignId, day);
    if (raced === null) return false;
    await this.store.restateDaily(raced.id, figuresOf(row, raced.feeTerms), now);
    return true;
  }

  /** The network's share, resolved once. No row, or a row in another currency, is unpriced. */
  private async shareTerms(
    network: NetworkRow,
    campaign: AdCampaignRow,
    row: { grossMinor: number; currency: string },
    at: Date,
  ): Promise<ReferralFeeTerms | null> {
    try {
      const resolved = await this.fees.resolveFee(
        {
          stream: 'ad_syndication_share',
          region: campaign.region ?? undefined,
          partnerId: network.id,
          at,
        },
        row.grossMinor,
        row.currency,
      );
      return resolved.row === null ? null : referralFeeTermsOf(resolved.row);
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        this.logger.error(`network ${network.key}: ${error.message} — the day is fixed unpriced`);
        return null;
      }
      throw error;
    }
  }

  /* ----------------------------------------------------------------- report */

  async report(from: string, to: string, networkId: string | null): Promise<AdSyndicationReport> {
    return { from, to, rows: await this.store.report(from, to, networkId) };
  }

  /* ---------------------------------------------------------------- helpers */

  /** `ads_syndication`, under `ads`. */
  private async switchedOn(flags: FlagContext): Promise<boolean> {
    return (
      (await this.flags.isOn('ads', flags)) && (await this.flags.isOn('ads_syndication', flags))
    );
  }

  /** A business's own campaign; another's is the same 404 as none. */
  private async ownCampaign(businessId: string, campaignId: string): Promise<AdCampaignRow> {
    const campaign = await this.ads.findCampaign(campaignId);
    if (campaign?.businessId !== businessId) {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    return campaign;
  }

  private toNetwork(row: NetworkRow): AdNetwork {
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      adapter: row.adapter,
      status: row.status,
      adapterRegistered: this.registry.has(row.adapter),
      createdAt: row.createdAt.toISOString(),
      activatedAt: row.activatedAt?.toISOString() ?? null,
      retiredAt: row.retiredAt?.toISOString() ?? null,
    };
  }
}

function figuresOf(
  row: { impressions: number; clicks: number; grossMinor: number },
  terms: ReferralFeeTerms | null,
): DailyFigures {
  return {
    impressions: row.impressions,
    clicks: row.clicks,
    grossMinor: row.grossMinor,
    ...syndicationShareOf(terms, row.grossMinor),
  };
}

/** PostgreSQL `23505` on the named constraint. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const driver = (error as { driverError?: { code?: string; constraint?: string } }).driverError;
  const code = driver?.code ?? (error as { code?: string }).code;
  const name = driver?.constraint ?? (error as { constraint?: string }).constraint;
  return code === '23505' && name === constraint;
}
