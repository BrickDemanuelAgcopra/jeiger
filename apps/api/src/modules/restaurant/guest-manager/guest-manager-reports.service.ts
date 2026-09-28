/**
 * The book's calendar and the daily report (P97b · `RST-2`; feature map §22
 * row 3 "calendar/list views", "daily reports"; ADR-131 §7).
 *
 * Both are reads of rows the book and the floor already keep, drawn in the
 * listing's own zone and recomputed on every read by pure contracts functions
 * (`bookCalendar`, `guestManagerDailyReport`) — nothing is a counter that could
 * drift from the rows it counts. The list view is P81's `GET …/reservations`
 * with its `from`/`to`, which this does not duplicate. Neither is gated: a
 * report of what already happened is not a thing a lapsed add-on should hide.
 */

import { Injectable } from '@nestjs/common';
import {
  BOOK_CALENDAR_MAX_DAYS,
  BookCalendarQuerySchema,
  DailyReportQuerySchema,
  bookCalendar,
  calendarSpanDays,
  guestManagerDailyReport,
  localDateOf,
  type BookCalendar,
  type DailyReport,
} from '@jeiger/contracts';

import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { GuestOperationsStore } from './guest-operations.store.js';
import { dayWindow } from './to-go.service.js';

@Injectable()
export class GuestManagerReportsService {
  constructor(
    private readonly store: GuestOperationsStore,
    private readonly capabilities: RestaurantCapabilities,
  ) {}

  async calendar(businessId: string, rawQuery: unknown): Promise<BookCalendar> {
    const query = parse(BookCalendarQuerySchema, rawQuery);
    if (calendarSpanDays(query.from, query.to) > BOOK_CALENDAR_MAX_DAYS) {
      throw new RestaurantRejectedError(
        'invalid',
        `A calendar spans at most ${BOOK_CALENDAR_MAX_DAYS} days.`,
        { field: 'to', max: BOOK_CALENDAR_MAX_DAYS },
      );
    }
    const timezone = await this.timezoneOf(businessId);
    const counts = await this.store.calendarCounts(
      businessId,
      timezone,
      dayWindow(timezone, query.from).from,
      dayWindow(timezone, query.to).to,
    );
    return {
      timezone,
      days: bookCalendar(
        query.from,
        query.to,
        counts.reservations,
        new Map(counts.venueBookings.map((row) => [row.date, row.count])),
      ),
    };
  }

  async daily(businessId: string, rawQuery: unknown, now = new Date()): Promise<DailyReport> {
    const query = parse(DailyReportQuerySchema, rawQuery);
    const timezone = await this.timezoneOf(businessId);
    const date = query.date ?? localDateOf(timezone, now);
    const window = dayWindow(timezone, date);
    const rows = await this.store.dailyReportRows(businessId, window.from, window.to);
    return guestManagerDailyReport({ date, timezone, ...rows });
  }

  private async timezoneOf(businessId: string): Promise<string> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined) throw new RestaurantRejectedError('not_found', 'Not found.');
    if (facts.timezone === null) {
      throw new RestaurantRejectedError(
        'no_timezone',
        'This listing has no time zone, so its days cannot be drawn.',
      );
    }
    return facts.timezone;
  }
}
