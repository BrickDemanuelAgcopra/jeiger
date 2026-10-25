/**
 * The event module's answer to `EVENT_INVITATION_STYLE` (TASK-172 · `EVT-15`).
 * Never throws: an email without a coloured banner is still an invitation.
 */

import { Injectable, Logger } from '@nestjs/common';
import { resolveColours } from '@jeiger/contracts';

import { FlagsService } from '../../flags/flags.service.js';
import { EventStore } from '../event.store.js';
import type {
  EventInvitationStylePort,
  InvitationStyleColours,
} from './event-invitation-style.port.js';
import { InvitationStyleStore } from './invitation-style.store.js';

@Injectable()
export class EventInvitationStyleProvider implements EventInvitationStylePort {
  private readonly logger = new Logger(EventInvitationStyleProvider.name);

  constructor(
    private readonly events: EventStore,
    private readonly styles: InvitationStyleStore,
    private readonly flags: FlagsService,
  ) {}

  async coloursFor(eventId: string): Promise<InvitationStyleColours | null> {
    try {
      const [event, row] = await Promise.all([
        this.events.findById(eventId),
        this.styles.styleOf(eventId),
      ]);
      if (event?.type !== 'meetup' || row === undefined) return null;
      if (!(await this.flags.isOn('invitation_style'))) return null;
      return resolveColours({ palette: row.palette, customHue: row.customHue });
    } catch (error) {
      this.logger.warn(
        `no style colours for ${eventId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }
}
