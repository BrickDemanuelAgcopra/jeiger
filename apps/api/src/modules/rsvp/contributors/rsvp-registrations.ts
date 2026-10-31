/**
 * The RSVP module's registrations into other modules' registries — each a
 * provider that does its work in `onModuleInit` and is injected by nothing.
 *
 * | Registry | Owner | What it answers |
 * |---|---|---|
 * | `DataRightsRegistry` | infra | erase and export an account's RSVPs (`AUTH-6`) |
 * | `ProfileStatRegistry` | profile | `rsvp_count`, the number P16 left to P48 |
 * | `EventAttendanceRegistry` | event | which events an account said Yes or Maybe to, for the calendar — and, from P87c, the inverse (`attendingAmong`) Instant Match asks |
 * | `GroupSignalRegistry` | group | P50: a group's standing Yes answers, for §10's statistics |
 * | `ProfileStatRegistry` | profile | P86a: `events_attended`, the events somebody was recorded at |
 *
 * **Erasure deletes the person's RSVPs, their queue entries and their
 * attendance history, and forgets them** as an organizer who added or removed
 * somebody, set an event's limits, took somebody off a queue or recorded a
 * check-in; the other attendees' rows stay. `RsvpModule` is in
 * `api-worker.module.ts`, which is what makes the erasure registration reach the
 * sweep — and the one interface `DataRightsRegistry` takes is what stops a
 * module erasing one of its tables and forgetting the other two.
 *
 * **`rsvp_count` counts standing Yes answers** — events a person said Yes to and
 * was not removed from or cancelled on (q267). P86a's check-in now records who
 * went, and it is a **second** statistic (`events_attended`) rather than a new
 * meaning for the first: quietly changing what a published number counts is
 * worse than adding one that says what it means. Neither is displayed until
 * `profile.visible_stats` names it.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { FormAnswerValue } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { EventAttendanceRegistry } from '../../event/calendar/event-attendance.registry.js';
import {
  GroupSignalRegistry,
  type GroupSignalContributor,
  type GroupSignals,
} from '../../group/signals/group-signal.registry.js';
import { ProfileStatRegistry } from '../../profile/stats/profile-stat.registry.js';
import { RsvpStore } from '../rsvp.store.js';
import { MeetupGuestStore } from '../meetup/meetup-guest.store.js';

export interface RsvpExport {
  readonly eventId: string;
  readonly status: string;
  readonly guests: number;
  /** P100d: a string, a tick, or a multi-select's list (`FormAnswerValue`). */
  readonly answers: readonly { readonly questionId: string; readonly value: FormAnswerValue }[];
  readonly respondedAt: string;
}

/** One queue entry, as its owner receives it (`AUTH-6`). */
export interface WaitlistExport {
  readonly eventId: string;
  readonly status: string;
  readonly guests: number;
  readonly joinedAt: string;
  readonly offeredAt: string | null;
  readonly resolvedAt: string | null;
}

/** One line of the attendance history. */
export interface CheckInExport {
  readonly eventId: string;
  readonly action: string;
  readonly method: string;
  readonly recordedAt: string;
}

/** TASK-173: a Meetup this account answered (never its position in a queue). */
export interface MeetupGuestExport {
  readonly eventId: string;
  readonly status: string;
  readonly plusOnes: number;
  readonly answers: unknown;
  readonly firstRsvpAt: string;
  /** TASK-223 (q1343): when the hosts checked them in, if they did. */
  readonly checkedInAt: string | null;
}

export interface RsvpExportSection {
  readonly rsvps: RsvpExport[];
  readonly waitlistEntries: WaitlistExport[];
  readonly checkIns: CheckInExport[];
  readonly meetupGuests: MeetupGuestExport[];
}

@Injectable()
export class RsvpDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: RsvpStore,
    private readonly meetupGuests: MeetupGuestStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'rsvp',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string): Promise<ErasureOutcome> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const erased = await this.store.erase(userId, manager);
      // TASK-173: the Meetups this account answered as itself.
      const guests = await this.meetupGuests.deleteForUser(userId, manager);
      return { ...erased, deleted: erased.deleted + guests };
    });
    return { removed: { postgres: outcome.deleted }, retained: { postgres: outcome.forgotten } };
  }

  async exportFor(userId: string): Promise<RsvpExportSection> {
    const [rows, queued, checkIns, guests] = await Promise.all([
      this.store.ofUser(userId),
      this.store.waitlistEntriesOfUser(userId),
      this.store.checkInsOfUser(userId),
      this.meetupGuests.ofUser(userId),
    ]);
    return {
      meetupGuests: guests.map((row) => ({
        eventId: row.eventId,
        status: row.status,
        plusOnes: row.plusOnes,
        answers: row.answers,
        firstRsvpAt: row.firstRsvpAt.toISOString(),
        checkedInAt: row.checkedInAt?.toISOString() ?? null,
      })),
      rsvps: rows.map((row) => ({
        eventId: row.eventId,
        status: row.status,
        guests: row.guests,
        answers: row.answers,
        respondedAt: row.respondedAt.toISOString(),
      })),
      // No `position`: a place in a queue is a fact about everybody else in it,
      // and it is not this account's to receive.
      waitlistEntries: queued.map((row) => ({
        eventId: row.eventId,
        status: row.status,
        guests: row.guests,
        joinedAt: row.joinedAt.toISOString(),
        offeredAt: row.offeredAt?.toISOString() ?? null,
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
      })),
      checkIns: checkIns.map((row) => ({
        eventId: row.eventId,
        action: row.action,
        method: row.method,
        recordedAt: row.recordedAt.toISOString(),
      })),
    };
  }
}

/**
 * P86a · `RSVP-3`. Events this account was **recorded at**, beside P48's
 * `rsvp_count`.
 *
 * Absent from `profile.visible_stats`' default, so nothing changes on any
 * profile until an administrator adds it — the registry decides what exists and
 * the config row decides what is shown.
 */
@Injectable()
export class RsvpAttendedStatContributor implements OnModuleInit {
  readonly key = 'events_attended';

  constructor(
    private readonly registry: ProfileStatRegistry,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async valueFor(userId: string): Promise<string | null> {
    return String(await this.store.attendedCountOf(userId));
  }
}

@Injectable()
export class RsvpProfileStatContributor implements OnModuleInit {
  readonly key = 'rsvp_count';

  constructor(
    private readonly registry: ProfileStatRegistry,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async valueFor(userId: string): Promise<string | null> {
    return String(await this.store.goingCountOf(userId));
  }
}

@Injectable()
export class RsvpAttendanceContributor implements OnModuleInit {
  readonly name = 'rsvp';

  constructor(
    private readonly registry: EventAttendanceRegistry,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async eventIdsFor(userId: string): Promise<readonly string[]> {
    return this.store.attendingEventIds(userId);
  }

  /**
   * P87c · `EVT-10`: the registry's optional hook, so Instant Match can ask
   * "are these two both on this event's list" without `modules/dating`
   * learning that `rsvps` exists. Both sides read `LISTED_RSVP_STATUSES`.
   */
  async attendingAmong(eventId: string, userIds: readonly string[]): Promise<readonly string[]> {
    return this.store.attendingAmong(eventId, userIds);
  }
}

/** P50 · `GRP-4`. A group's attendance: standing Yes answers across its events. */
@Injectable()
export class RsvpGroupSignalContributor implements GroupSignalContributor, OnModuleInit {
  readonly name = 'rsvp';

  constructor(
    private readonly registry: GroupSignalRegistry,
    private readonly store: RsvpStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async groupSignals(groupId: string): Promise<Partial<GroupSignals>> {
    return { attendance: await this.store.goingCountForGroup(groupId) };
  }
}
