/**
 * The event module's answers to `GroupSignalRegistry` (`GRP-4`; P50 · TASK-050):
 * a group's upcoming, past and cancelled events for §10's statistics, and an
 * organizer's held and cancelled events and event ratings for the quality score.
 *
 * - **Held** is a published or archived event that has **ended** inside the
 *   window (`starts_at + duration` between `since` and `now`). A draft was not
 *   held, and neither was one still to come.
 * - **Cancelled** is a cancelled event whose cancellation fell inside the window.
 * - **Ratings** are the event aggregates `REVIEW_AGGREGATE_LOOKUP` answers with
 *   the display threshold applied — an event below
 *   `review.min_reviews_for_display` contributes nothing, which is the rule the
 *   public page follows too. Each is a fraction of `review.rating_scale_max`
 *   weighted by its review count.
 *
 * It reads `events`, this module's own table. A throw aborts the refresh (see
 * the registry).
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { OrganizerSignals } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  REVIEW_AGGREGATE_LOOKUP,
  type ReviewAggregateLookup,
} from '../../content/reviews/review-aggregate.port.js';
import {
  GroupSignalRegistry,
  type GroupSignalContributor,
  type GroupSignals,
} from '../../group/signals/group-signal.registry.js';

/** `starts_at + duration`, the instant an event ends. */
const ENDS_AT = `e.starts_at + make_interval(mins => COALESCE(e.duration_min, 0))`;

@Injectable()
export class EventGroupSignalContributor implements GroupSignalContributor, OnModuleInit {
  readonly name = 'event';

  constructor(
    private readonly registry: GroupSignalRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigStore,
    @Inject(REVIEW_AGGREGATE_LOOKUP) private readonly aggregates: ReviewAggregateLookup,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async groupSignals(groupId: string, now: Date): Promise<Partial<GroupSignals>> {
    const rows: { upcoming: number; past: number; cancelled: number }[] =
      await this.dataSource.query(
        `SELECT count(*) FILTER (WHERE e.status = 'published' AND e.starts_at > $2)::int AS upcoming,
                count(*) FILTER (WHERE e.status IN ('published', 'archived')
                                   AND e.starts_at IS NOT NULL AND ${ENDS_AT} <= $2)::int AS past,
                count(*) FILTER (WHERE e.status = 'cancelled')::int AS cancelled
           FROM events e
          WHERE e.group_id = $1`,
        [groupId, now],
      );
    const row = rows[0];
    return {
      eventsUpcoming: row?.upcoming ?? 0,
      eventsPast: row?.past ?? 0,
      eventsCancelled: row?.cancelled ?? 0,
    };
  }

  async organizerSignals(
    userId: string,
    since: Date,
    now: Date,
  ): Promise<Partial<OrganizerSignals>> {
    const held: { id: string }[] = await this.dataSource.query(
      `SELECT e.id FROM events e
        WHERE e.organizer_user_id = $1
          AND e.status IN ('published', 'archived')
          AND e.starts_at IS NOT NULL
          AND ${ENDS_AT} > $2 AND ${ENDS_AT} <= $3`,
      [userId, since, now],
    );
    const cancelled: { count: number }[] = await this.dataSource.query(
      `SELECT count(*)::int AS count FROM events e
        WHERE e.organizer_user_id = $1 AND e.status = 'cancelled'
          AND e.cancelled_at > $2 AND e.cancelled_at <= $3`,
      [userId, since, now],
    );

    let ratingFractionSum = 0;
    let ratingCount = 0;
    if (held.length > 0) {
      const scaleMax = await this.config.get('review.rating_scale_max');
      const aggregates = await this.aggregates.aggregatesFor(
        'event',
        held.map((row) => row.id),
      );
      for (const aggregate of aggregates.values()) {
        if (!aggregate.displayed || aggregate.rating === null) continue;
        ratingFractionSum += (aggregate.rating / scaleMax) * aggregate.reviewCount;
        ratingCount += aggregate.reviewCount;
      }
    }

    return {
      eventsHeld: held.length,
      eventsCancelled: cancelled[0]?.count ?? 0,
      ratingFractionSum,
      ratingCount,
    };
  }

  async organizerIds(): Promise<readonly string[]> {
    const rows: { organizer_user_id: string }[] = await this.dataSource.query(
      `SELECT DISTINCT organizer_user_id FROM events
        WHERE organizer_user_id IS NOT NULL AND status <> 'draft'`,
    );
    return rows.map((row) => row.organizer_user_id);
  }
}
