/**
 * Checking in a Meetup's guests on the day (TASK-223 · `RSVP-3` for
 * `event_guests`; PRD §12 q1343; PDD §8.13).
 *
 * `AttendanceService` runs the door for `rsvps`; a Meetup's guests are
 * `event_guests` rows (q1274), so they had a live page, reminders and an
 * address but no code and no door. This is the same door for them, built from
 * the same pieces so the two cannot drift:
 *
 * - **the code** is `RSVP-3`'s ADR-054 credential (`mintAttendeeToken`): only
 *   its SHA-256 is stored and every ask replaces it, so a forwarded screenshot
 *   stops working. A guest asks signed in, or with the guest pass the live page
 *   holds — an emailed invitee's invitation token is their pass (q1277);
 * - **the window** is `checkInWindow` over the same two config rules;
 * - **who runs the door** is `EVENT_RSVPS.roleOf` — editors and co-hosts —
 *   and anybody else gets the 404 a missing event gets;
 * - **`qr_checkin`** is asked where something *begins* — minting, scanning —
 *   and not on the manual mark or undo, `RSVP-3`'s rule.
 *
 * Only a Going or Approved guest (`MEETUP_CHECK_IN_STATUSES`) has a code or
 * can be checked in. One check-in per guest row: the +1s come with them.
 * A second scan changes nothing and says so, with the first time.
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  checkInWindow,
  isWithinCheckInWindow,
  looksLikeAttendeeToken,
  meetupGuestMayCheckIn,
  type AttendeeQr,
  type CheckInWindow,
  type ConfigContext,
  type FlagContext,
  type MeetupCheckIn,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { hashAttendeeToken, mintAttendeeToken } from '../attendance/attendee-token.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import type { MeetupGuestRow } from './meetup-guest.entity.js';
import { hashPass, rowView, type GuestIdentity } from './meetup-guest.service.js';
import { MeetupGuestStore } from './meetup-guest.store.js';

@Injectable()
export class MeetupCheckInService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly guests: MeetupGuestStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
  ) {}

  /*
   * ----------------------------------------------------------------- the guest
   */

  /**
   * Mint this guest's code, replacing whatever they had. Returned here and
   * nowhere else.
   */
  async mintQr(
    identity: GuestIdentity,
    eventId: string,
    flags: FlagContext,
    config: ConfigContext,
    now: Date = new Date(),
  ): Promise<AttendeeQr> {
    const event = await this.meetup(eventId);
    if (!(await this.flagOn('meetup_rsvp', flags))) throw rsvpNotFound();
    if (!(await this.flagOn('qr_checkin', flags))) {
      throw new RsvpRejectedError('checkin_unavailable', 'Check-in is not available.');
    }
    const guest =
      identity.kind === 'user'
        ? await this.guests.byUser(eventId, identity.userId)
        : await this.guests.byPass(eventId, hashPass(identity.pass), now);
    if (guest === undefined || !meetupGuestMayCheckIn(guest.status)) {
      throw new RsvpRejectedError(
        'checkin_not_attending',
        'Only a guest who is going has a code for this event.',
      );
    }

    const minted = mintAttendeeToken();
    await this.dataSource.transaction(async (manager) => {
      await this.guests.update(guest.id, { qrTokenHash: minted.hash, qrIssuedAt: now }, manager);
    });
    const window = await this.windowFor(event, config);
    return {
      eventId,
      token: minted.token,
      issuedAt: now.toISOString(),
      opensAt: window?.opensAt.toISOString() ?? null,
      closesAt: window?.closesAt.toISOString() ?? null,
    };
  }

  /*
   * ----------------------------------------------------------------- the hosts
   */

  /** Check a guest in from their scanned code. */
  async scan(
    actor: RsvpActor,
    eventId: string,
    token: string,
    now: Date = new Date(),
  ): Promise<MeetupCheckIn> {
    const event = await this.staffed(actor.userId, eventId);
    if (!(await this.flagOn('qr_checkin', actor.flags))) {
      throw new RsvpRejectedError('checkin_unavailable', 'Check-in is not available.');
    }
    await this.assertWindow(event, configContextOf(actor), now);
    // Refused on its shape before any lookup, as `RSVP-3`'s scanner does.
    if (!looksLikeAttendeeToken(token)) throw unknownToken();
    // Scoped to its event: a real code under another event's id answers the
    // same as one that never existed (ADR-054).
    const found = await this.guests.byQrHash(eventId, hashAttendeeToken(token));
    if (found === undefined) throw unknownToken();
    return this.record(eventId, found.id, actor.userId, 'qr', now);
  }

  /** A host's Check in beside the guest's name — no code needed. */
  async checkIn(
    actor: RsvpActor,
    eventId: string,
    guestId: string,
    now: Date = new Date(),
  ): Promise<MeetupCheckIn> {
    const event = await this.staffed(actor.userId, eventId);
    await this.assertWindow(event, configContextOf(actor), now);
    return this.record(eventId, guestId, actor.userId, 'manual', now);
  }

  /** Undo a mistake: the guest is back to not checked in. */
  async undo(
    actor: RsvpActor,
    eventId: string,
    guestId: string,
    now: Date = new Date(),
  ): Promise<MeetupCheckIn> {
    const event = await this.staffed(actor.userId, eventId);
    await this.assertWindow(event, configContextOf(actor), now);
    return this.dataSource.transaction(async (manager) => {
      const guest = await this.lockGuest(eventId, guestId, manager);
      if (guest.checkedInAt === null) return { guest: rowView(guest), alreadyCheckedIn: false };
      const patch = { checkedInAt: null, checkInMethod: null, checkedInBy: actor.userId };
      await this.guests.update(guest.id, patch, manager);
      return { guest: rowView({ ...guest, ...patch }), alreadyCheckedIn: false };
    });
  }

  /*
   * ------------------------------------------------------------------ helpers
   */

  /** One check-in per guest, under the row lock: a second one changes nothing. */
  private async record(
    eventId: string,
    guestId: string,
    actorId: string,
    method: 'qr' | 'manual',
    now: Date,
  ): Promise<MeetupCheckIn> {
    return this.dataSource.transaction(async (manager) => {
      const guest = await this.lockGuest(eventId, guestId, manager);
      if (!meetupGuestMayCheckIn(guest.status)) {
        throw new RsvpRejectedError(
          'checkin_not_attending',
          'That guest is not going, so they cannot be checked in.',
          { guestId },
        );
      }
      if (guest.checkedInAt !== null) return { guest: rowView(guest), alreadyCheckedIn: true };
      const patch = { checkedInAt: now, checkInMethod: method, checkedInBy: actorId };
      await this.guests.update(guest.id, patch, manager);
      return { guest: rowView({ ...guest, ...patch }), alreadyCheckedIn: false };
    });
  }

  private async lockGuest(
    eventId: string,
    guestId: string,
    manager: EntityManager,
  ): Promise<MeetupGuestRow> {
    const guest = await this.guests.lockById(eventId, guestId, manager);
    if (guest === undefined) throw rsvpNotFound();
    return guest;
  }

  /** A Meetup, or the 404 anything else gets. */
  private async meetup(eventId: string): Promise<EventRsvpFacts> {
    const event = await this.events.factsFor(eventId);
    if (event?.type !== 'meetup') throw rsvpNotFound();
    return event;
  }

  /** An editor or a co-host of a Meetup whose RSVPs are open. Anybody else is a 404. */
  private async staffed(userId: string, eventId: string): Promise<EventRsvpFacts> {
    if ((await this.events.roleOf(userId, eventId)) === 'none') throw rsvpNotFound();
    const event = await this.meetup(eventId);
    if (!(await this.flagOn('meetup_rsvp', {}))) throw rsvpNotFound();
    return event;
  }

  private async windowFor(
    event: EventRsvpFacts,
    context: ConfigContext,
  ): Promise<CheckInWindow | null> {
    const [before, after] = await Promise.all([
      this.config.get('rsvp.checkin_opens_before_minutes', context),
      this.config.get('rsvp.checkin_closes_after_minutes', context),
    ]);
    return checkInWindow(event.startsAt, event.durationMin, before, after);
  }

  private async assertWindow(
    event: EventRsvpFacts,
    context: ConfigContext,
    now: Date,
  ): Promise<void> {
    const window = await this.windowFor(event, context);
    if (window === null) {
      throw new RsvpRejectedError(
        'checkin_not_open',
        'This event has no start time, so there is nothing to check in to.',
      );
    }
    if (isWithinCheckInWindow(window, now)) return;
    const early = now.getTime() < window.opensAt.getTime();
    throw new RsvpRejectedError(
      early ? 'checkin_not_open' : 'checkin_closed',
      early ? 'Check-in has not opened yet.' : 'Check-in for this event has closed.',
      { opensAt: window.opensAt.toISOString(), closesAt: window.closesAt.toISOString() },
    );
  }

  /** Fails **closed**: an unreadable flag is a capability that is not available. */
  private async flagOn(key: 'qr_checkin' | 'meetup_rsvp', context: FlagContext): Promise<boolean> {
    try {
      return await this.flags.isOn(key, context);
    } catch {
      return false;
    }
  }
}

function unknownToken(): RsvpRejectedError {
  return new RsvpRejectedError('checkin_unknown_token', 'That code is not one of ours.');
}
