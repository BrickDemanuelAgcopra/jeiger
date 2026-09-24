/**
 * The three events this module publishes after a committed write (PDD §14).
 *
 * **Ids, the status and the guest count only**, never an answer: answers are
 * what an attendee told one organizer. A waitlist event carries no **position**
 * either — a place in a queue is a fact about everybody else in it, and a
 * stream every consumer group can read is a disclosure (the P65 rule).
 *
 * **A failed publish is logged and never thrown**, for the reason `EventEvents`
 * gives — the write has committed, and failing the request would tell somebody
 * their RSVP did not count when it did.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { AttendanceStatus, CheckInMethod, RsvpStatus } from '@jeiger/contracts';
import type { EventWaitlistStatus } from '@jeiger/contracts';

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

/** What moved a queue entry — the `rsvp.updated` shape: one name, a `change`. */
export const WAITLIST_CHANGES = [
  'joined',
  'offered',
  'claimed',
  'expired',
  'cancelled',
  'removed',
  'reordered',
] as const;
export type WaitlistChange = (typeof WAITLIST_CHANGES)[number];

export interface WaitlistEntryChange {
  readonly entryId: string;
  readonly eventId: string;
  readonly userId: string;
  readonly status: EventWaitlistStatus;
  readonly change: WaitlistChange;
  readonly guests: number;
  /**
   * Who acted, or `null` for the claim-window job — a lapse that a delayed job
   * settled has no acting user, which is what the envelope's `system` actor is
   * for.
   */
  readonly actorId: string | null;
}

export interface AttendanceChange {
  readonly rsvpId: string;
  readonly eventId: string;
  readonly userId: string;
  /** Null when an organizer cleared a mistake. */
  readonly attendance: AttendanceStatus | null;
  readonly method: CheckInMethod;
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

  async waitlistUpdated(change: WaitlistEntryChange): Promise<void> {
    try {
      await this.events.publish({
        name: 'rsvp.waitlist_updated',
        actor: change.actorId === null ? { type: 'system' } : { type: 'user', id: change.actorId },
        subject: { type: 'event_waitlist_entry', id: change.entryId },
        payload: {
          eventId: change.eventId,
          userId: change.userId,
          status: change.status,
          change: change.change,
          guests: change.guests,
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish rsvp.waitlist_updated for ${change.entryId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  async attendanceRecorded(change: AttendanceChange): Promise<void> {
    try {
      await this.events.publish({
        name: 'rsvp.attendance_recorded',
        actor: { type: 'user', id: change.actorId },
        subject: { type: 'rsvp', id: change.rsvpId },
        payload: {
          eventId: change.eventId,
          userId: change.userId,
          attendance: change.attendance,
          method: change.method,
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish rsvp.attendance_recorded for ${change.rsvpId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
