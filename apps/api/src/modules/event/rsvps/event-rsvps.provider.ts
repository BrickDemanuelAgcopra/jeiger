/**
 * `EVENT_RSVPS`, answered from `EventStore` and `EventAccess`. See the port for
 * why these answers and no others leave the module.
 */

import { Injectable } from '@nestjs/common';

import { EventAccess } from '../access/event-access.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventStore } from '../event.store.js';
import type { EventRsvpFacts, EventRsvpRole, EventRsvpsPort } from './event-rsvps.port.js';

@Injectable()
export class EventRsvpsProvider implements EventRsvpsPort {
  constructor(
    private readonly store: EventStore,
    private readonly access: EventAccess,
  ) {}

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
