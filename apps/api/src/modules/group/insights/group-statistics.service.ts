/* oxlint-disable no-await-in-loop -- the nightly pass refreshes one group at a
   time: one group's failure must be its own log line, not a rejected batch. */
/**
 * §10's "Group statistics" — the read model (`GRP-4`; P50 · TASK-050).
 *
 * | figure | from |
 * |---|---|
 * | members active, joined and left in 30 days | `group_members` (this module) |
 * | discussions, replies | `group_discussions`, `group_discussion_replies` (this module) |
 * | events upcoming, past, cancelled | `GroupSignalRegistry` → `modules/event` |
 * | attendance | `GroupSignalRegistry` → `modules/rsvp` |
 * | rating, review count | `REVIEW_AGGREGATE_LOOKUP` — the group's own, threshold applied |
 *
 * **Recomputed, never incremented** (`group.statistics_cron` for every group),
 * and **refreshed on read** when the stored row is older than
 * `group.statistics_max_age_minutes`, so an organizer checking after a busy
 * evening sees the evening. A signal source that throws aborts that group's
 * refresh: the read then serves the stored row if there is one, and refuses
 * rather than inventing zeros if there is not.
 *
 * Nothing here is about a named person, so no cohort threshold applies — the
 * contrast with RSVP insights, which describe attendees.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { GroupStatistics } from '@jeiger/contracts';

import {
  REVIEW_AGGREGATE_LOOKUP,
  type ReviewAggregateLookup,
} from '../../content/reviews/review-aggregate.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { DiscussionStore } from '../discussions/discussion.store.js';
import type { GroupStatisticsRow } from '../entities/group-discussion.entity.js';
import { GroupStore } from '../group.store.js';
import { GroupSignalRegistry } from '../signals/group-signal.registry.js';
import { GroupInsightsStore } from './group-insights.store.js';

const THIRTY_DAYS_MS = 30 * 86_400_000;
const SCAN_BATCH = 200;

export class StatisticsUnavailableError extends Error {
  constructor(groupId: string, cause: unknown) {
    super(`The statistics for group ${groupId} could not be computed.`, { cause });
    this.name = 'StatisticsUnavailableError';
  }
}

@Injectable()
export class GroupStatisticsService {
  private readonly logger = new Logger(GroupStatisticsService.name);

  constructor(
    private readonly insights: GroupInsightsStore,
    private readonly discussions: DiscussionStore,
    private readonly groups: GroupStore,
    private readonly signals: GroupSignalRegistry,
    private readonly config: ConfigStore,
    @Inject(REVIEW_AGGREGATE_LOOKUP) private readonly reviews: ReviewAggregateLookup,
  ) {}

  /** The statistics for a group whose caller the route already authorised. */
  async statisticsFor(groupId: string, now: Date = new Date()): Promise<GroupStatistics> {
    const stored = await this.insights.statisticsFor(groupId);
    const maxAgeMinutes = await this.config.get('group.statistics_max_age_minutes');
    const fresh =
      stored !== undefined && now.getTime() - stored.computedAt.getTime() <= maxAgeMinutes * 60_000;
    if (fresh) return toView(stored);

    try {
      return toView(await this.refresh(groupId, now));
    } catch (error) {
      if (stored !== undefined) {
        this.logger.warn(`serving stale statistics for ${groupId}: ${messageOf(error)}`);
        return toView(stored);
      }
      throw new StatisticsUnavailableError(groupId, error);
    }
  }

  /** Rebuild one group's row. Rejects if any source cannot answer. */
  async refresh(groupId: string, now: Date = new Date()): Promise<GroupStatisticsRow> {
    const since = new Date(now.getTime() - THIRTY_DAYS_MS);
    const [members, counts, signals, aggregate] = await Promise.all([
      this.insights.memberFigures(groupId, since),
      this.discussions.countsFor(groupId),
      this.signals.groupSignals(groupId, now),
      this.reviews.aggregateFor('group', groupId),
    ]);
    const row: GroupStatisticsRow = {
      groupId,
      membersActive: members.active,
      membersJoined30d: members.joined,
      membersLeft30d: members.left,
      discussions: counts.discussions,
      discussionReplies: counts.replies,
      eventsUpcoming: signals.eventsUpcoming,
      eventsPast: signals.eventsPast,
      eventsCancelled: signals.eventsCancelled,
      attendance: signals.attendance,
      rating: aggregate.displayed ? aggregate.rating : null,
      reviewCount: aggregate.reviewCount,
      computedAt: now,
    };
    await this.insights.saveStatistics(row);
    return row;
  }

  /** The nightly pass over every group. Returns how many refreshed and how many failed. */
  async refreshAll(now: Date = new Date()): Promise<{ refreshed: number; failed: number }> {
    let cursor: string | null = null;
    let refreshed = 0;
    let failed = 0;
    for (;;) {
      const ids = await this.groups.scanIds(cursor, SCAN_BATCH);
      if (ids.length === 0) break;
      for (const id of ids) {
        try {
          await this.refresh(id, now);
          refreshed += 1;
        } catch (error) {
          failed += 1;
          this.logger.error(`could not refresh statistics for group ${id}: ${messageOf(error)}`);
        }
      }
      cursor = ids.at(-1) ?? null;
      if (ids.length < SCAN_BATCH) break;
    }
    return { refreshed, failed };
  }
}

function toView(row: GroupStatisticsRow): GroupStatistics {
  return {
    groupId: row.groupId,
    membersActive: row.membersActive,
    membersJoinedLast30Days: row.membersJoined30d,
    membersLeftLast30Days: row.membersLeft30d,
    discussions: row.discussions,
    discussionReplies: row.discussionReplies,
    eventsUpcoming: row.eventsUpcoming,
    eventsPast: row.eventsPast,
    eventsCancelled: row.eventsCancelled,
    attendance: row.attendance,
    rating: row.rating,
    reviewCount: row.reviewCount,
    computedAt: row.computedAt.toISOString(),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
