/**
 * `EVENT_BOOKINGS`, answered from `EventStore`. See the port for why these facts
 * and no others leave the module.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { venueDetailLabel } from '@jeiger/contracts';

import { EventStore } from '../event.store.js';
import { EventVenueSetupService } from '../venue-setup/event-venue-setup.service.js';
import type { EventBookingFacts, EventBookingsPort } from './event-bookings.port.js';

@Injectable()
export class EventBookingsProvider implements EventBookingsPort {
  private readonly logger = new Logger(EventBookingsProvider.name);

  constructor(
    private readonly store: EventStore,
    // TASK-240: absent in a root without it, where no request carries a set-up.
    @Optional() private readonly setups?: EventVenueSetupService,
  ) {}

  async factsFor(eventId: string): Promise<EventBookingFacts | undefined> {
    const row = await this.store.findById(eventId);
    if (row === undefined) return undefined;

    const [participants, themeProductIds, venueSetup] = await Promise.all([
      this.store.participantsFor(eventId),
      this.store.themesFor(eventId),
      this.venueSetupLines(row),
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
      venueSetup,
    };
  }

  /**
   * TASK-240 (`EVT-21`): "Pickleball court — Courts needed: 2 courts · Play:
   * Doubles", so the venue reads what it is being asked for. A read that fails
   * leaves the request without it rather than failing the booking.
   */
  private async venueSetupLines(row: {
    id: string;
    venueBusinessId: string | null;
  }): Promise<string | null> {
    if (this.setups === undefined) return null;
    try {
      const setup = await this.setups.setupOf(row);
      if (setup.type === null) return null;
      const answers = setup.type.eventFields.flatMap((field) => {
        const value = setup.details[field.key];
        return value === undefined ? [] : [`${field.label}: ${venueDetailLabel(field, value)}`];
      });
      return answers.length === 0 ? setup.type.name : `${setup.type.name} — ${answers.join(' · ')}`;
    } catch (error) {
      this.logger.warn(
        `could not read the venue set-up of ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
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
