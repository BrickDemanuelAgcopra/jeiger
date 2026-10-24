/**
 * The rsvp module's answer to `MeetupMediaGateRegistry` (TASK-175 · `EVT-16`;
 * PRD §12 q1283): on a Meetup with `meetup_rsvp` and `meetup_guest_media` on,
 * a signed-in guest whose answer is Going, Maybe, PendingApproval or Approved
 * — or an accepted cost-share participant — may add photos while the hosts'
 * switch (`guest_uploads_enabled`) is on; nobody else who is not a host.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ADDRESS_STATUSES, type MeetupGuestStatus } from '@jeiger/contracts';

import {
  MeetupMediaGateRegistry,
  type MeetupMediaGate,
  type MeetupMediaVerdict,
} from '../../event/access/meetup-media-gate.registry.js';
import {
  EVENT_MEETUP_PARTICIPANTS,
  EVENT_RSVPS,
  type EventMeetupParticipantsPort,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { RsvpStore } from '../rsvp.store.js';
import { MeetupGuestStore } from './meetup-guest.store.js';

const ANSWERED: ReadonlySet<MeetupGuestStatus> = new Set(ADDRESS_STATUSES);

@Injectable()
export class MeetupMediaGateContributor implements MeetupMediaGate, OnModuleInit {
  constructor(
    private readonly registry: MeetupMediaGateRegistry,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(EVENT_MEETUP_PARTICIPANTS) private readonly participants: EventMeetupParticipantsPort,
    private readonly flags: FlagsService,
    private readonly rsvps: RsvpStore,
    private readonly guests: MeetupGuestStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async decide(userId: string, eventId: string): Promise<MeetupMediaVerdict> {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined || facts.type !== 'meetup') return 'abstain';
    const [rsvp, media] = await Promise.all([
      this.flags.isOn('meetup_rsvp'),
      this.flags.isOn('meetup_guest_media'),
    ]);
    if (!rsvp || !media) return 'abstain';
    const settings = await this.rsvps.settingsFor(eventId);
    if (settings !== undefined && !settings.guestUploads) return 'deny';
    const guest = await this.guests.byUser(eventId, userId);
    if (guest !== undefined && ANSWERED.has(guest.status)) return 'allow';
    const mirrored = await this.participants.meetupParticipants(eventId);
    return mirrored.some((row) => row.userId === userId && row.status === 'going')
      ? 'allow'
      : 'deny';
  }
}
