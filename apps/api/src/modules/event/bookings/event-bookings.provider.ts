/**
 * `EVENT_BOOKINGS`, answered from `EventStore`. See the port for why these facts
 * and no others leave the module.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { venueDetailLabel, venueUnitsRequested } from '@jeiger/contracts';

import { EventStore } from '../event.store.js';
import { EventSeriesStore } from '../recurrence/event-series.store.js';
import { EventVenueSetupService } from '../venue-setup/event-venue-setup.service.js';
import type {
  EventBookingFacts,
  EventBookingsPort,
  EventSeriesFacts,
} from './event-bookings.port.js';

@Injectable()
export class EventBookingsProvider implements EventBookingsPort {
  private readonly logger = new Logger(EventBookingsProvider.name);

  constructor(
    private readonly store: EventStore,
    // TASK-240: absent in a root without it, where no request carries a set-up.
    @Optional() private readonly setups?: EventVenueSetupService,
    /** TASK-243m: absent in a root without it, where no league is made. */
    @Optional() private readonly series?: EventSeriesStore,
  ) {}

  async factsFor(eventId: string): Promise<EventBookingFacts | undefined> {
    const row = await this.store.findById(eventId);
    if (row === undefined) return undefined;

    const [participants, themeProductIds, setup] = await Promise.all([
      this.store.participantsFor(eventId),
      this.store.themesFor(eventId),
      this.venueSetupFacts(row),
    ]);

    // The organizer is counted once even if somebody also listed them as a
    // participant, and a participant who rejected will not be there.
    const guests = participants.filter(
      (participant) =>
        participant.status !== 'Rejected' &&
        (participant.userId === null || participant.userId !== row.organizerUserId),
    );

    return {
      eventId: row.id,
      type: row.type,
      status: row.status,
      state: row.state,
      title: row.title,
      organizerUserId: row.organizerUserId,
      venueBusinessId: row.venueBusinessId,
      startsAt: row.startsAt,
      durationMin: row.durationMin,
      timezone: row.timezone,
      partySize: 1 + guests.length,
      themeProductIds,
      venueSetup: setup.line,
      venueSetupTypeId: setup.venueTypeId,
      unitsRequested: setup.unitsRequested,
      seriesId: row.seriesId,
    };
  }

  /** TASK-243m: the series' rule and its occurrences so far, in rule order. */
  async seriesFor(seriesId: string): Promise<EventSeriesFacts | undefined> {
    if (this.series === undefined) return undefined;
    const series = await this.series.findById(seriesId);
    if (series === undefined) return undefined;
    const occurrences = await this.series.occurrencesOf(seriesId);
    return {
      seriesId: series.id,
      status: series.status,
      rrule: series.rrule,
      maxOccurrences: series.maxOccurrences,
      organizerUserId: series.organizerUserId,
      occurrences: occurrences.map((row) => ({
        eventId: row.id,
        occurrenceStartsAt: row.occurrenceStartsAt ?? row.startsAt ?? row.createdAt,
        status: row.status,
      })),
    };
  }

  /**
   * TASK-240 (`EVT-21`): "Pickleball court — Courts needed: 2 courts · Play:
   * Doubles", so the venue reads what it is being asked for. A read that fails
   * leaves the request without it rather than failing the booking.
   */
  private async venueSetupFacts(row: {
    id: string;
    venueBusinessId: string | null;
  }): Promise<{ line: string | null; venueTypeId: string | null; unitsRequested: number }> {
    const none = { line: null, venueTypeId: null, unitsRequested: 1 };
    if (this.setups === undefined) return none;
    try {
      const setup = await this.setups.setupOf(row);
      if (setup.type === null) return none;
      const type = setup.type;
      const answers = type.eventFields.flatMap((field) => {
        const value = setup.details[field.key];
        return value === undefined ? [] : [`${field.label}: ${venueDetailLabel(field, value)}`];
      });
      return {
        line: answers.length === 0 ? type.name : `${type.name} — ${answers.join(' · ')}`,
        venueTypeId: type.id,
        // TASK-241a: the courts it asks for, read from the type's own count field.
        unitsRequested: venueUnitsRequested(type, setup.details),
      };
    } catch (error) {
      this.logger.warn(
        `could not read the venue set-up of ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return none;
    }
  }

  /** One query for the page, through `EventStore.findMany`. */
  async titlesFor(eventIds: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
    const unique = [...new Set(eventIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.store.findMany(unique);
    return new Map([...rows].map(([id, row]) => [id, row.title]));
  }
}
