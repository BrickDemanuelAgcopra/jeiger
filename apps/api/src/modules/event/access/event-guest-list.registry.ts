/**
 * Who is on a Meetup's guest list — TASK-258b (`EVT-24`, PRD §12 q1486).
 *
 * A **private** event opens only to its hosts, its participants and the guests
 * on its list. The event module knows the first two; the guest list is the
 * rsvp module's, which registers the one source here on start (the
 * `MeetupAddressGateRegistry` arrangement — the event module may not import
 * it). With no source registered nobody is on a list, and a source that throws
 * answers "not on it": a private event fails closed.
 */

import { Injectable, Logger } from '@nestjs/common';

import type { AddressViewer } from './meetup-address-gate.registry.js';

export interface EventGuestListSource {
  includes(eventId: string, viewer: NonNullable<AddressViewer>): Promise<boolean>;
}

@Injectable()
export class EventGuestListRegistry {
  private readonly logger = new Logger(EventGuestListRegistry.name);
  private source: EventGuestListSource | undefined;

  register(source: EventGuestListSource): void {
    if (this.source !== undefined)
      this.logger.warn('the event guest list was registered twice; keeping the later one');
    this.source = source;
  }

  async includes(eventId: string, viewer: AddressViewer): Promise<boolean> {
    if (this.source === undefined || viewer === null) return false;
    try {
      return await this.source.includes(eventId, viewer);
    } catch (error) {
      this.logger.warn(
        `the guest list failed for ${eventId}; treating the viewer as not on it: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }
}
