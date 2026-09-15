/**
 * Who attends an event — one answer for every surface that asks (`EVT-8`,
 * `EVT-9`; P50 · TASK-050).
 *
 * P49 wrote the rule inside `EventOnlineAccess` for the meeting link. P50 asks
 * the same question three more times — may this person add to the album, review
 * the event, join its chat — and four copies of "attending" is how one of them
 * starts letting in somebody who only said Maybe to a different event. So it
 * lives here:
 *
 * - **has RSVPed** — an accepted cost-share invitation (`event_participants`,
 *   this module's) or a Yes/Maybe RSVP (`EventAttendanceRegistry`, the rsvp
 *   module's). **A registry contributor that throws is left out**, so an RSVP
 *   outage answers "no" rather than "yes".
 * - **is attending** — has RSVPed, or runs the day: the organizer, a group
 *   editor (`EventAccess.canEdit`) or a host.
 */

import { Injectable } from '@nestjs/common';

import { EventAccess } from '../access/event-access.service.js';
import { EventAttendanceRegistry } from '../calendar/event-attendance.registry.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventStore } from '../event.store.js';

@Injectable()
export class EventAttendees {
  constructor(
    private readonly access: EventAccess,
    private readonly store: EventStore,
    private readonly attendance: EventAttendanceRegistry,
  ) {}

  /** A Yes or Maybe RSVP, or an accepted cost-share invitation. */
  async hasRsvped(userId: string, event: EventRow): Promise<boolean> {
    const participant = await this.store.findParticipantByUser(event.id, userId);
    if (participant?.status === 'Accepted') return true;
    return (await this.attendance.eventIdsFor(userId)).includes(event.id);
  }

  /** Has RSVPed, or runs the event (organizer, group editor, host). */
  async isAttending(userId: string, event: EventRow): Promise<boolean> {
    if (await this.access.canEdit(userId, event)) return true;
    if (await this.store.isHost(event.id, userId)) return true;
    return this.hasRsvped(userId, event);
  }
}
