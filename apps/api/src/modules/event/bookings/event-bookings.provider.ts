/**
 * `EVENT_BOOKINGS`, answered from `EventStore`. See the port for why these facts
 * and no others leave the module.
 */

import { Injectable } from '@nestjs/common';

import { EventStore } from '../event.store.js';
import type { EventBookingFacts, EventBookingsPort } from './event-bookings.port.js';

@Injectable()
export class EventBookingsProvider implements EventBookingsPort {
  constructor(private readonly store: EventStore) {}

  async factsFor(eventId: string): Promise<EventBookingFacts | undefined> {
    const row = await this.store.findById(eventId);
    if (row === undefined) return undefined;

    const [participants, themeProductIds] = await Promise.all([
      this.store.participantsFor(eventId),
      this.store.themesFor(eventId),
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
    };
  }

  /** One query for the page, through `EventStore.findMany`. */
  async titlesFor(eventIds: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
    const unique = [...new Set(eventIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.store.findMany(unique);
    return new Map([...rows].map(([id, row]) => [id, row.title]));
  }
}
