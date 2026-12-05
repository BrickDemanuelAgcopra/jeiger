/**
 * `EVENT_RSVPS`, answered from `EventStore` and `EventAccess`. See the port for
 * why these answers and no others leave the module.
 */

import { Injectable, Optional } from '@nestjs/common';
import { GUEST_INVITES_DEFAULT } from '@jeiger/contracts';

import { EventAccess } from '../access/event-access.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventStore } from '../event.store.js';
import { EventOccasionService } from '../occasion/event-occasion.service.js';
import type {
  EventRsvpFacts,
  EventRsvpRole,
  EventMeetupParticipantsPort,
  EventRsvpsPort,
  MeetupParticipantGuest,
} from './event-rsvps.port.js';

@Injectable()
export class EventRsvpsProvider implements EventRsvpsPort, EventMeetupParticipantsPort {
  constructor(
    private readonly store: EventStore,
    private readonly access: EventAccess,
    @Optional() private readonly occasions?: EventOccasionService,
  ) {}

  async guestInviteCap(eventId: string): Promise<number> {
    const view = await this.occasions?.occasionOf(eventId);
    const occasion = view?.occasion;
    if (occasion?.occasion !== 'party' || occasion.details.guestsCanInvite !== true) return 0;
    return occasion.details.guestInviteMax ?? GUEST_INVITES_DEFAULT;
  }

  async addressGoingOnly(eventId: string): Promise<boolean> {
    const view = await this.occasions?.occasionOf(eventId);
    const occasion = view?.occasion;
    return occasion?.occasion === 'party' && occasion.details.addressGoingOnly === true;
  }

  async withdrawCutoffHours(eventId: string): Promise<number | null> {
    const view = await this.occasions?.occasionOf(eventId);
    const occasion = view?.occasion;
    if (occasion?.occasion !== 'game') return null;
    return occasion.details.withdrawCutoffHours ?? null;
  }

  async factsFor(eventId: string): Promise<EventRsvpFacts | undefined> {
    const row = await this.store.findById(eventId);
    return row === undefined ? undefined : factsOf(row);
  }

  async visibleTo(viewerId: string | null, eventId: string): Promise<EventRsvpFacts | undefined> {
    const row = await this.store.findById(eventId);
    if (row === undefined) return undefined;
    return (await this.access.canView(viewerId, row)) ? factsOf(row) : undefined;
  }

  async roleOf(userId: string, eventId: string): Promise<EventRsvpRole> {
    const row = await this.store.findById(eventId);
    if (row === undefined) return 'none';
    if (await this.access.canEdit(userId, row)) return 'editor';
    return (await this.store.isHost(eventId, userId)) ? 'host' : 'none';
  }

  async meetupParticipants(eventId: string): Promise<readonly MeetupParticipantGuest[]> {
    const event = await this.store.findById(eventId);
    if (event === undefined) return [];
    const rows = await this.store.participantsFor(eventId);
    return rows
      .filter((row) => row.userId === null || row.userId !== event.organizerUserId)
      .map((row) => ({
        participantId: row.id,
        userId: row.userId,
        name: row.name,
        status:
          row.status === 'Accepted'
            ? 'going'
            : row.status === 'Rejected'
              ? 'declined'
              : row.inviteTokenHash === null
                ? 'invited'
                : 'sent',
      }));
  }
}

function factsOf(row: EventRow): EventRsvpFacts {
  return {
    eventId: row.id,
    type: row.type,
    status: row.status,
    groupId: row.groupId,
    organizerUserId: row.organizerUserId,
    title: row.title,
    startsAt: row.startsAt,
    durationMin: row.durationMin,
    timezone: row.timezone,
    cancelReason: row.cancelReason,
    isPaid: row.isPaid,
    currency: row.currency,
  };
}
