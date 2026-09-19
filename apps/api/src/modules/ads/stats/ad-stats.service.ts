/**
 * Reporting (feature map §26 "click/lead/spend/conversion reports") and the
 * flush that feeds it (P79; ADR-087 §3).
 *
 * The Redis counters are the truth while a day runs; `ad_daily_stats` is what
 * a report and an invoice read. The minutely `ads-flush` job pops the set of
 * counter groups that moved (`ads:dirty`), reads each group's absolute values
 * and upserts them — the P20 dirty-set arrangement, so the flush never `SCAN`s
 * a keyspace it shares with sessions and queues.
 */

import { Injectable } from '@nestjs/common';
import { millisToMinor, type AdReport, type CurrencyCode } from '@jeiger/contracts';

import { FLUSH_BATCH, adKeys, parseDirtyMember } from '../ads.constants.js';
import { AdsStore, type StatCounters } from '../ads.store.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';
import { AdCountersService } from '../serving/ad-counters.service.js';

const FIELDS = ['imp', 'clk', 'inv', 'spend', 'lead', 'conv'] as const;

@Injectable()
export class AdStatsService {
  constructor(
    private readonly store: AdsStore,
    private readonly counters: AdCountersService,
  ) {}

  /** Copy one batch of moved counters. `true` when there may be more. */
  async flush(batch = FLUSH_BATCH): Promise<{ readonly flushed: number; readonly more: boolean }> {
    const redis = this.counters.client;
    const members = await redis.spop(adKeys.dirty(), batch);
    const groups = members.map(parseDirtyMember).filter((group) => group !== null);
    if (groups.length === 0) return { flushed: 0, more: false };

    const values = await redis.mget(
      ...groups.flatMap((group) =>
        FIELDS.map((field) => adKeys.stat(field, group.campaignId, group.day, group.placement)),
      ),
    );
    const at = (index: number) => Number(values[index] ?? 0) || 0;
    const rows: StatCounters[] = groups.map((group, index) => {
      const base = index * FIELDS.length;
      return {
        campaignId: group.campaignId,
        day: group.day,
        placement: group.placement,
        impressions: at(base),
        clicks: at(base + 1),
        invalidClicks: at(base + 2),
        spendMillis: at(base + 3),
        leads: at(base + 4),
        conversions: at(base + 5),
      };
    });
    try {
      await this.store.upsertStats(rows);
    } catch (error) {
      // Put the groups back so the next run retries them.
      await redis.sadd(adKeys.dirty(), ...members);
      throw error;
    }
    return { flushed: rows.length, more: members.length >= batch };
  }

  /** A campaign's report between two days, inclusive. */
  async report(campaign: AdCampaignRow, from: string, to: string): Promise<AdReport> {
    const rows = await this.store.statsBetween(campaign.id, from, to);
    const days = rows.map((row) => ({
      day: row.day,
      placement: row.placement,
      impressions: Number(row.impressions),
      clicks: Number(row.clicks),
      invalidClicks: Number(row.invalidClicks),
      spendMinor: millisToMinor(Number(row.spendMillis)),
      leads: Number(row.leads),
      conversions: Number(row.conversions),
    }));
    const sum = (pick: (day: (typeof days)[number]) => number) =>
      days.reduce((total, day) => total + pick(day), 0);
    return {
      campaignId: campaign.id,
      currency: campaign.currency as CurrencyCode,
      from,
      to,
      totals: {
        impressions: sum((day) => day.impressions),
        clicks: sum((day) => day.clicks),
        invalidClicks: sum((day) => day.invalidClicks),
        // Rounded once over the total, as an invoice is, not per row.
        spendMinor: millisToMinor(rows.reduce((total, row) => total + Number(row.spendMillis), 0)),
        leads: sum((day) => day.leads),
        conversions: sum((day) => day.conversions),
      },
      days,
    };
  }
}
