/**
 * `EVENT_DATE_FACTS`, answered from this module's rows (P69). See the port.
 */

import { Injectable } from '@nestjs/common';
import type { ShareDateFacts } from '@jeiger/contracts';

import { VenueService } from '../../business/venue/venue.service.js';
import { EventStore } from '../event.store.js';
import type { EventDateFactsPort } from './event-date-facts.port.js';

@Injectable()
export class EventDateFactsProvider implements EventDateFactsPort {
  constructor(
    private readonly store: EventStore,
    private readonly venues: VenueService,
  ) {}

  async factsFor(eventId: string): Promise<ShareDateFacts | undefined> {
    const row = await this.store.findById(eventId);
    if (row === undefined) return undefined;

    const [participants, venue] = await Promise.all([
      this.store.participantsFor(eventId),
      row.venueBusinessId === null ? undefined : this.venues.placeOf(row.venueBusinessId),
    ]);

    return {
      eventId: row.id,
      type: row.type,
      status: row.status,
      state: row.state,
      title: row.title,
      organizerUserId: row.organizerUserId,
      // Accounts only: a person with no account has no side of a date to share.
      participants: participants.flatMap((participant) =>
        participant.userId === null
          ? []
          : [{ userId: participant.userId, name: participant.name, status: participant.status }],
      ),
      startsAt: row.startsAt,
      durationMin: row.durationMin,
      timezone: row.timezone,
      online: row.format !== 'in_person',
      address: row.address,
      venue: venue ?? null,
      updatedAt: row.updatedAt,
    };
  }
}
