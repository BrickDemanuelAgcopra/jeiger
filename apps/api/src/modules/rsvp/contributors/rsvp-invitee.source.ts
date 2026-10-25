/**
 * People who said Yes to the organizer's other events, for the event invitee
 * picker (TASK-170 · `EVT-11`; PRD §12 q1266). The event module adds its own
 * past participants under the same `past_guests` kind. Registered into
 * `InviteeSourceRegistry`, injected by nothing.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { InviteeSourceRegistry } from '../../event/invitees/invitee-source.registry.js';
import { RsvpStore } from '../rsvp.store.js';

@Injectable()
export class RsvpInviteeSource implements OnModuleInit {
  constructor(
    private readonly registry: InviteeSourceRegistry,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'rsvp.going',
      source: 'past_guests',
      suggest: async (query) => {
        const ids = await this.store.goingUserIdsAcross(query.organizedEventIds, query.limit);
        return ids.filter((id) => id !== query.userId);
      },
    });
  }
}
