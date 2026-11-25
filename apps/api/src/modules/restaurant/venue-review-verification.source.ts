/**
 * Who verifiably booked a venue — TASK-241g (`REV-4`; PRD §12 q1348,
 * ADR-180 §7) — and what they may rate there — TASK-243h (ADR-181 §5).
 *
 * A business review is labelled "Verified booking" when its writer organized,
 * or is listed as attending, an event whose booking at that venue was accepted
 * and has ended within `review.verified_window_days`. The organizer comes from
 * `EVENT_BOOKINGS`; attendance from the event module's `EventAttendanceRegistry`
 * (the calendar's own answer), so this module reads neither `events` nor
 * `rsvps`.
 *
 * The sport's review criteria follow the same writer's bookings: a finished one
 * at a golf course or bowling center opens the sport's whole set ("played"); a
 * cancelled one inside the window opens only the service criteria and is never
 * "played". The sport is the venue type the event's set-up named.
 */

import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { reviewCriteriaFor, type ReviewCriteriaEligibility } from '@jeiger/contracts';

import { ReviewVerificationRegistry } from '../content/reviews/review-verification.registry.js';
import { ConfigStore } from '../config/config-store.service.js';
import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import { EVENT_BOOKINGS, type EventBookingsPort } from '../event/bookings/event-bookings.port.js';
import { EventAttendanceRegistry } from '../event/calendar/event-attendance.registry.js';

const MS_PER_DAY = 86_400_000;
/** The most finished bookings one review looks through. */
const CANDIDATES = 50;

interface CandidateRow {
  readonly id: string;
  readonly event_id: string;
  readonly status: string;
}

@Injectable()
export class VenueReviewVerificationSource implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly config: ConfigStore,
    @Optional() private readonly registry?: ReviewVerificationRegistry,
    @Optional() private readonly attendance?: EventAttendanceRegistry,
    /** TASK-243h: the venue type's key. Absent in hand-built sources: no criteria. */
    @Optional() private readonly offers?: VenueOffersService,
  ) {}

  onModuleInit(): void {
    this.registry?.register({
      entityType: 'business',
      verifiedBookingFor: async (userId, businessId, now) =>
        this.verifiedBookingFor(userId, businessId, now),
      criteriaFor: async (userId, businessId, now) => this.criteriaFor(userId, businessId, now),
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

  /**
   * TASK-243h: the criteria this writer may rate at this venue. Played (an
   * accepted booking that ended inside the window) wins over cancelled (a
   * cancelled booking whose slot ends inside the window or later); null when
   * the writer has neither at a venue type that carries criteria.
   */
  async criteriaFor(
    userId: string,
    businessId: string,
    now: Date,
  ): Promise<ReviewCriteriaEligibility | null> {
    if (this.offers === undefined) return null;
    const days = await this.config.get('review.verified_window_days');
    const rows = await this.dataSource.query<CandidateRow[]>(
      `SELECT id, event_id, status FROM venue_bookings
        WHERE business_id = $1
          AND ((status = 'accepted' AND slot_end <= $2 AND slot_end > $3)
               OR (status = 'cancelled' AND slot_end > $3))
        ORDER BY (status = 'accepted') DESC, slot_end DESC
        LIMIT ${CANDIDATES}`,
      [businessId, now, new Date(now.getTime() - days * MS_PER_DAY)],
    );
    if (rows.length === 0) return null;

    const offered = (await this.offers.summariesFor([businessId])).get(businessId) ?? [];
    const keyOf = new Map(offered.map((type) => [type.id, type.key]));
    let attended: Set<string> | undefined;
    for (const row of rows) {
      // oxlint-disable-next-line no-await-in-loop -- a few bookings, played first, newest first
      const facts = await this.events.factsFor(row.event_id);
      if (facts === undefined) continue;
      const played = row.status === 'accepted';
      const criteria = reviewCriteriaFor(keyOf.get(facts.venueSetupTypeId ?? ''), played);
      if (criteria.length === 0) continue;
      if (facts.organizerUserId !== userId) {
        // oxlint-disable-next-line no-await-in-loop -- asked once, and only when needed
        attended ??= new Set((await this.attendance?.eventIdsFor(userId)) ?? []);
        if (!attended.has(row.event_id)) continue;
      }
      return { criteria: [...criteria], played };
    }
    return null;
  }
}
