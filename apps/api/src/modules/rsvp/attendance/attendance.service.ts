/**
 * Attendee QR codes, the scanner and the attendance record — `RSVP-3` (P86a;
 * feature map §14 row 4; ADR-103).
 *
 * > "QR ticket, unique attendee QR, scanner (1h before → 24h after), manual
 * > check-in, statuses (checked-in / no-show / not coming), bulk updates,
 * > attendance history, retention"
 *
 * ## Who may do what
 *
 * An attendee mints their **own** QR and nobody else's. An **editor or a host**
 * scans and marks — `EVENT_RSVPS.roleOf` already distinguishes the two, and
 * `rbac.ts` has described the Event Host as "runs the day: attendee list,
 * check-in, on-the-day messages" since P13. Anybody else gets a 404, never a
 * 403: an event id must not be usable to find out that an event exists.
 *
 * ## The `qr_checkin` flag is asked here
 *
 * It gates no feature key, so the `@Requires` guard never runs it (the P82b
 * rule). It is asked at the two acts that *begin* something — minting a code
 * and scanning one — and **not** on the manual mark or the reads, so an
 * operator switching QR check-in off stops the scanner rather than stranding an
 * organizer halfway through a door list (P81b's rule).
 *
 * ## The window
 *
 * `checkInWindow` is a pure contracts function over the event's own start and
 * duration and the two config offsets, so the scanner screen and the refusal
 * cannot draw different boundaries. Both ends are inclusive, and an event with
 * no start has no window at all rather than an open-ended one.
 *
 * ## Nothing is a no-show until somebody says so
 *
 * `rsvps.attendance` is `null` until an organizer scans or marks. There is no
 * job that turns everybody who was not scanned into a no-show, because "nobody
 * ran a scanner" and "they did not turn up" are different facts and only one of
 * them is about the attendee.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  LISTED_RSVP_STATUSES,
  checkInWindow,
  isWithinCheckInWindow,
  looksLikeAttendeeToken,
  type AttendanceHistory,
  type AttendanceList,
  type AttendanceRow,
  type AttendanceStatus,
  type AttendeeQr,
  type CheckInMethod,
  type CheckInWindow,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { InjectDataSource } from '@nestjs/typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import type { RsvpRow } from '../entities/rsvp.entity.js';
import { RsvpRejectedError, rsvpNotFound } from '../rsvp-errors.js';
import { RsvpEvents } from '../rsvp.events.js';
import { RsvpStore } from '../rsvp.store.js';
import { configContextOf, type RsvpActor } from '../rsvp.types.js';
import { hashAttendeeToken, mintAttendeeToken } from './attendee-token.js';

interface Recorded {
  readonly row: RsvpRow;
  readonly changed: boolean;
}

@Injectable()
export class AttendanceService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: RsvpStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly rsvpEvents: RsvpEvents,
  ) {}

  /*
   * ---------------------------------------------------------------- the person
   */

  /**
   * Mint this account's QR for an event, **replacing** whatever it had.
   *
   * Rotating on every ask is the point (ADR-054, the "shown once" rule): a
   * screenshot somebody forwarded stops working the moment the owner opens
   * their own code again. The token is returned here and nowhere else — only
   * its SHA-256 is stored.
   */
  async mintQr(actor: RsvpActor, eventId: string, now: Date = new Date()): Promise<AttendeeQr> {
    const facts = await this.events.visibleTo(actor.userId, eventId);
    if (facts === undefined) throw rsvpNotFound();
    if (!(await this.flagOn(actor))) {
      throw new RsvpRejectedError('checkin_unavailable', 'Check-in is not available.');
    }

    const rsvp = await this.store.find(eventId, actor.userId);
    if (rsvp === undefined || !isListed(rsvp)) {
      throw new RsvpRejectedError(
        'checkin_not_attending',
        'You need an RSVP on this event to have a code.',
      );
    }

    const minted = mintAttendeeToken();
    await this.dataSource.transaction(async (manager) => {
      await this.store.update(rsvp.id, { qrTokenHash: minted.hash, qrIssuedAt: now }, manager);
    });

    const window = await this.windowFor(facts, actor);
    return {
      eventId,
      token: minted.token,
      issuedAt: now.toISOString(),
      opensAt: window?.opensAt.toISOString() ?? null,
      closesAt: window?.closesAt.toISOString() ?? null,
    };
  }

  /** This account's own attendance history (feature map §14 row 4). */
  async historyOf(userId: string, limit: number, offset: number): Promise<AttendanceHistory> {
    const page = await this.store.attendanceHistoryOf(userId, limit, offset);
    return {
      items: page.items.flatMap((row) =>
        row.attendance === null || row.attendanceAt === null
          ? []
          : [
              {
                eventId: row.eventId,
                attendance: row.attendance,
                attendanceAt: row.attendanceAt.toISOString(),
              },
            ],
      ),
      total: page.total,
    };
  }

  /*
   * ------------------------------------------------------------ the organizer
   */

  /** Check somebody in from their scanned code. */
  async scan(
    actor: RsvpActor,
    eventId: string,
    token: string,
    now: Date = new Date(),
  ): Promise<AttendanceRow> {
    const facts = await this.loadStaffed(actor.userId, eventId);
    if (!(await this.flagOn(actor))) {
      throw new RsvpRejectedError('checkin_unavailable', 'Check-in is not available.');
    }
    await this.assertWindow(facts, actor, now);

    // Refused on its shape before any lookup, so a scanner pointed at a QR code
    // from somewhere else costs a regular expression rather than a query.
    if (!looksLikeAttendeeToken(token)) {
      throw new RsvpRejectedError('checkin_unknown_token', 'That code is not one of ours.');
    }
    // Scoped to its event: a real token under another event's id is a forged
    // token (ADR-054), and answers the same as one that never existed.
    const rsvp = await this.store.rsvpByQrHash(eventId, hashAttendeeToken(token));
    if (rsvp === undefined) {
      throw new RsvpRejectedError('checkin_unknown_token', 'That code is not one of ours.');
    }

    const recorded = await this.record(facts, rsvp.userId, 'checked_in', 'qr', actor.userId, now);
    return this.rowOf(recorded.row, await this.nameOf(recorded.row.userId));
  }

  /**
   * Mark one person or five hundred — feature map §14's "manual check-in" and
   * "bulk updates" are the same decision applied to a different number of
   * people, and two code paths would be two places for the window rule to
   * drift.
   *
   * `status: null` clears a mistake: the column goes back to `null` and an
   * `undone` row joins the history, because a check-in that can be silently
   * erased is not a record of anything.
   */
  async mark(
    actor: RsvpActor,
    eventId: string,
    userIds: readonly string[],
    status: AttendanceStatus | null,
    now: Date = new Date(),
  ): Promise<AttendanceList> {
    const facts = await this.loadStaffed(actor.userId, eventId);
    await this.assertWindow(facts, actor, now);

    const wanted = [...new Set(userIds)];
    for (const userId of wanted) {
      // Sequential: each is its own transaction, and a failure should stop at
      // the first rather than leave a door list half marked with no way to know
      // where it stopped.
      // oxlint-disable-next-line no-await-in-loop
      await this.record(facts, userId, status, 'bulk', actor.userId, now);
    }
    return this.list(actor, eventId, now);
  }

  /** The door list: who is expected, who has been seen, who has not. */
  async list(actor: RsvpActor, eventId: string, now: Date = new Date()): Promise<AttendanceList> {
    const facts = await this.loadStaffed(actor.userId, eventId);
    const window = await this.windowFor(facts, actor);
    const rows = await this.store.listed(eventId);
    const names = await this.names.displayNamesOf([...new Set(rows.map((row) => row.userId))]);
    const counts = await this.store.attendanceCounts(eventId);

    return {
      eventId,
      opensAt: window?.opensAt.toISOString() ?? null,
      closesAt: window?.closesAt.toISOString() ?? null,
      scannerOpen: isWithinCheckInWindow(window, now),
      checkedInCount: counts.checkedIn,
      noShowCount: counts.noShow,
      undecidedCount: counts.undecided,
      rows: rows.map((row) => this.rowOf(row, names.get(row.userId) ?? null)),
    };
  }

  /*
   * ------------------------------------------------------------------ helpers
   */

  /**
   * One write and one history row, in one transaction.
   *
   * No event lock: attendance changes no headcount, so there is nothing to
   * serialise across rows — the row itself is the whole of the state.
   */
  private async record(
    facts: EventRsvpFacts,
    userId: string,
    status: AttendanceStatus | null,
    method: CheckInMethod,
    actorId: string,
    now: Date,
  ): Promise<Recorded> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const rsvp = await this.store.find(facts.eventId, userId, manager);
      if (rsvp === undefined || !isListed(rsvp)) {
        throw new RsvpRejectedError(
          'checkin_not_attending',
          'That account is not on the attendee list.',
          { userId },
        );
      }
      if (rsvp.attendance === status) return { row: rsvp, changed: false };

      const row = await this.store.update(
        rsvp.id,
        status === null
          ? {
              attendance: null,
              attendanceAt: null,
              attendanceMethod: null,
              attendanceBy: actorId,
            }
          : {
              attendance: status,
              attendanceAt: now,
              attendanceMethod: method,
              attendanceBy: actorId,
            },
        manager,
      );
      await this.append(manager, row, status, method, actorId, now);
      return { row, changed: true };
    });

    if (outcome.changed) {
      await this.rsvpEvents.attendanceRecorded({
        rsvpId: outcome.row.id,
        eventId: outcome.row.eventId,
        userId: outcome.row.userId,
        attendance: outcome.row.attendance,
        method,
        actorId,
      });
    }
    return outcome;
  }

  private async append(
    manager: EntityManager,
    row: RsvpRow,
    status: AttendanceStatus | null,
    method: CheckInMethod,
    actorId: string,
    now: Date,
  ): Promise<void> {
    await this.store.insertCheckIn(
      {
        eventId: row.eventId,
        rsvpId: row.id,
        userId: row.userId,
        action: status ?? 'undone',
        method,
        guests: row.guests,
        recordedBy: actorId,
        recordedAt: now,
      },
      manager,
    );
  }

  /** An editor or a host. Anybody else is a 404. */
  private async loadStaffed(userId: string, eventId: string): Promise<EventRsvpFacts> {
    if ((await this.events.roleOf(userId, eventId)) === 'none') throw rsvpNotFound();
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) throw rsvpNotFound();
    return facts;
  }

  private async windowFor(facts: EventRsvpFacts, actor: RsvpActor): Promise<CheckInWindow | null> {
    const context = configContextOf(actor);
    const [before, after] = await Promise.all([
      this.config.get('rsvp.checkin_opens_before_minutes', context),
      this.config.get('rsvp.checkin_closes_after_minutes', context),
    ]);
    return checkInWindow(facts.startsAt, facts.durationMin, before, after);
  }

  private async assertWindow(facts: EventRsvpFacts, actor: RsvpActor, now: Date): Promise<void> {
    const window = await this.windowFor(facts, actor);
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
  private async flagOn(actor: RsvpActor): Promise<boolean> {
    try {
      return await this.flags.isOn('qr_checkin', actor.flags);
    } catch {
      return false;
    }
  }

  private async nameOf(userId: string): Promise<string | null> {
    return (await this.names.displayNamesOf([userId])).get(userId) ?? null;
  }

  private rowOf(row: RsvpRow, displayName: string | null): AttendanceRow {
    return {
      userId: row.userId,
      displayName,
      rsvpStatus: row.status,
      guests: row.guests,
      attendance: row.attendance,
      attendanceAt: row.attendanceAt?.toISOString() ?? null,
      method: row.attendanceMethod,
    };
  }
}

function isListed(row: RsvpRow): boolean {
  return (LISTED_RSVP_STATUSES as readonly string[]).includes(row.status);
}
