/**
 * "Who will be there" (`RSVP-1`; feature map §14 row 3: "full for premium,
 * limited for free"; ADR-056 §5).
 *
 * Three levels of detail, decided once in {@link AttendeeListService.detailFor}
 * and shared with the insights:
 *
 * | Viewer | Detail | Sees |
 * |---|---|---|
 * | an editor or a host of the event | `organizer` | every RSVP whatever its status, guests and answers |
 * | anyone who may see the event and holds `attendee_list.full` | `full` | every Yes and Maybe, name and guests |
 * | anyone else who may see the event | `limited` | the counts and the first `rsvp.limited_attendee_preview` names, plus `upgradePath` |
 *
 * `attendee_list.full` is asked **as a peek** — it is a boolean, and a list
 * render must never spend anything. **No plan name is read here**: the same
 * resolver the guard uses decides, and the refusal's `upgradePath` is handed on
 * so the client renders the same upgrade prompt a gated route would.
 *
 * Answers never leave at `full` or `limited`: an attendee answered the organizer,
 * not the room.
 */

import { Inject, Injectable } from '@nestjs/common';
import type {
  AttendeeListDetail,
  AttendeeListView,
  AttendeeView,
  Decision,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { rsvpNotFound } from '../rsvp-errors.js';
import { RsvpStore } from '../rsvp.store.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';

export interface ViewerDetail {
  readonly detail: AttendeeListDetail;
  /** The refusal, at `limited` detail. */
  readonly decision?: Decision;
}

@Injectable()
export class AttendeeListService {
  constructor(
    private readonly store: RsvpStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly resolver: EntitlementResolver,
    private readonly config: ConfigStore,
  ) {}

  /** How much this viewer sees, or a 404 when they may not see the event at all. */
  async detailFor(actor: RsvpActor, eventId: string): Promise<ViewerDetail> {
    if ((await this.events.visibleTo(actor.userId, eventId)) === undefined) throw rsvpNotFound();
    const role = await this.events.roleOf(actor.userId, eventId);
    if (role !== 'none') return { detail: 'organizer' };

    const decision = await this.resolver.can(actor.entitlement, 'attendee_list.full', {
      consume: false,
    });
    return decision.allowed ? { detail: 'full' } : { detail: 'limited', decision };
  }

  async list(actor: RsvpActor, eventId: string): Promise<AttendeeListView> {
    const { detail, decision } = await this.detailFor(actor, eventId);

    const [settings, counts] = await Promise.all([
      this.store.settingsFor(eventId),
      this.store.counts(eventId),
    ]);
    const base = {
      eventId,
      detail,
      goingCount: counts.going,
      maybeCount: counts.maybe,
      headcount: counts.headcount,
      capacity: settings?.capacity ?? null,
    };

    const rows =
      detail === 'organizer' ? await this.store.allFor(eventId) : await this.store.listed(eventId);
    const shown =
      detail === 'limited'
        ? rows.slice(
            0,
            await this.config.get('rsvp.limited_attendee_preview', configContextOf(actor)),
          )
        : rows;
    const names = await this.names.displayNamesOf(shown.map((row) => row.userId));

    const attendees = shown.map((row) => {
      const attendee: AttendeeView = {
        userId: row.userId,
        displayName: names.get(row.userId) ?? null,
        status: row.status,
        guests: row.guests,
      };
      // Answers are what an attendee told the organizer; nobody else sees them.
      if (detail === 'organizer') attendee.answers = row.answers;
      return attendee;
    });

    const upgradePath =
      decision !== undefined && !decision.allowed ? decision.upgradePath : undefined;
    return { ...base, attendees, ...(upgradePath === undefined ? {} : { upgradePath }) };
  }
}
