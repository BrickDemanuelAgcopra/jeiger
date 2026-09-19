/**
 * The Redis side of advertising (P79; PDD §13 "pacing via Redis budgets").
 *
 * Every counter a campaign is paced, capped and reported on, keyed by the
 * campaign's own day (`campaignDayOf`). Pacing reads and writes here and never
 * touches PostgreSQL; the minutely flush copies the per-placement counters
 * into `ad_daily_stats`, which is what reports and invoices read.
 *
 * ## Reserving spend without a script
 *
 * The house rule is pipelined commands, not Lua (`QuotaService`,
 * `consumeFixedWindow`). A CPM impression's cost is taken with `INCRBY` and
 * **given back** with `DECRBY` when the answer passes the cap, so concurrent
 * serves can overshoot a budget only for the instant between the two commands
 * and never settle above it. A click's charge is taken the same way and
 * clipped to what was left (`takeUpTo`), so the last click of a day is paid
 * for with the rest of the budget and never past it.
 *
 * ## Losing Redis loses money for JEIGER, not for an advertiser
 *
 * Counters that vanish before a flush are spend that is never invoiced. That
 * is the direction the platform can afford to be wrong in, and the reason the
 * counters are not written through to PostgreSQL on the hot path.
 */

import { Injectable } from '@nestjs/common';
import type { AdPlacement } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import {
  DAY_COUNTER_TTL_SECONDS,
  MONTH_COUNTER_TTL_SECONDS,
  adKeys,
  dirtyMember,
} from '../ads.constants.js';

/** The narrow slice of ioredis this module uses — a test supplies a small fake. */
export interface AdsRedis {
  get(key: string): Promise<string | null>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  set(key: string, value: string, secondsToken: 'EX', seconds: number): Promise<'OK' | null>;
  set(
    key: string,
    value: string,
    secondsToken: 'EX',
    seconds: number,
    nx: 'NX',
  ): Promise<'OK' | null>;
  del(...keys: string[]): Promise<number>;
  incr(key: string): Promise<number>;
  incrby(key: string, increment: number): Promise<number>;
  decrby(key: string, decrement: number): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<number>;
  spop(key: string, count: number): Promise<string[]>;
}

/** What pacing needs to know about one campaign today. */
export interface CampaignDayCounters {
  readonly spentTodayMillis: number;
  readonly spentMonthMillis: number;
  readonly impressionsToday: number;
  readonly clicksToday: number;
  /** Impressions of this campaign already shown to this viewer today. */
  readonly viewerImpressions: number;
}

export interface CampaignClock {
  readonly id: string;
  readonly day: string;
  readonly month: string;
}

@Injectable()
export class AdCountersService {
  constructor(@InjectRedis('cache') private readonly redis: AdsRedis) {}

  get client(): AdsRedis {
    return this.redis;
  }

  /** One `MGET` for every candidate's counters. */
  async read(
    clocks: readonly CampaignClock[],
    viewerKey: string,
  ): Promise<Map<string, CampaignDayCounters>> {
    if (clocks.length === 0) return new Map();
    const keys = clocks.flatMap((clock) => [
      adKeys.spendDay(clock.id, clock.day),
      adKeys.spendMonth(clock.id, clock.month),
      adKeys.impressionsDay(clock.id, clock.day),
      adKeys.clicksDay(clock.id, clock.day),
      adKeys.frequency(viewerKey, clock.id, clock.day),
    ]);
    const values = await this.redis.mget(...keys);
    const at = (index: number) => Number(values[index] ?? 0) || 0;
    return new Map(
      clocks.map((clock, index) => [
        clock.id,
        {
          spentTodayMillis: at(index * 5),
          spentMonthMillis: at(index * 5 + 1),
          impressionsToday: at(index * 5 + 2),
          clicksToday: at(index * 5 + 3),
          viewerImpressions: at(index * 5 + 4),
        },
      ]),
    );
  }

  /**
   * Take `costMillis` against the day's and the month's caps, or take nothing.
   * `true` when the spend was taken.
   */
  async reserve(
    clock: CampaignClock,
    costMillis: number,
    dailyCapMillis: number,
    monthlyCapMillis: number | null,
  ): Promise<boolean> {
    if (costMillis <= 0) return true;
    const dayKey = adKeys.spendDay(clock.id, clock.day);
    const monthKey = adKeys.spendMonth(clock.id, clock.month);
    const day = await this.redis.incrby(dayKey, costMillis);
    await this.redis.expire(dayKey, DAY_COUNTER_TTL_SECONDS);
    if (day > dailyCapMillis) {
      await this.redis.decrby(dayKey, costMillis);
      return false;
    }
    const month = await this.redis.incrby(monthKey, costMillis);
    await this.redis.expire(monthKey, MONTH_COUNTER_TTL_SECONDS);
    if (monthlyCapMillis !== null && month > monthlyCapMillis) {
      await this.redis.decrby(monthKey, costMillis);
      await this.redis.decrby(dayKey, costMillis);
      return false;
    }
    return true;
  }

  /**
   * Take up to `costMillis` for a click: whatever the day's and the month's
   * caps still allow, and the rest given back at once. Returns what was taken —
   * contracts' `affordableMillis`, applied to the counter itself rather than to
   * a read of it, so two clicks racing for the last of a budget cannot both
   * have it.
   */
  async takeUpTo(
    clock: CampaignClock,
    costMillis: number,
    dailyCapMillis: number,
    monthlyCapMillis: number | null,
  ): Promise<number> {
    if (costMillis <= 0) return 0;
    const dayKey = adKeys.spendDay(clock.id, clock.day);
    const monthKey = adKeys.spendMonth(clock.id, clock.month);
    let taken = costMillis;
    const day = await this.redis.incrby(dayKey, costMillis);
    await this.redis.expire(dayKey, DAY_COUNTER_TTL_SECONDS);
    if (day > dailyCapMillis) {
      const over = Math.min(taken, day - dailyCapMillis);
      await this.redis.decrby(dayKey, over);
      taken -= over;
    }
    if (taken <= 0) return 0;
    const month = await this.redis.incrby(monthKey, taken);
    await this.redis.expire(monthKey, MONTH_COUNTER_TTL_SECONDS);
    if (monthlyCapMillis !== null && month > monthlyCapMillis) {
      const over = Math.min(taken, month - monthlyCapMillis);
      await this.redis.decrby(monthKey, over);
      await this.redis.decrby(dayKey, over);
      taken -= over;
    }
    return taken;
  }

  /** An impression was served: its counters, its frequency count, and its cost for the report. */
  async impression(
    clock: CampaignClock,
    placement: AdPlacement,
    viewerKey: string,
    costMillis: number,
  ): Promise<void> {
    await this.bump(adKeys.impressionsDay(clock.id, clock.day), 1);
    await this.bump(adKeys.stat('imp', clock.id, clock.day, placement), 1);
    if (costMillis > 0)
      await this.bump(adKeys.stat('spend', clock.id, clock.day, placement), costMillis);
    await this.bump(adKeys.frequency(viewerKey, clock.id, clock.day), 1);
    await this.dirty(clock, placement);
  }

  /** A valid click, and the spend it cost (already clipped to the budget). */
  async click(
    clock: CampaignClock,
    placement: AdPlacement,
    viewerKey: string,
    costMillis: number,
  ): Promise<void> {
    await this.bump(adKeys.clicksDay(clock.id, clock.day), 1);
    await this.bump(adKeys.stat('clk', clock.id, clock.day, placement), 1);
    await this.bump(adKeys.viewerClicks(viewerKey, clock.id, clock.day), 1);
    if (costMillis > 0)
      await this.bump(adKeys.stat('spend', clock.id, clock.day, placement), costMillis);
    await this.dirty(clock, placement);
  }

  async invalidClick(clock: CampaignClock, placement: AdPlacement): Promise<void> {
    await this.bump(adKeys.stat('inv', clock.id, clock.day, placement), 1);
    await this.dirty(clock, placement);
  }

  async attributed(
    kind: 'lead' | 'conversion',
    clock: CampaignClock,
    placement: AdPlacement,
  ): Promise<void> {
    await this.bump(
      adKeys.stat(kind === 'lead' ? 'lead' : 'conv', clock.id, clock.day, placement),
      1,
    );
    await this.dirty(clock, placement);
  }

  private async bump(key: string, by: number): Promise<void> {
    await (by === 1 ? this.redis.incr(key) : this.redis.incrby(key, by));
    await this.redis.expire(key, DAY_COUNTER_TTL_SECONDS);
  }

  private async dirty(clock: CampaignClock, placement: AdPlacement): Promise<void> {
    await this.redis.sadd(adKeys.dirty(), dirtyMember(clock.id, clock.day, placement));
  }
}
