/**
 * Who verifiably booked a venue — TASK-241g (`REV-4`; PRD §12 q1348,
 * ADR-180 §7).
 *
 * A business review is labelled "Verified booking" when its writer organized,
 * or is listed as attending, an event whose booking at that venue was accepted
 * and has ended within `review.verified_window_days`. The organizer comes from
 * `EVENT_BOOKINGS`; attendance from the event module's `EventAttendanceRegistry`
 * (the calendar's own answer), so this module reads neither `events` nor
 * `rsvps`.
 */

import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { ReviewVerificationRegistry } from '../content/reviews/review-verification.registry.js';
import { ConfigStore } from '../config/config-store.service.js';
import { EVENT_BOOKINGS, type EventBookingsPort } from '../event/bookings/event-bookings.port.js';
import { EventAttendanceRegistry } from '../event/calendar/event-attendance.registry.js';

const MS_PER_DAY = 86_400_000;
/** The most finished bookings one review looks through. */
const CANDIDATES = 50;

@Injectable()
export class VenueReviewVerificationSource implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly config: ConfigStore,
    @Optional() private readonly registry?: ReviewVerificationRegistry,
    @Optional() private readonly attendance?: EventAttendanceRegistry,
  ) {}

  onModuleInit(): void {
    this.registry?.register({
      entityType: 'business',
      verifiedBookingFor: async (userId, businessId, now) =>
        this.verifiedBookingFor(userId, businessId, now),
    });
  }

  async verifiedBookingFor(userId: string, businessId: string, now: Date): Promise<string | null> {
    const days = await this.config.get('review.verified_window_days');
    const rows = await this.dataSource.query<{ id: string; event_id: string }[]>(
      `SELECT id, event_id FROM venue_bookings
        WHERE business_id = $1 AND status = 'accepted'
          AND slot_end <= $2 AND slot_end > $3
        ORDER BY slot_end DESC
        LIMIT ${CANDIDATES}`,
      [businessId, now, new Date(now.getTime() - days * MS_PER_DAY)],
    );
    if (rows.length === 0) return null;

    for (const row of rows) {
      // oxlint-disable-next-line no-await-in-loop -- a few finished bookings, newest first
      const facts = await this.events.factsFor(row.event_id);
      if (facts?.organizerUserId === userId) return row.id;
    }
    const attended = new Set((await this.attendance?.eventIdsFor(userId)) ?? []);
    return rows.find((row) => attended.has(row.event_id))?.id ?? null;
  }
}
