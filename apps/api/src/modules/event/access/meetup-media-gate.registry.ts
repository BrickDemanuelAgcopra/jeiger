/**
 * Who may add photos to a Meetup's album (TASK-175 · `EVT-16`; PRD §12 q1283)
 * — asked by the event's media owner, answered by the rsvp module, which owns
 * the guests and the hosts' "Guests may add photos" switch. The address
 * gate's shape (`MeetupAddressGateRegistry`): the event module never reads
 * `event_guests` or `event_rsvp_settings`.
 *
 * `abstain` is "not a Meetup with `meetup_guest_media` on": the album's own
 * rule (organizer, hosts, attendees) applies unchanged. `allow`/`deny` is the
 * Meetup's answer for somebody who is not one of its hosts — the hosts always
 * may.
 */

import { Injectable, Logger } from '@nestjs/common';

export type MeetupMediaVerdict = 'abstain' | 'allow' | 'deny';

export interface MeetupMediaGate {
  decide(userId: string, eventId: string): Promise<MeetupMediaVerdict>;
}

@Injectable()
export class MeetupMediaGateRegistry {
  private readonly logger = new Logger(MeetupMediaGateRegistry.name);
  private gate: MeetupMediaGate | undefined;

  register(gate: MeetupMediaGate): void {
    if (this.gate !== undefined)
      this.logger.warn('the Meetup media gate was registered twice; keeping the later one');
    this.gate = gate;
  }

  /** Fails closed: a gate that throws refuses the upload rather than allowing it. */
  async decide(userId: string, eventId: string): Promise<MeetupMediaVerdict> {
    if (this.gate === undefined) return 'abstain';
    try {
      return await this.gate.decide(userId, eventId);
    } catch (error) {
      this.logger.warn(
        `the Meetup media gate failed for ${eventId}; refusing the upload: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return 'deny';
    }
  }
}
