/**
 * Who is shown an online event's meeting link (`EVT-8`; feature map §11 "hide
 * link until RSVP"; Super Admin "privacy rule"). P49's second acceptance
 * criterion, **link hidden until RSVP**; `event-online.test.ts` pins it.
 *
 * ## One decision, every surface
 *
 * The event page, the `.ics` export, the personal feed and the Google Calendar
 * copy all ask `accessFor`, so "hidden until RSVP" cannot be true on the page and
 * false in a calendar file. Lists (the calendar, the directory) never carry the
 * bundle at all.
 *
 * | viewer | link hidden | link not hidden |
 * |---|---|---|
 * | the organizer or an editor | shown (`organizer`) | shown |
 * | a host | shown (`host`) | shown |
 * | a Yes/Maybe RSVP, or an accepted invitation | shown (`attendee`) | shown |
 * | anybody else who may see the event, signed in or not | `rsvp_required` | shown (`public`) |
 *
 * "Hidden" is `event.online_link_policy = always_hidden`, or the organizer's own
 * `online_link_hidden` (q274). RSVPs are the rsvp module's rows and arrive through
 * `EventAttendanceRegistry`; an accepted cost-share invitation is this module's
 * `event_participants`. **A contributor that throws is left out**, so an RSVP
 * outage hides a link rather than revealing one.
 *
 * The caller has already decided the viewer may *see* the event (`EventAccess`):
 * this answers only how much of its online half they see.
 */

import { Injectable } from '@nestjs/common';
import {
  isOnlineLinkHidden,
  type OnlineAccessReason,
  type OnlineAccessView,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventAttendanceRegistry } from '../calendar/event-attendance.registry.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventStore } from '../event.store.js';
import { EventConfigContext } from '../lifecycle/event-config-context.js';

@Injectable()
export class EventOnlineAccess {
  constructor(
    private readonly access: EventAccess,
    private readonly store: EventStore,
    private readonly attendance: EventAttendanceRegistry,
    private readonly config: ConfigStore,
    private readonly contexts: EventConfigContext,
  ) {}

  /** The online half of this event for this viewer; `null` for an in-person event. */
  async accessFor(viewerId: string | null, event: EventRow): Promise<OnlineAccessView | null> {
    if (event.format === 'in_person') return null;

    const policy = await this.config.get(
      'event.online_link_policy',
      await this.contexts.forLocation(event.locationId),
    );
    const linkHidden = isOnlineLinkHidden(policy, event.onlineLinkHidden);
    const reason = await this.reasonFor(viewerId, event, linkHidden);
    const granted = reason !== 'rsvp_required';

    return {
      provider: event.onlineProvider,
      linkHidden,
      reason,
      url: granted ? event.onlineUrl : null,
      password: granted ? event.onlinePassword : null,
      instructions: granted ? event.onlineInstructions : null,
    };
  }

  private async reasonFor(
    viewerId: string | null,
    event: EventRow,
    linkHidden: boolean,
  ): Promise<OnlineAccessReason> {
    if (viewerId !== null) {
      if (await this.access.canEdit(viewerId, event)) return 'organizer';
      if (await this.store.isHost(event.id, viewerId)) return 'host';
    }
    if (!linkHidden) return 'public';
    if (viewerId !== null && (await this.hasRsvped(viewerId, event))) return 'attendee';
    return 'rsvp_required';
  }

  /** A Yes or Maybe RSVP, or an accepted cost-share invitation. */
  private async hasRsvped(userId: string, event: EventRow): Promise<boolean> {
    const participant = await this.store.findParticipantByUser(event.id, userId);
    if (participant?.status === 'Accepted') return true;
    return (await this.attendance.eventIdsFor(userId)).includes(event.id);
  }
}
