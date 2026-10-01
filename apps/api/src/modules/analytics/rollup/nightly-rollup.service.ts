/* oxlint-disable no-await-in-loop -- days, then sources, one at a time: a
   nightly pass that queried every module's tables at once for three days would
   be the heaviest thing on the database at 02:30, for no gain. */
/**
 * The nightly pass (P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`).
 *
 * For each of the last `analytics.recompute_days` UTC days, oldest first:
 *
 * 1. **The event stream** — every hour re-read (late rows included) and the
 *    day written as their sum (`StreamRollupService.rollDay`).
 * 2. **Active accounts** — DAU, WAU and MAU as of the end of the day from the
 *    HyperLogLogs (`ActiveUsersService`).
 * 3. **Every owning module** — each catalogued contributor source asked for the
 *    day through `AnalyticsSourceRegistry`, its answer validated against the
 *    catalogue and written in place of what it wrote before — with the
 *    organizations' facts derived from the businesses' (P101b,
 *    `AnalyticsParentSubjects`).
 *
 * Each step's failure is recorded on `analytics_rollup_runs` and the pass goes
 * on — one module's outage is that module's stale day, not everybody's. A
 * catalogued source nobody registered in this process is recorded as failed
 * rather than skipped, so a composition root that forgot a module shows up on
 * the console instead of as a row of zeros.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  ANALYTICS_SOURCES,
  analyticsFactsOf,
  utcDayOf,
  type AnalyticsFactDraft,
  type AnalyticsSourceName,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ActiveUsersService } from '../active-users.service.js';
import { AnalyticsParentSubjects } from '../sources/parent-subjects.service.js';
import { AnalyticsFactStore } from '../facts/analytics-fact.store.js';
import {
  AnalyticsSourceRegistry,
  validateSourceFacts,
  type AnalyticsContributorName,
} from '../sources/analytics-source.registry.js';
import { StreamRollupService } from './stream-rollup.service.js';

const DAY_MS = 86_400_000;

/** The contributor sources the catalogue names, in catalogue order. */
export const CONTRIBUTOR_SOURCES = ANALYTICS_SOURCES.filter(
  (source): source is AnalyticsContributorName => source !== 'events' && source !== 'active_users',
);

export interface DayOutcome {
  readonly day: string;
  readonly ok: AnalyticsSourceName[];
  readonly failed: AnalyticsSourceName[];
}

/** Midnight UTC of the day an instant falls in. */
export function utcMidnight(instant: Date): Date {
  return new Date(`${utcDayOf(instant)}T00:00:00.000Z`);
}

@Injectable()
export class NightlyRollupService {
  private readonly logger = new Logger(NightlyRollupService.name);

  constructor(
    private readonly store: AnalyticsFactStore,
    private readonly stream: StreamRollupService,
    private readonly activeUsers: ActiveUsersService,
    private readonly registry: AnalyticsSourceRegistry,
    private readonly config: ConfigStore,
    private readonly parents: AnalyticsParentSubjects,
  ) {}

  /** Recompute the last `analytics.recompute_days` days, ending yesterday. */
  async runRecent(now: Date = new Date()): Promise<DayOutcome[]> {
    const days = await this.config.get('analytics.recompute_days');
    const today = utcMidnight(now).getTime();
    const outcomes: DayOutcome[] = [];
    for (let back = days; back >= 1; back -= 1) {
      outcomes.push(await this.runDay(new Date(today - back * DAY_MS), now));
    }
    return outcomes;
  }

  /** Every source for one UTC day. Never throws; failures are rows. */
  async runDay(dayStart: Date, now: Date = new Date()): Promise<DayOutcome> {
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);
    const day = utcDayOf(dayStart);
    const ok: AnalyticsSourceName[] = [];
    const failed: AnalyticsSourceName[] = [];

    try {
      await this.stream.rollDay(dayStart, now);
      ok.push('events');
    } catch (error) {
      failed.push('events');
      this.logger.error(`event stream for ${day}: ${messageOf(error)}`);
    }

    if (await this.writeSource('active_users', dayStart, now, () => this.activeFacts(day))) {
      ok.push('active_users');
    } else {
      failed.push('active_users');
    }

    for (const name of CONTRIBUTOR_SOURCES) {
      const contributor = this.registry.get(name);
      const written = await this.writeSource(name, dayStart, now, async () => {
        if (contributor === undefined) {
          throw new Error(`no "${name}" analytics source is registered in this process`);
        }
        return contributor.factsFor(dayStart, dayEnd);
      });
      (written ? ok : failed).push(name);
    }

    this.logger.log(
      `analytics for ${day}: ${ok.length} sources written` +
        (failed.length === 0 ? '' : `, failed: ${failed.join(', ')}`),
    );
    return { day, ok, failed };
  }

  private async writeSource(
    source: AnalyticsSourceName,
    dayStart: Date,
    now: Date,
    compute: () => Promise<readonly AnalyticsFactDraft[]>,
  ): Promise<boolean> {
    const bucket = { grain: 'day', bucketStart: dayStart, source } as const;
    try {
      const { valid, rejected } = validateSourceFacts(source, await compute());
      if (rejected.length > 0) {
        this.logger.warn(
          `${source} answered ${rejected.length} facts it may not write, dropped: ` +
            [...new Set(rejected)].slice(0, 5).join('; '),
        );
      }
      const dayEnd = new Date(dayStart.getTime() + DAY_MS);
      await this.store.replace(bucket, await this.parents.expand(valid, dayStart, dayEnd), now);
      return true;
    } catch (error) {
      this.logger.error(`${source} for ${utcDayOf(dayStart)}: ${messageOf(error)}`);
      try {
        await this.store.recordFailure(bucket, messageOf(error), now);
      } catch (recordError) {
        this.logger.error(`could not record that failure: ${messageOf(recordError)}`);
      }
      return false;
    }
  }

  private async activeFacts(day: string): Promise<AnalyticsFactDraft[]> {
    const counts = await this.activeUsers.countsFor(day);
    return [
      ...analyticsFactsOf('users.dau', [{ value: counts.dau }]),
      ...analyticsFactsOf('users.wau', [{ value: counts.wau }]),
      ...analyticsFactsOf('users.mau', [{ value: counts.mau }]),
    ];
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
