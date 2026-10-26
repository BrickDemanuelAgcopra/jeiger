/**
 * The rsvp module's answer to the event module's `MeetupAddressGateRegistry`
 * (TASK-173 · q1276): a Meetup's street address is for its hosts, its
 * accepted cost-share participants and the guests who answered — while
 * `meetup_rsvp` is on. Off, nobody can answer, so the address shows as it
 * always did.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import {
  MeetupAddressGateRegistry,
  type AddressViewer,
} from '../../event/access/meetup-address-gate.registry.js';
import { FlagsService } from '../../flags/flags.service.js';
import { MeetupGuestService } from './meetup-guest.service.js';

@Injectable()
export class MeetupAddressGate implements OnModuleInit {
  constructor(
    private readonly registry: MeetupAddressGateRegistry,
    private readonly guests: MeetupGuestService,
    private readonly flags: FlagsService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      allows: async (eventId: string, viewer: AddressViewer) => {
        if (!(await this.flags.isOn('meetup_rsvp'))) return true;
        return this.guests.seesAddress(eventId, viewer);
      },
    });
  }
}
