/**
 * The event module's own "past guests" for the invitee picker (TASK-170 ·
 * `EVT-11`; PRD §12 q1266): accounts that were participants of the
 * organizer's other events. `modules/rsvp` adds the people who answered Yes.
 * Registered here, injected by nothing.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { EventStore } from '../event.store.js';
import { InviteeSourceRegistry } from './invitee-source.registry.js';

@Injectable()
export class EventInviteeSource implements OnModuleInit {
  constructor(
    private readonly registry: InviteeSourceRegistry,
    private readonly store: EventStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'event.participants',
      source: 'past_guests',
      suggest: async (query) =>
        this.store.pastParticipantUserIds(query.userId, query.eventId, query.limit),
    });
  }
}
