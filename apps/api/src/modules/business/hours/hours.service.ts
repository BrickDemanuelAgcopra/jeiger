/**
 * The hours engine's storage half — `BIZ-1`, feature map §7.
 *
 * The *engine* is `evaluateOpenState` in `@jeiger/contracts`: five layers of
 * precedence, DST resolved through `Intl`, and no I/O. This service is
 * everything else — gathering the four sources into a `BusinessSchedule`,
 * validating a write against the rules the schema cannot express, and running
 * the closure request/approve workflow §7 puts in two different columns.
 *
 * **The zone comes from the listing, and falls back to its location.** A shop
 * is open or closed according to the clock on its own wall, whoever is asking;
 * `businesses.timezone` is what an owner set, and `locations.timezone` is what
 * P15 knows about the city. If neither answers, the schedule cannot be
 * evaluated and `openState` says so rather than guessing UTC — a business in
 * Sydney reported as closed because the server is in London is worse than a
 * business with no opening times shown.
 *
 * **Only `approved` closures reach the engine.** §7 gives the business
 * "request closure/reopen" and the Super Admin "approve closure/reopen", so a
 * requested closure changes nothing about whether the listing is open. That is
 * the whole content of the approval step.
 *
 * **A holiday template is read through the listing that adopted it**, and the
 * listing's own special hours beat it — `resolveDay`'s precedence. Overriding
 * one date is exactly why a business adopts a template and then edits it.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  BusinessScheduleSchema,
  DatedHoursSchema,
  evaluateOpenState,
  findOverlappingIntervals,
  isSupportedTimezone,
  WeeklyHoursSchema,
  type BusinessSchedule,
  type ClosureKind,
  type DatedHours,
  type OpenState,
  type WeeklyHours,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { BUSINESS_AUDIT_ACTIONS, BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore } from '../business.store.js';
import type { BusinessClosureRow } from '../entities/business-closure.entity.js';
import type { BusinessRow } from '../entities/business.entity.js';

/** A write the caller can fix — a 400 by the time it reaches the controller. */
export class HoursRejectedError extends Error {
  constructor(
    readonly reason: 'overlap' | 'invalid_timezone' | 'invalid_schedule' | 'not_found' | 'decided',
    message: string,
  ) {
    super(message);
    this.name = 'HoursRejectedError';
  }
}

/** The schedule plus the zone it must be read in. `timezone` is null if unknown. */
export interface ResolvedSchedule {
  readonly schedule: BusinessSchedule;
  readonly timezone: string | null;
}

@Injectable()
export class HoursService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly locations: LocationService,
    private readonly audit: AuditService,
    private readonly events: BusinessEvents,
  ) {}

  /**
   * Everything `evaluateOpenState` needs for one listing.
   *
   * Four reads rather than one join, because three of them are usually empty:
   * a listing with no special dates, no template and no closures pays for three
   * index probes that return nothing, and a five-table join pays for the join
   * on every business page.
   */
  async scheduleOf(business: BusinessRow, manager?: EntityManager): Promise<ResolvedSchedule> {
    const [special, closures, holidays] = await Promise.all([
      this.store.specialHoursOf(business.id, manager),
      this.store.approvedClosuresOf(business.id, manager),
      this.holidayDatesOf(business.holidayTemplateId, manager),
    ]);

    return {
      schedule: {
        weekly: business.hours ?? {},
        special: special.map((row) => ({
          date: row.date,
          closed: row.closed,
          intervals: row.intervals ?? [],
          label: row.label,
        })),
        holidays,
        closures,
      },
      timezone: await this.timezoneOf(business),
    };
  }

  /**
   * `isOpenNow(tz)` for one listing.
   *
   * `null` when the zone is unknown, which a caller renders as "hours not
   * available" rather than as "closed": the two are different facts, and a
   * listing whose city has no time zone yet has not told anybody it is shut.
   */
  async openState(
    business: BusinessRow,
    at: Date = new Date(),
    manager?: EntityManager,
  ): Promise<OpenState | null> {
    const { schedule, timezone } = await this.scheduleOf(business, manager);
    if (timezone === null) return null;
    return evaluateOpenState(schedule, timezone, at);
  }

  /**
   * The zone the listing's clock runs on, or `null` if nothing knows.
   *
   * Takes no `EntityManager`, unlike everything else here: the fallback is
   * `LocationService.get`, an exported service in another module that owns its
   * own reads. Threading a transaction into it would be this module deciding
   * how the geo module talks to the database.
   */
  async timezoneOf(business: Pick<BusinessRow, 'timezone' | 'locationId'>): Promise<string | null> {
    if (business.timezone !== null && isSupportedTimezone(business.timezone)) {
      return business.timezone;
    }
    if (business.locationId === null) return null;

    try {
      const location = await this.locations.get(business.locationId);
      return location.timezone !== null && isSupportedTimezone(location.timezone)
        ? location.timezone
        : null;
    } catch {
      // A location that has been merged away. The listing's own column is the
      // only other answer, and it has already been tried.
      return null;
    }
  }

  /*
   * ------------------------------------------------------------- weekly hours
   */

  /**
   * Replace the regular weekly hours.
   *
   * Overlap is checked here rather than in the schema for the reason
   * `findOverlappingIntervals` records: an overlap is only meaningful once the
   * overnight rule is applied, and a schema that folded the rule in would
   * duplicate the engine.
   */
  async setWeeklyHours(
    businessId: string,
    hours: WeeklyHours,
    actorId: string | null,
  ): Promise<WeeklyHours> {
    const parsed = WeeklyHoursSchema.safeParse(hours);
    if (!parsed.success) {
      throw new HoursRejectedError('invalid_schedule', 'Those opening hours are not well formed.');
    }

    for (const [day, intervals] of Object.entries(parsed.data)) {
      const overlap = findOverlappingIntervals(intervals ?? []);
      if (overlap !== undefined) {
        throw new HoursRejectedError(
          'overlap',
          `Two opening times on day ${day} overlap: ${overlap[0].opens}–${overlap[0].closes} and ` +
            `${overlap[1].opens}–${overlap[1].closes}.`,
        );
      }
    }

    const updated = await this.store.update(businessId, { hours: parsed.data });
    if (updated === undefined) throw new HoursRejectedError('not_found', 'No such business.');

    await this.events.updated({ businessId, change: 'hours', actorId });
    return updated.hours;
  }

  /** The business's own time zone, or `null` to fall back to its location's. */
  async setTimezone(
    businessId: string,
    timezone: string | null,
    actorId: string | null,
  ): Promise<void> {
    if (timezone !== null && !isSupportedTimezone(timezone)) {
      throw new HoursRejectedError('invalid_timezone', `${timezone} is not a known time zone.`);
    }
    await this.store.update(businessId, { timezone });
    await this.events.updated({ businessId, change: 'hours', actorId });
  }

  /*
   * ------------------------------------------------------------ special hours
   */

  async specialHours(businessId: string): Promise<DatedHours[]> {
    const rows = await this.store.specialHoursOf(businessId);
    return rows.map((row) => ({
      date: row.date,
      closed: row.closed,
      intervals: row.intervals ?? [],
      label: row.label,
    }));
  }

  async putSpecialHours(
    businessId: string,
    input: DatedHours,
    actorId: string | null,
  ): Promise<DatedHours> {
    const parsed = DatedHoursSchema.safeParse(input);
    if (!parsed.success) {
      throw new HoursRejectedError('invalid_schedule', 'That special-hours entry is not valid.');
    }

    const overlap = findOverlappingIntervals(parsed.data.intervals);
    if (overlap !== undefined) {
      throw new HoursRejectedError('overlap', `Two opening times on ${parsed.data.date} overlap.`);
    }

    await this.store.putSpecialHours(businessId, parsed.data);
    await this.events.updated({ businessId, change: 'hours', actorId });
    return parsed.data;
  }

  async removeSpecialHours(
    businessId: string,
    date: string,
    actorId: string | null,
  ): Promise<void> {
    const removed = await this.store.deleteSpecialHours(businessId, date);
    if (!removed) throw new HoursRejectedError('not_found', `No special hours on ${date}.`);
    await this.events.updated({ businessId, change: 'hours', actorId });
  }

  /** Adopt (or drop) a holiday template. */
  async setHolidayTemplate(
    businessId: string,
    templateId: string | null,
    actorId: string | null,
  ): Promise<void> {
    if (templateId !== null && (await this.store.findTemplate(templateId)) === undefined) {
      throw new HoursRejectedError('not_found', 'No such holiday template.');
    }
    await this.store.update(businessId, { holidayTemplateId: templateId });
    await this.events.updated({ businessId, change: 'hours', actorId });
  }

  /*
   * ----------------------------------------------------------------- closures
   */

  async closures(businessId: string): Promise<BusinessClosureRow[]> {
    return this.store.closuresOf(businessId);
  }

  /**
   * Feature map §7's "request closure/reopen", the business half.
   *
   * The row lands at `requested` and changes nothing about whether the listing
   * is open. `approve` is what makes it real.
   */
  async requestClosure(
    businessId: string,
    input: { kind: ClosureKind; startsOn: string; endsOn: string | null; reason?: string | null },
    actorId: string | null,
  ): Promise<BusinessClosureRow> {
    if (input.kind === 'permanent' && input.endsOn !== null) {
      throw new HoursRejectedError('invalid_schedule', 'A permanent closure has no end date.');
    }
    if (input.endsOn !== null && input.endsOn < input.startsOn) {
      throw new HoursRejectedError('invalid_schedule', 'A closure cannot end before it starts.');
    }

    return this.dataSource.transaction(async (manager) => {
      const row = await this.store.insertClosure(
        {
          businessId,
          kind: input.kind,
          startsOn: input.startsOn,
          endsOn: input.endsOn,
          reason: input.reason ?? null,
          status: 'requested',
          requestedBy: actorId,
        },
        manager,
      );

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.closureRequest,
          entityType: BUSINESS_ENTITY_TYPES.closure,
          entityId: row.id,
          before: null,
          after: {
            businessId,
            kind: row.kind,
            startsOn: row.startsOn,
            endsOn: row.endsOn,
            status: row.status,
          },
        },
        manager,
      );

      return row;
    });
  }

  /**
   * §7's "request … reopen", the business half — the one that was missing.
   *
   * The closure stays `approved`, and that is the point: the hours engine reads
   * `approved` as "shut right now", so flipping it here would reopen the
   * listing to the public with nobody having approved anything.
   * `decideClosure('reopened')` is still the only thing that reopens a shop.
   *
   * Idempotent on a closure that already carries a request: asking twice is
   * somebody who did not see the first one land, and a 409 for that would be a
   * refusal with nothing to fix. The first timestamp is kept, because *when it
   * was asked* is what an operator is queueing on.
   */
  async requestReopen(
    businessId: string,
    closureId: string,
    actorId: string | null,
  ): Promise<BusinessClosureRow> {
    const existing = await this.store.findClosure(closureId);
    if (existing === undefined || existing.businessId !== businessId) {
      throw new HoursRejectedError('not_found', 'No such closure.');
    }
    if (existing.status !== 'approved') {
      throw new HoursRejectedError(
        'decided',
        'Only a closure that is in force can be asked to reopen.',
      );
    }
    if (existing.reopenRequestedAt !== null) return existing;

    return this.dataSource.transaction(async (manager) => {
      const row = await this.store.updateClosure(
        closureId,
        { reopenRequestedAt: new Date(), reopenRequestedBy: actorId },
        manager,
      );

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.closureReopenRequest,
          entityType: BUSINESS_ENTITY_TYPES.closure,
          entityId: closureId,
          before: { reopenRequestedAt: null },
          after: { businessId, reopenRequestedAt: row?.reopenRequestedAt?.toISOString() ?? null },
        },
        manager,
      );

      if (row === undefined) throw new HoursRejectedError('not_found', 'No such closure.');
      return row;
    });
  }

  /**
   * §7's "approve closure/reopen", the Super Admin half.
   *
   * One transaction holding the decision and its `admin_audit` row, which is
   * the rule CLAUDE.md states for every admin mutation. `reopened` is a
   * decision on an already-approved closure — the business is trading again —
   * and the row survives it, because "why did this listing say closed in March"
   * is a question somebody asks later.
   */
  async decideClosure(
    closureId: string,
    decision: 'approved' | 'rejected' | 'reopened',
    actorId: string,
  ): Promise<BusinessClosureRow> {
    const existing = await this.store.findClosure(closureId);
    if (existing === undefined) throw new HoursRejectedError('not_found', 'No such closure.');

    if (decision === 'reopened' && existing.status !== 'approved') {
      throw new HoursRejectedError('decided', 'Only an approved closure can be reopened.');
    }
    if (decision !== 'reopened' && existing.status !== 'requested') {
      throw new HoursRejectedError('decided', 'That closure has already been decided.');
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.updateClosure(
        closureId,
        { status: decision, decidedBy: actorId, decidedAt: new Date() },
        manager,
      );

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.closureDecide,
          entityType: BUSINESS_ENTITY_TYPES.closure,
          entityId: closureId,
          before: { status: existing.status },
          after: { status: decision, businessId: existing.businessId },
        },
        manager,
      );

      return row;
    });

    if (updated === undefined) throw new HoursRejectedError('not_found', 'No such closure.');

    // The listing's open state changed, so the index and every cached page
    // holding "Temporarily closed" have to know.
    await this.events.updated({
      businessId: existing.businessId,
      change: 'hours',
      actorId,
      byAdmin: true,
    });

    return updated;
  }

  /** The dated rows of an adopted template, in the engine's shape. */
  private async holidayDatesOf(
    templateId: string | null,
    manager?: EntityManager,
  ): Promise<DatedHours[]> {
    if (templateId === null) return [];
    const rows = await this.store.templateDates(templateId, manager);
    return rows.map((row) => ({
      date: row.date,
      closed: row.closed,
      intervals: row.intervals ?? [],
      label: row.label,
    }));
  }
}

/** Re-exported so a caller can validate a whole schedule without the engine import. */
export const ScheduleSchema = BusinessScheduleSchema;
