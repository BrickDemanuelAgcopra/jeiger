/**
 * `venue.booking.updated` — P44's one domain event (PDD §8.5).
 *
 * Published after the write commits, for every status a booking reaches —
 * requested, accepted, declined, proposed_time, cancelled. **A failed publish
 * is logged and never thrown**, and **the payload carries ids, the status and
 * the slot and nothing else**: the venue's note is correspondence addressed to
 * one organizer, and a Redis stream every consumer group reads is not where it
 * goes. The reasons are `EventEvents`' and `GroupEvents`', in the same words.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { VenueBookingStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import type { VenueBookingRow } from './entities/venue-booking.entity.js';

@Injectable()
export class VenueBookingEvents {
  private readonly logger = new Logger(VenueBookingEvents.name);

  constructor(private readonly bus: EventBusPublisher) {}

  async updated(
    booking: Pick<VenueBookingRow, 'id' | 'eventId' | 'businessId' | 'slotStart' | 'slotEnd'> & {
      readonly status: VenueBookingStatus;
    },
    actorId: string | null,
  ): Promise<void> {
    try {
      await this.bus.publish({
        name: 'venue.booking.updated',
        actor: actorId === null ? { type: 'system' } : { type: 'user', id: actorId },
        subject: { type: 'venue_booking', id: booking.id },
        payload: {
          bookingId: booking.id,
          eventId: booking.eventId,
          businessId: booking.businessId,
          status: booking.status,
          slotStart: booking.slotStart.toISOString(),
          slotEnd: booking.slotEnd.toISOString(),
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish venue.booking.updated for ${booking.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
