/**
 * `event.sent`, `event.participant.responded` and `event.confirmed` — the
 * negotiation events PDD §8 catalogued in P05 and P45 is the first to publish.
 *
 * Their consumers already exist: `modules/restaurant` requests a venue on
 * `event.sent` (when `venue.request_on_send`) and on `event.confirmed`
 * (ADR-052); P46 tells the organizer on `event.participant.responded`
 * (`InvitationRespondedListener`) — the invitations themselves go out from
 * `send`, because a token cannot ride on a domain event (ADR-054); P77 settles
 * on `event.confirmed`.
 *
 * **Published after the transaction commits**, and **a failed publish is
 * logged, never thrown** — the state has moved, and a request that answered 500
 * for a committed move would be retried into an illegal transition. **The
 * payload carries ids and the new state only**, the `EventEvents` rule: a
 * consumer that needs more asks the owning module.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { EventParticipantStatus, EventState } from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

export interface NegotiationChange {
  readonly eventId: string;
  /** `null` for the expiry job and other system moves. */
  readonly actorId: string | null;
  readonly state: EventState;
}

@Injectable()
export class CostShareEvents {
  private readonly logger = new Logger(CostShareEvents.name);

  constructor(private readonly bus: EventBusPublisher) {}

  async sent(change: NegotiationChange): Promise<void> {
    await this.publish('event.sent', change, {});
  }

  async responded(
    change: NegotiationChange & {
      readonly participantId: string;
      readonly status: EventParticipantStatus;
    },
  ): Promise<void> {
    await this.publish('event.participant.responded', change, {
      participantId: change.participantId,
      status: change.status,
    });
  }

  async confirmed(change: NegotiationChange): Promise<void> {
    await this.publish('event.confirmed', change, {});
  }

  private async publish(
    name: 'event.sent' | 'event.participant.responded' | 'event.confirmed',
    change: NegotiationChange,
    extra: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.bus.publish({
        name,
        actor: change.actorId === null ? { type: 'system' } : { type: 'user', id: change.actorId },
        subject: { type: 'event', id: change.eventId },
        payload: { eventId: change.eventId, state: change.state, ...extra },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish ${name} for ${change.eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
