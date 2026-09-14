/**
 * `rsvp.updated` — published after every committed RSVP write (PDD §14).
 *
 * **Ids, the status and the guest count only**, never an answer: answers are
 * what an attendee told one organizer. **A failed publish is logged and never
 * thrown**, for the reason `EventEvents` gives — the write has committed, and
 * failing the request would tell somebody their RSVP did not count when it did.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { RsvpStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

export interface RsvpChange {
  readonly rsvpId: string;
  readonly eventId: string;
  readonly userId: string;
  readonly status: RsvpStatus;
  readonly guests: number;
  /** Who acted: the attendee, or an organizer. */
  readonly actorId: string;
}

@Injectable()
export class RsvpEvents {
  private readonly logger = new Logger(RsvpEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async updated(change: RsvpChange): Promise<void> {
    try {
      await this.events.publish({
        name: 'rsvp.updated',
        actor: { type: 'user', id: change.actorId },
        subject: { type: 'rsvp', id: change.rsvpId },
        payload: {
          eventId: change.eventId,
          userId: change.userId,
          status: change.status,
          guests: change.guests,
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish rsvp.updated for ${change.rsvpId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
