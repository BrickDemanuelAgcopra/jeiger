/**
 * Repeating events (`EVT-8`; feature map §11 "Recurring: daily/weekly/monthly/custom;
 * edit one vs series; cancel occurrence/series; max repeats"; ADR-057).
 *
 * ## An occurrence is an event
 *
 * A series is a rule (`event_series`) plus the events it has produced. Each
 * occurrence is a real `events` row — its own page, RSVPs, reminders, venue
 * booking, calendar entry and index document — so nothing downstream learns
 * what a series is. Occurrences are **materialised** up to
 * `event.recurrence_horizon_days` ahead: when the series is published, and every
 * night by `SeriesMaterialiseProcessor` as the window moves forward.
 *
 * ## Lifecycle
 *
 * 1. **Set the rule** on a draft (`PUT /events/:id/recurrence`, `@Requires('event.recurring')`).
 *    The draft becomes occurrence one, its start the rule's `DTSTART`. Its kind
 *    may not be a cost-share kind (q269), it needs a start and a zone, the rule
 *    must repeat at least once, and a `COUNT` above
 *    `event.recurrence_max_occurrences` is refused — a rule with no end stops there.
 * 2. **Publish** the draft as any event (one `events.per_month`, q271). The series
 *    becomes `active` and the window is materialised at once.
 * 3. **Materialise** (`materialise`) copies the latest occurrence that was not
 *    edited on its own onto each new date — so a series-wide edit reaches dates
 *    that do not exist yet — and becomes `ended` once the rule has nothing left.
 * 4. **Edit the series** (`PATCH /events/:id?scope=series`) applies the patch
 *    through `EventService.update` to every occurrence not yet started and not
 *    detached. The start and the zone are not series-wide fields (q272).
 * 5. **Cancel the series** (`POST /events/:id/cancel`, `scope: 'series'`) stops the
 *    rule and cancels every occurrence still cancellable; one inside
 *    `event.cancel_cutoff_minutes` stays, and the answer says so (q273).
 *
 * Every step that looks at which occurrences exist holds the series row
 * `FOR UPDATE`, and `events_series_occurrence_unique` backs it: a date is
 * created once however many runs race.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  NON_RECURRING_EVENT_TYPES,
  SERIES_EDIT_FORBIDDEN_FIELDS,
  toRruleString,
  type EventSeriesStatus,
  type RecurrenceRuleWrite,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import { TopicService } from '../../taxonomy/topics/topic.service.js';
import { EventAccess } from '../access/event-access.service.js';
import type { EventSeriesRow } from '../entities/event-calendar.entity.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import {
  EVENT_AUDIT_ACTIONS,
  EVENT_ENTITY_TYPES,
  SERIES_MATERIALISE_BATCH,
  SERIES_PREVIEW_OCCURRENCES,
} from '../event.constants.js';
import { EventEvents } from '../event.events.js';
import { EventStore } from '../event.store.js';
import { isNetworkEvent } from '../network/network-event-rules.js';
import { EventConfigContext } from '../lifecycle/event-config-context.js';
import {
  EventService,
  type EventActor,
  type UpdateEventInput,
} from '../lifecycle/event.service.js';
import {
  countOf,
  expandOccurrences,
  normaliseRrule,
  RecurrenceRuleError,
  untilOf,
} from './recurrence-engine.js';
import { EventSeriesStore } from './event-series.store.js';
import { EventVenueSetupService } from '../venue-setup/event-venue-setup.service.js';

const MS_PER_DAY = 86_400_000;

export interface SeriesOccurrenceView {
  readonly eventId: string;
  readonly occurrenceStartsAt: Date;
  readonly startsAt: Date | null;
  readonly status: EventRow['status'];
  readonly detached: boolean;
}

export interface SeriesView {
  readonly id: string;
  readonly rrule: string;
  readonly timezone: string;
  readonly status: EventSeriesStatus;
  readonly firstStartsAt: Date;
  readonly maxOccurrences: number;
  readonly materialisedThrough: Date | null;
  readonly occurrences: readonly SeriesOccurrenceView[];
  /** The next dates the rule produces, for a draft series that has none yet. */
  readonly preview: readonly Date[];
}

export interface SeriesCancelResult {
  readonly cancelled: readonly string[];
  /** Occurrences inside the cancellation cutoff, left as they were. */
  readonly kept: readonly string[];
}

@Injectable()
export class EventSeriesService {
  private readonly logger = new Logger(EventSeriesService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: EventStore,
    private readonly seriesStore: EventSeriesStore,
    private readonly access: EventAccess,
    private readonly events: EventService,
    private readonly config: ConfigStore,
    private readonly contexts: EventConfigContext,
    private readonly audit: AuditService,
    private readonly publisher: EventEvents,
    private readonly topics: TopicService,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
    /** TASK-243m: copies each date's venue set-up. Absent in hand-built services. */
    @Optional() private readonly setups?: EventVenueSetupService,
  ) {}

  /*
   * ----------------------------------------------------------------- the rule
   */

  /** Step 1: make a draft the first occurrence of a series, or change a draft series' rule. */
  async setRule(
    actor: EventActor,
    eventId: string,
    rule: RecurrenceRuleWrite,
  ): Promise<SeriesView> {
    const event = await this.access.loadEditable(actor.userId, eventId);
    if (event.status !== 'draft') {
      throw new EventRejectedError(
        'illegal_transition',
        'A recurrence rule is set on a draft. To change a published series, cancel it and copy an occurrence.',
      );
    }
    if ((NON_RECURRING_EVENT_TYPES as readonly string[]).includes(event.type)) {
      throw new EventRejectedError('invalid', `A ${event.type} event does not repeat.`, {
        field: 'type',
      });
    }
    if (event.startsAt === null || event.timezone === null) {
      throw new EventRejectedError(
        'incomplete',
        'A repeating event needs a start and a time zone first.',
        { missing: [event.startsAt === null ? 'startsAt' : 'timezone'] },
      );
    }

    const rrule = this.normalise(toRruleString(rule));
    const context = await this.contexts.forLocation(event.locationId);
    const cap = await this.config.get('event.recurrence_max_occurrences', context);
    const count = countOf(rrule);
    if (count !== undefined && count > cap) {
      throw new EventRejectedError('too_many', `A series may repeat at most ${cap} times.`, {
        field: 'count',
        max: cap,
      });
    }
    const until = untilOf(rrule);
    if (until !== undefined && until.getTime() <= event.startsAt.getTime()) {
      throw new EventRejectedError('invalid', 'A series ends after its first occurrence.', {
        field: 'until',
      });
    }
    const maxOccurrences = Math.min(count ?? cap, cap);
    const preview = expandOccurrences({
      rrule,
      firstStart: event.startsAt,
      timezone: event.timezone,
      through: new Date(8_640_000_000_000_000),
      maxOccurrences: Math.min(maxOccurrences, 2),
    });
    if (preview.occurrences.length < 2) {
      throw new EventRejectedError('invalid', 'That rule never repeats the event.', {
        field: 'rrule',
      });
    }

    const startsAt = event.startsAt;
    const timezone = event.timezone;
    const series = await this.dataSource.transaction(async (manager) => {
      const existing =
        event.seriesId === null
          ? undefined
          : await this.seriesStore.findForUpdate(event.seriesId, manager);
      let row: EventSeriesRow;
      if (existing === undefined) {
        row = await this.seriesStore.insert(
          {
            organizerUserId: event.organizerUserId,
            rrule,
            timezone,
            firstStartsAt: startsAt,
            maxOccurrences,
            createdBy: actor.userId,
          },
          manager,
        );
        await this.store.update(
          eventId,
          { seriesId: row.id, occurrenceStartsAt: startsAt },
          manager,
        );
      } else {
        await this.seriesStore.update(
          existing.id,
          { rrule, timezone, firstStartsAt: startsAt, maxOccurrences },
          manager,
        );
        row = { ...existing, rrule, timezone, firstStartsAt: startsAt, maxOccurrences };
      }
      await this.recordSeries(manager, actor.userId, EVENT_AUDIT_ACTIONS.recurrenceSet, row, {
        eventId,
      });
      return row;
    });
    return this.view(series);
  }

  /** Turn a draft series back into a single draft event. */
  async clearRule(actor: EventActor, eventId: string): Promise<void> {
    const event = await this.access.loadEditable(actor.userId, eventId);
    if (event.seriesId === null) return;
    if (event.status !== 'draft') {
      throw new EventRejectedError(
        'illegal_transition',
        'A published series is cancelled, not turned back into one event.',
      );
    }
    const seriesId = event.seriesId;
    await this.dataSource.transaction(async (manager) => {
      const series = await this.seriesStore.findForUpdate(seriesId, manager);
      await this.store.update(eventId, { seriesId: null, occurrenceStartsAt: null }, manager);
      await this.seriesStore.delete(seriesId, manager);
      if (series !== undefined) {
        await this.recordSeries(
          manager,
          actor.userId,
          EVENT_AUDIT_ACTIONS.recurrenceClear,
          series,
          {
            eventId,
          },
        );
      }
    });
  }

  /** The series an event belongs to, as a viewer who may see the event sees it. */
  async viewFor(viewerId: string | null, eventId: string): Promise<SeriesView> {
    const event = await this.access.loadVisible(viewerId, eventId);
    if (event.seriesId === null) {
      throw new EventRejectedError('not_found', 'This event does not repeat.');
    }
    const series = await this.seriesStore.findById(event.seriesId);
    if (series === undefined)
      throw new EventRejectedError('not_found', 'This event does not repeat.');
    const canEdit = viewerId !== null && (await this.access.canEdit(viewerId, event));
    return this.view(series, canEdit);
  }

  /*
   * ----------------------------------------------------------- publish & grow
   */

  /**
   * Step 2, after `EventService.publish` committed. A failure here is logged and
   * left to the nightly run: the first occurrence is published either way.
   */
  async afterPublish(event: EventRow, now: Date = new Date()): Promise<void> {
    if (event.seriesId === null) return;
    try {
      await this.dataSource.transaction(async (manager) => {
        const series = await this.seriesStore.findForUpdate(event.seriesId as string, manager);
        if (series?.status !== 'draft') return;
        await this.seriesStore.update(series.id, { status: 'active' }, manager);
      });
      await this.materialise(event.seriesId, now);
    } catch (error) {
      this.logger.error(
        `series ${event.seriesId} could not be started after publishing ${event.id}; the nightly run retries: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * Step 3: create every occurrence the rule produces up to the horizon that does
   * not exist yet. Idempotent. Answers the ids it created.
   */
  async materialise(seriesId: string, now: Date = new Date()): Promise<string[]> {
    const created: { id: string; sourceId: string; groupId: string | null }[] = [];
    const topicCopies: { id: string; sourceId: string }[] = [];

    await this.dataSource.transaction(async (manager) => {
      const series = await this.seriesStore.findForUpdate(seriesId, manager);
      if (series?.status !== 'active') return;

      const occurrences = await this.seriesStore.occurrencesOf(seriesId, manager);
      const source = copySourceOf(occurrences);
      if (source === undefined) {
        this.logger.warn(`series ${seriesId} has no occurrence to copy; nothing created`);
        return;
      }
      if (source.groupId !== null) {
        const group = await this.groups.contextFor(source.groupId);
        if (group?.status !== 'approved') {
          this.logger.warn(`series ${seriesId}'s group is not approved; nothing created`);
          return;
        }
      }

      const context = await this.contexts.forLocation(source.locationId);
      const horizonDays = await this.config.get('event.recurrence_horizon_days', context);
      const through = new Date(now.getTime() + horizonDays * MS_PER_DAY);
      const expansion = expandOccurrences({
        rrule: series.rrule,
        firstStart: series.firstStartsAt,
        timezone: series.timezone,
        through,
        maxOccurrences: series.maxOccurrences,
      });

      const existing = new Set(occurrences.map((row) => row.occurrenceStartsAt?.getTime()));
      const [themes, quantities, hosts, themeVariants] = await Promise.all([
        this.store.themesFor(source.id, manager),
        this.store.themeQuantitiesFor(source.id, manager),
        this.store.hostsFor(source.id, manager),
        // TASK-294: each occurrence names the same combinations as its source.
        this.store.themeVariantsFor(source.id, manager),
      ]);

      for (const occurrence of expansion.occurrences) {
        // A date already made (in any status, cancelled included) or already past is left alone.
        if (existing.has(occurrence.startsAt.getTime())) continue;
        if (occurrence.startsAt.getTime() <= now.getTime()) continue;

        // oxlint-disable-next-line no-await-in-loop -- one transaction, rows in rule order
        const row = await this.store.insert(
          occurrenceCopy(source, occurrence.startsAt, series.id, now),
          manager,
        );
        // oxlint-disable-next-line no-await-in-loop
        await this.store.replaceThemes(row.id, themes, manager, quantities);
        for (const [productId, variant] of themeVariants) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
          await this.store.setThemeVariant(row.id, productId, variant, manager);
        }
        // oxlint-disable-next-line no-await-in-loop
        await this.store.replaceHosts(
          row.id,
          hosts.map((host) => ({ userId: host.userId, name: host.name, role: host.role })),
          manager,
        );
        created.push({ id: row.id, sourceId: source.id, groupId: row.groupId });
        topicCopies.push({ id: row.id, sourceId: source.id });
      }

      const status: EventSeriesStatus = expansion.exhausted ? 'ended' : 'active';
      await this.seriesStore.update(series.id, { materialisedThrough: through, status }, manager);
      if (created.length > 0) {
        await this.recordSeries(manager, null, EVENT_AUDIT_ACTIONS.occurrencesCreate, series, {
          eventIds: created.map((entry) => entry.id),
        });
      }
    });

    // After commit: topics open their own transaction, and a domain event must
    // never announce a row that rolled back.
    const [firstCopy] = topicCopies;
    if (firstCopy !== undefined) {
      // Every copy in one run has the same source.
      // A topic failure must not stop the dates being announced below.
      const topicIds = await this.topics
        .assignedTo('event', firstCopy.sourceId)
        .then((topics) => topics.map((topic) => topic.id))
        .catch(() => [] as string[]);
      if (topicIds.length > 0) {
        await Promise.all(
          topicCopies.map(async (copy) =>
            this.topics.assign('event', copy.id, topicIds).catch((error: unknown) => {
              this.logger.warn(
                `occurrence ${copy.id} kept no topics: ` +
                  (error instanceof Error ? error.message : 'unknown error'),
              );
            }),
          ),
        );
      }
    }
    /*
     * TASK-243m: the venue set-up (the type and the organizer's answers, TASK-240)
     * travels with each copy, so every date can be booked as the first was — a
     * league books each week of its series. After commit and never fatal: a date
     * without one is booked by request, as before.
     */
    if (this.setups !== undefined && created.length > 0) {
      try {
        await this.setups.copy(
          created[0]?.sourceId ?? '',
          created.map((entry) => entry.id),
        );
      } catch (error) {
        this.logger.warn(
          `series ${seriesId}: the venue set-up was not copied to its new dates: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }
    for (const entry of created) {
      // oxlint-disable-next-line no-await-in-loop -- each publish is one XADD
      await this.publisher.published({
        eventId: entry.id,
        actorId: null,
        groupId: entry.groupId,
        seriesId,
        copiedFromEventId: entry.sourceId,
      });
    }
    return created.map((entry) => entry.id);
  }

  /** The nightly job: every active series whose window is behind. Answers how many were run. */
  async materialiseDue(now: Date = new Date()): Promise<number> {
    const ids = await this.seriesStore.dueForMaterialisation(
      new Date(now.getTime() + MS_PER_DAY),
      SERIES_MATERIALISE_BATCH,
    );
    let run = 0;
    for (const id of ids) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one series at a time keeps the locks short
        await this.materialise(id, now);
        run += 1;
      } catch (error) {
        // One broken series must not stop every other series' dates.
        this.logger.error(
          `series ${id} could not be materialised: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }
    return run;
  }

  /*
   * --------------------------------------------------------- series-wide moves
   */

  /** Step 4. Answers the event the caller named, as it now stands. */
  async updateSeries(
    actor: EventActor,
    eventId: string,
    patch: UpdateEventInput,
    now: Date = new Date(),
  ): Promise<EventRow> {
    const event = await this.access.loadEditable(actor.userId, eventId);
    if (event.seriesId === null) {
      throw new EventRejectedError('invalid', 'This event does not repeat; edit it on its own.', {
        field: 'scope',
      });
    }
    const forbidden = SERIES_EDIT_FORBIDDEN_FIELDS.filter((field) => patch[field] !== undefined);
    if (forbidden.length > 0) {
      throw new EventRejectedError(
        'invalid',
        'The start and time zone are the rule’s. Move one occurrence, or cancel the series and start another.',
        { field: forbidden[0] },
      );
    }

    const targets = (await this.seriesStore.occurrencesOf(event.seriesId)).filter(
      (row) =>
        row.id === eventId ||
        (!row.seriesDetached &&
          (row.status === 'draft' || row.status === 'published') &&
          (row.startsAt === null || row.startsAt.getTime() > now.getTime())),
    );

    let answer: EventRow = event;
    for (const target of targets) {
      // Sequential and through the one write path, so each occurrence gets the
      // same checks, audit row and `event.updated` a single edit would. The
      // first refusal stops the rest: occurrences before it are edited, and the
      // error names what stopped it.
      // oxlint-disable-next-line no-await-in-loop
      const saved = await this.events.update(actor, target.id, patch, { fromSeries: true });
      if (saved.id === eventId) answer = saved;
    }
    return answer;
  }

  /** Step 5. */
  async cancelSeries(
    userId: string,
    eventId: string,
    reason: string,
    now: Date = new Date(),
  ): Promise<SeriesCancelResult> {
    const event = await this.access.loadEditable(userId, eventId);
    if (event.seriesId === null) {
      throw new EventRejectedError('invalid', 'This event does not repeat; cancel it on its own.', {
        field: 'scope',
      });
    }
    if (reason.trim().length === 0) {
      throw new EventRejectedError('invalid', 'A cancellation needs a reason attendees can read.');
    }
    const seriesId = event.seriesId;

    await this.dataSource.transaction(async (manager) => {
      const series = await this.seriesStore.findForUpdate(seriesId, manager);
      if (series === undefined)
        throw new EventRejectedError('not_found', 'This event does not repeat.');
      if (series.status === 'draft') {
        throw new EventRejectedError(
          'illegal_transition',
          'A draft series is deleted, not cancelled.',
        );
      }
      if (series.status === 'cancelled') return;
      await this.seriesStore.update(
        seriesId,
        { status: 'cancelled', cancelledAt: now, cancelledBy: userId, cancelReason: reason.trim() },
        manager,
      );
      await this.recordSeries(manager, userId, EVENT_AUDIT_ACTIONS.seriesCancel, series, {
        status: 'cancelled',
      });
    });

    const cancelled: string[] = [];
    const kept: string[] = [];
    const upcoming = (await this.seriesStore.occurrencesOf(seriesId)).filter(
      (row) =>
        row.status === 'published' &&
        row.startsAt !== null &&
        row.startsAt.getTime() > now.getTime(),
    );
    for (const row of upcoming) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- through the one cancel path, one at a time
        await this.events.cancel(userId, row.id, reason);
        cancelled.push(row.id);
      } catch (error) {
        if (error instanceof EventRejectedError && error.reason === 'not_cancellable') {
          kept.push(row.id);
          continue;
        }
        throw error;
      }
    }
    return { cancelled, kept };
  }

  /*
   * ----------------------------------------------------------------- internal
   */

  private normalise(rrule: string): string {
    try {
      return normaliseRrule(rrule);
    } catch (error) {
      if (error instanceof RecurrenceRuleError) {
        throw new EventRejectedError('invalid', error.message, { field: 'rrule' });
      }
      throw error;
    }
  }

  private async view(series: EventSeriesRow, canEdit = true): Promise<SeriesView> {
    const occurrences = (await this.seriesStore.occurrencesOf(series.id)).filter(
      // Somebody who may not change the series does not see its unpublished dates.
      (row) => canEdit || row.status !== 'draft',
    );
    const preview =
      series.status === 'draft'
        ? expandOccurrences({
            rrule: series.rrule,
            firstStart: series.firstStartsAt,
            timezone: series.timezone,
            through: new Date(8_640_000_000_000_000),
            maxOccurrences: Math.min(series.maxOccurrences, SERIES_PREVIEW_OCCURRENCES),
          }).occurrences.map((occurrence) => occurrence.startsAt)
        : [];
    return {
      id: series.id,
      rrule: series.rrule,
      timezone: series.timezone,
      status: series.status,
      firstStartsAt: series.firstStartsAt,
      maxOccurrences: series.maxOccurrences,
      materialisedThrough: series.materialisedThrough,
      occurrences: occurrences.map((row) => ({
        eventId: row.id,
        occurrenceStartsAt: row.occurrenceStartsAt as Date,
        startsAt: row.startsAt,
        status: row.status,
        detached: row.seriesDetached,
      })),
      preview,
    };
  }

  private async recordSeries(
    manager: EntityManager,
    actorId: string | null,
    action: string,
    series: EventSeriesRow,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: EVENT_ENTITY_TYPES.series,
        entityId: series.id,
        before: null,
        after: {
          rrule: series.rrule,
          timezone: series.timezone,
          firstStartsAt: series.firstStartsAt.toISOString(),
          maxOccurrences: series.maxOccurrences,
          ...extra,
        },
      },
      manager,
    );
  }
}

/**
 * The occurrence new dates are copied from: the latest one not edited on its own,
 * so a series-wide edit reaches dates that do not exist yet; the latest of all
 * when every one was edited. Cancelled occurrences are not copied from.
 */
export function copySourceOf(occurrences: readonly EventRow[]): EventRow | undefined {
  const live = occurrences.filter((row) => row.status === 'published' || row.status === 'archived');
  const ordered = live.toSorted(
    (a, b) => (b.occurrenceStartsAt?.getTime() ?? 0) - (a.occurrenceStartsAt?.getTime() ?? 0),
  );
  return ordered.find((row) => !row.seriesDetached) ?? ordered[0];
}

/** A published occurrence of `source` at `startsAt`. The meeting id is not copied (q276). */
export function occurrenceCopy(
  source: EventRow,
  startsAt: Date,
  seriesId: string,
  now: Date,
): Partial<EventRow> & { type: EventRow['type']; currency: string } {
  return {
    type: source.type,
    status: 'published',
    state: 'Draft',
    groupId: source.groupId,
    // P100b: a network event's occurrences run in the same network and groups
    // (ADR-136). Who sees each is decided when it is read, as for the first.
    ...(isNetworkEvent(source)
      ? { networkId: source.networkId, networkGroupIds: [...source.networkGroupIds] }
      : {}),
    organizerUserId: source.organizerUserId,
    title: source.title,
    description: source.description,
    startsAt,
    durationMin: source.durationMin,
    timezone: source.timezone,
    format: source.format,
    onlineUrl: source.onlineUrl,
    onlinePassword: source.onlinePassword,
    onlineInstructions: source.onlineInstructions,
    onlineProvider: source.onlineProvider,
    onlineLinkHidden: source.onlineLinkHidden,
    isPaid: source.isPaid,
    venueBusinessId: source.venueBusinessId,
    locationId: source.locationId,
    address: source.address,
    directions: source.directions,
    categoryId: source.categoryId,
    coverMediaId: source.coverMediaId,
    currency: source.currency,
    publishedAt: now,
    seriesId,
    occurrenceStartsAt: startsAt,
    seriesDetached: false,
    createdBy: source.createdBy,
  };
}
