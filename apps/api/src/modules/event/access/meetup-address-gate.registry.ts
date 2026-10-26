/**
 * Who may see a Meetup's street address (TASK-173 · `EVT-20`, `RSVP-7`; PRD
 * §12 q1264, q1276).
 *
 * The event module draws the event; whether a viewer has RSVPed is the rsvp
 * module's to know. The rsvp module registers the one gate here on start (the
 * `InviteeSourceRegistry` arrangement — the event module may not import it).
 * With no gate registered the address shows as it always did, so a deployable
 * without the rsvp module changes nothing.
 *
 * The event read asks only for a Meetup viewer who is not an editor (an
 * editor's organizer view always has it).
 */

import { Injectable, Logger } from '@nestjs/common';

/** Who is looking: an account, a visitor's guest pass, or nobody known. */
export type AddressViewer =
  | { readonly kind: 'user'; readonly userId: string }
  | { readonly kind: 'pass'; readonly pass: string }
  | null;

export interface MeetupAddressGate {
  allows(eventId: string, viewer: AddressViewer): Promise<boolean>;
}

@Injectable()
export class MeetupAddressGateRegistry {
  private readonly logger = new Logger(MeetupAddressGateRegistry.name);
  private gate: MeetupAddressGate | undefined;

  register(gate: MeetupAddressGate): void {
    if (this.gate !== undefined)
      this.logger.warn('the Meetup address gate was registered twice; keeping the later one');
    this.gate = gate;
  }

  /** Fails closed: a gate that throws hides the address rather than showing it. */
  async allows(eventId: string, viewer: AddressViewer): Promise<boolean> {
    if (this.gate === undefined) return true;
    try {
      return await this.gate.allows(eventId, viewer);
    } catch (error) {
      this.logger.warn(
        `the Meetup address gate failed for ${eventId}; hiding the address: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }
}
