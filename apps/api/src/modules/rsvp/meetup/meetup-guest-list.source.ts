/**
 * The rsvp module's answer to the event module's `EventGuestListRegistry`
 * (TASK-258b · `EVT-24`, PRD §12 q1486): a private Meetup opens to the guests
 * on its list — invited by email, answered through a share link or signed in —
 * by account or by guest pass. Anything but a withdrawn row counts, so an
 * invited guest can open the event to answer it.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { EventGuestListRegistry } from '../../event/access/event-guest-list.registry.js';
import type { AddressViewer } from '../../event/access/meetup-address-gate.registry.js';
import { MeetupGuestService } from './meetup-guest.service.js';

@Injectable()
export class MeetupGuestListSource implements OnModuleInit {
  constructor(
    private readonly registry: EventGuestListRegistry,
    private readonly guests: MeetupGuestService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      includes: async (eventId: string, viewer: NonNullable<AddressViewer>) =>
        this.guests.isOnList(eventId, viewer),
    });
  }
}
