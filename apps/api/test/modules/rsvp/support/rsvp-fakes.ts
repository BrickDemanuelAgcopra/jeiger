/**
 * In-memory stand-ins for everything `modules/rsvp` reaches for (P48).
 *
 * `FakeRsvpStore` keeps both tables and counts `lockEvent` calls, so a test can
 * assert every headcount-changing write took the lock. `FakeEventRsvps` is the
 * `EVENT_RSVPS` port with editable facts, visibility and roles. The real
 * services run on top; notifications, the queue, the bus and the audit are spies.
 */

import { vi } from 'vitest';
import {
  ACTIVE_EVENT_WAITLIST_STATUSES,
  ATTENDANCE_STATUSES,
  CONFIG_KEYS,
  COUNTED_RSVP_STATUSES,
  LISTED_RSVP_STATUSES,
  SENSITIVE_PROFILE_FIELD_KEYS,
  type AttendanceStatus,
  type Decision,
  type EventWaitlistStatus,
  type FeatureKey,
  type FlagKey,
  type RsvpStatus,
  type SensitiveProfileFieldKey,
} from '@jeiger/contracts';

import { AttendeeInsightsService } from '../../../../src/modules/rsvp/attendees/attendee-insights.service.js';
import { AttendeeListService } from '../../../../src/modules/rsvp/attendees/attendee-list.service.js';
import type {
  CheckInRow,
  RsvpRow,
  RsvpSettingsRow,
  WaitlistEntryRow,
} from '../../../../src/modules/rsvp/entities/rsvp.entity.js';
import { RsvpNotifier } from '../../../../src/modules/rsvp/notifications/rsvp-notifier.service.js';
import { RsvpReminders } from '../../../../src/modules/rsvp/reminders/rsvp-reminders.service.js';
import { AnswersExportService } from '../../../../src/modules/rsvp/forms/answers-export.service.js';
import { RegistrationFormPolicy } from '../../../../src/modules/rsvp/forms/registration-form-policy.service.js';
import { RsvpService } from '../../../../src/modules/rsvp/responding/rsvp.service.js';
import { RsvpEvents } from '../../../../src/modules/rsvp/rsvp.events.js';
import type {
  NewCheckIn,
  NewRsvp,
  NewWaitlistEntry,
  RsvpCounts,
  RsvpPatch,
  SettingsWrite,
  WaitlistPatch,
} from '../../../../src/modules/rsvp/rsvp.store.js';
import { AttendanceService } from '../../../../src/modules/rsvp/attendance/attendance.service.js';
import { WaitlistPromotion } from '../../../../src/modules/rsvp/waitlist/waitlist-promotion.service.js';
import { WaitlistTimers } from '../../../../src/modules/rsvp/waitlist/waitlist-timers.service.js';
import { EventWaitlistService } from '../../../../src/modules/rsvp/waitlist/waitlist.service.js';
import type { RsvpActor } from '../../../../src/modules/rsvp/rsvp.types.js';
import { RsvpSettingsService } from '../../../../src/modules/rsvp/settings/rsvp-settings.service.js';
import type {
  EventRsvpFacts,
  EventRsvpRole,
  EventRsvpsPort,
} from '../../../../src/modules/event/rsvps/event-rsvps.port.js';
import type { PublicProfileAttributes } from '../../../../src/modules/profile/directory/profile-attributes.port.js';

export const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000b001';
export const HOST = 'aaaaaaaa-0000-4000-8000-00000000b002';
export const ALICE = 'aaaaaaaa-0000-4000-8000-00000000b003';
export const BOB = 'aaaaaaaa-0000-4000-8000-00000000b004';
export const CAROL = 'aaaaaaaa-0000-4000-8000-00000000b005';
export const STRANGER = 'aaaaaaaa-0000-4000-8000-00000000b006';
export const EVENT = 'eeeeeeee-0000-4000-8000-00000000b001';
export const GROUP = 'bbbbbbbb-0000-4000-8000-00000000b001';

export const NOW = new Date('2026-09-20T12:00:00.000Z');
export const STARTS = new Date('2026-10-01T18:00:00.000Z');

/** A uuid for attendee number `n`, for tests that need a crowd. */
export const person = (n: number): string =>
  `aaaaaaaa-0000-4000-8000-${n.toString().padStart(12, '0')}`;

export function facts(overrides: Partial<EventRsvpFacts> = {}): EventRsvpFacts {
  return {
    eventId: EVENT,
    type: 'standard',
    status: 'published',
    groupId: GROUP,
    organizerUserId: ORGANIZER,
    // P86b · `RSVP-4`: a free event by default, so nothing a ticket test does
    // not opt into can sell anything.
    isPaid: false,
    currency: 'GBP',
    title: 'Board games',
    startsAt: STARTS,
    durationMin: 180,
    timezone: 'Europe/Berlin',
    cancelReason: null,
    ...overrides,
  };
}

export class FakeEventRsvps implements EventRsvpsPort {
  readonly events = new Map<string, EventRsvpFacts>([[EVENT, facts()]]);
  readonly hidden = new Set<string>([STRANGER]);
  readonly roles = new Map<string, EventRsvpRole>([
    [ORGANIZER, 'editor'],
    [HOST, 'host'],
  ]);

  set(overrides: Partial<EventRsvpFacts>): void {
    this.events.set(EVENT, facts(overrides));
  }

  async factsFor(eventId: string): Promise<EventRsvpFacts | undefined> {
    return this.events.get(eventId);
  }

  async visibleTo(viewerId: string | null, eventId: string): Promise<EventRsvpFacts | undefined> {
    if (viewerId !== null && this.hidden.has(viewerId)) return undefined;
    return this.events.get(eventId);
  }

  async roleOf(userId: string, eventId: string): Promise<EventRsvpRole> {
    return this.events.has(eventId) ? (this.roles.get(userId) ?? 'none') : 'none';
  }
}

export class FakeRsvpStore {
  readonly settings = new Map<string, RsvpSettingsRow>();
  readonly rows: RsvpRow[] = [];
  locks = 0;
  private sequence = 0;

  async settingsFor(eventId: string): Promise<RsvpSettingsRow | undefined> {
    return this.settings.get(eventId);
  }

  async saveSettings(write: SettingsWrite): Promise<RsvpSettingsRow> {
    const existing = this.settings.get(write.eventId);
    const row = {
      ...write,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    } as RsvpSettingsRow;
    this.settings.set(write.eventId, row);
    return row;
  }

  async lockEvent(): Promise<void> {
    this.locks += 1;
  }

  async find(eventId: string, userId: string): Promise<RsvpRow | undefined> {
    const row = this.rows.find((c) => c.eventId === eventId && c.userId === userId);
    return row === undefined ? undefined : { ...row };
  }

  async insert(row: NewRsvp): Promise<RsvpRow> {
    this.sequence += 1;
    const created = {
      // The columns the database defaults to NULL. Spreading `NewRsvp` alone
      // leaves them `undefined`, and `undefined !== null` is exactly the kind of
      // difference a fake is supposed not to have.
      attendance: null,
      attendanceAt: null,
      attendanceMethod: null,
      attendanceBy: null,
      qrTokenHash: null,
      qrIssuedAt: null,
      ...row,
      id: `99999999-0000-4000-8000-${this.sequence.toString().padStart(12, '0')}`,
      createdAt: new Date(),
      updatedAt: new Date(Date.now() + this.sequence),
    } as RsvpRow;
    this.rows.push(created);
    return { ...created };
  }

  async update(id: string, patch: RsvpPatch): Promise<RsvpRow> {
    const index = this.rows.findIndex((row) => row.id === id);
    const current = this.rows[index];
    if (current === undefined) throw new Error(`no rsvp ${id}`);
    this.sequence += 1;
    const updated = { ...current, ...patch, updatedAt: new Date(Date.now() + this.sequence) };
    this.rows[index] = updated;
    return { ...updated };
  }

  /** The real store's two terms: every Yes, plus the party of every live offer. */
  async headcount(
    eventId: string,
    _manager?: unknown,
    excludeUserId?: string,
    now: Date = new Date(),
  ): Promise<number> {
    const going = this.rows
      .filter((row) => row.eventId === eventId && COUNTED_RSVP_STATUSES.includes(row.status))
      .filter((row) => row.userId !== excludeUserId)
      .reduce((total, row) => total + 1 + row.guests, 0);
    const held = this.waitlist
      .filter(
        (row) =>
          row.eventId === eventId &&
          row.status === 'offered' &&
          (row.claimExpiresAt?.getTime() ?? 0) > now.getTime() &&
          row.userId !== excludeUserId,
      )
      .reduce((total, row) => total + 1 + row.guests, 0);
    return going + held;
  }

  async counts(eventId: string): Promise<RsvpCounts> {
    const on = this.rows.filter((row) => row.eventId === eventId);
    return {
      going: on.filter((row) => row.status === 'going').length,
      maybe: on.filter((row) => row.status === 'maybe').length,
      headcount: await this.headcount(eventId),
    };
  }

  async listed(
    eventId: string,
    statuses: readonly RsvpStatus[] = LISTED_RSVP_STATUSES,
  ): Promise<RsvpRow[]> {
    return this.rows
      .filter((row) => row.eventId === eventId && statuses.includes(row.status))
      .toSorted((a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status));
  }

  async allFor(eventId: string): Promise<RsvpRow[]> {
    return this.rows.filter((row) => row.eventId === eventId);
  }

  async userIdsWith(eventId: string, statuses: readonly RsvpStatus[]): Promise<string[]> {
    return (await this.listed(eventId, statuses)).map((row) => row.userId);
  }

  firstTimerCount = 0;
  async firstTimers(): Promise<number> {
    return this.firstTimerCount;
  }

  /*
   * ---------------------------------------------------- P86a, the two new tables
   */

  readonly waitlist: WaitlistEntryRow[] = [];
  readonly checkIns: CheckInRow[] = [];

  async waitlistEntryOf(eventId: string, userId: string): Promise<WaitlistEntryRow | undefined> {
    const row = this.waitlist.find(
      (entry) =>
        entry.eventId === eventId &&
        entry.userId === userId &&
        (ACTIVE_EVENT_WAITLIST_STATUSES as readonly EventWaitlistStatus[]).includes(entry.status),
    );
    return row === undefined ? undefined : { ...row };
  }

  async waitlistEntry(id: string): Promise<WaitlistEntryRow | undefined> {
    const row = this.waitlist.find((entry) => entry.id === id);
    return row === undefined ? undefined : { ...row };
  }

  async waitlistEntries(eventId: string): Promise<WaitlistEntryRow[]> {
    return this.waitlist
      .filter(
        (entry) =>
          entry.eventId === eventId &&
          (ACTIVE_EVENT_WAITLIST_STATUSES as readonly EventWaitlistStatus[]).includes(entry.status),
      )
      .map((entry) => structuredClone(entry));
  }

  async insertWaitlistEntry(row: NewWaitlistEntry): Promise<WaitlistEntryRow> {
    this.sequence += 1;
    const created = {
      ...row,
      id: `77777777-0000-4000-8000-${this.sequence.toString().padStart(12, '0')}`,
      positionOverride: null,
      offeredAt: null,
      claimExpiresAt: null,
      resolvedAt: null,
      removedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as WaitlistEntryRow;
    this.waitlist.push(created);
    return { ...created };
  }

  async updateWaitlistEntry(id: string, patch: WaitlistPatch): Promise<WaitlistEntryRow> {
    const index = this.waitlist.findIndex((entry) => entry.id === id);
    const current = this.waitlist[index];
    if (current === undefined) throw new Error(`no waitlist entry ${id}`);
    const updated = { ...current, ...patch, updatedAt: new Date() };
    this.waitlist[index] = updated;
    return { ...updated };
  }

  async lapsedOffers(eventId: string, now: Date): Promise<WaitlistEntryRow[]> {
    return this.waitlist
      .filter(
        (entry) =>
          entry.eventId === eventId &&
          entry.status === 'offered' &&
          (entry.claimExpiresAt?.getTime() ?? 0) < now.getTime(),
      )
      .map((entry) => structuredClone(entry));
  }

  async waitlistCounts(eventId: string): Promise<{ waiting: number; offered: number }> {
    const on = this.waitlist.filter((entry) => entry.eventId === eventId);
    return {
      waiting: on.filter((entry) => entry.status === 'waiting').length,
      offered: on.filter((entry) => entry.status === 'offered').length,
    };
  }

  async rsvpByQrHash(eventId: string, qrTokenHash: string): Promise<RsvpRow | undefined> {
    const row = this.rows.find(
      (entry) => entry.eventId === eventId && entry.qrTokenHash === qrTokenHash,
    );
    return row === undefined ? undefined : { ...row };
  }

  async insertCheckIn(row: NewCheckIn): Promise<CheckInRow> {
    this.sequence += 1;
    const created = {
      ...row,
      id: `66666666-0000-4000-8000-${this.sequence.toString().padStart(12, '0')}`,
      createdAt: new Date(),
    } as CheckInRow;
    this.checkIns.push(created);
    return { ...created };
  }

  async attendanceCounts(
    eventId: string,
  ): Promise<{ checkedIn: number; noShow: number; undecided: number }> {
    const listed = this.rows.filter(
      (row) => row.eventId === eventId && LISTED_RSVP_STATUSES.includes(row.status),
    );
    return {
      checkedIn: listed.filter((row) => row.attendance === 'checked_in').length,
      noShow: listed.filter((row) => row.attendance === 'no_show').length,
      undecided: listed.filter((row) => row.attendance === null).length,
    };
  }

  async attendanceHistoryOf(
    userId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: RsvpRow[]; total: number }> {
    const all = this.rows.filter(
      (row) =>
        row.userId === userId &&
        row.attendance !== null &&
        (ATTENDANCE_STATUSES as readonly AttendanceStatus[]).includes(row.attendance),
    );
    return { items: all.slice(offset, offset + limit), total: all.length };
  }

  /** Put somebody in the queue directly, as if they had joined earlier. */
  seedWaitlist(
    userId: string,
    overrides: Partial<WaitlistEntryRow> = {},
    eventId = EVENT,
  ): WaitlistEntryRow {
    this.sequence += 1;
    const row = {
      id: `77777777-0000-4000-8000-${this.sequence.toString().padStart(12, '0')}`,
      eventId,
      groupId: GROUP,
      userId,
      status: 'waiting',
      guests: 0,
      priority: false,
      positionOverride: null,
      joinedAt: new Date(NOW.getTime() - 60_000 * this.sequence),
      offeredAt: null,
      claimExpiresAt: null,
      resolvedAt: null,
      removedBy: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    } as WaitlistEntryRow;
    this.waitlist.push(row);
    return row;
  }

  /** Seed an RSVP directly, as if it had been written earlier. */
  seed(userId: string, status: RsvpStatus, guests = 0, eventId = EVENT): RsvpRow {
    this.sequence += 1;
    const row = {
      id: `99999999-0000-4000-8000-${this.sequence.toString().padStart(12, '0')}`,
      eventId,
      groupId: GROUP,
      userId,
      status,
      guests,
      answers: [],
      respondedAt: new Date(NOW.getTime() - 60_000),
      firstGoingAt: status === 'going' ? NOW : null,
      addedBy: null,
      removedBy: null,
      attendance: null,
      attendanceAt: null,
      attendanceMethod: null,
      attendanceBy: null,
      qrTokenHash: null,
      qrIssuedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    } as RsvpRow;
    this.rows.push(row);
    return row;
  }
}

export const CONFIG_DEFAULTS: Record<string, unknown> = Object.fromEntries(
  CONFIG_KEYS.filter((definition) => definition.key.startsWith('rsvp.')).map((definition) => [
    definition.key,
    definition.default,
  ]),
);

export function actor(userId: string, country?: string): RsvpActor {
  return {
    userId,
    entitlement: { userId, ...(country === undefined ? {} : { country }) },
    // P86a: what the two flags with no `gates` are asked with.
    flags: { userId, ...(country === undefined ? {} : { country }) },
  };
}

export function harness(configOverrides: Record<string, unknown> = {}) {
  const store = new FakeRsvpStore();
  const events = new FakeEventRsvps();
  const config: Record<string, unknown> = { ...CONFIG_DEFAULTS, ...configOverrides };
  const configStore = { get: vi.fn(async (key: string) => config[key]) };
  /** Keys the pipeline refuses, with the decision to return. */
  const denied = new Map<FeatureKey, Decision>();
  const resolver = {
    can: vi.fn(async (_context: unknown, key: FeatureKey) => denied.get(key) ?? { allowed: true }),
  };
  const audit = { record: vi.fn(async () => undefined) };
  /*
   * P86a. Both P86a flags have an empty `gates` list, so the guard never asks
   * them and the services do. On by default here, and a test that wants the
   * capability switched off writes `flagsOff.add('event_waitlist')` — which is
   * the whole of what an operator's switch does.
   */
  const flagsOff = new Set<FlagKey>();
  const flagsThrowOn = new Set<FlagKey>();
  const flags = {
    isOn: vi.fn(async (key: FlagKey) => {
      if (flagsThrowOn.has(key)) throw new Error(`flag store unavailable: ${key}`);
      return !flagsOff.has(key);
    }),
  };
  const bus = { publish: vi.fn(async () => ({ id: 'e', streamId: '1-0' })) };
  const queues = { add: vi.fn(async () => ({ id: 'job' })) };
  const notifications = {
    trigger: vi.fn(async (_trigger: unknown) => ({ notificationId: 'n', enqueued: 1 })),
  };
  const names = new Map<string, string>([
    [ORGANIZER, 'Olga'],
    [ALICE, 'Alice'],
    [BOB, 'Bob'],
    [CAROL, 'Carol'],
  ]);
  const profileNames = {
    displayNamesOf: vi.fn(
      async (ids: readonly string[]) =>
        new Map(ids.flatMap((id) => (names.has(id) ? [[id, names.get(id) ?? '']] : []))),
    ),
  };
  const attributes = new Map<string, PublicProfileAttributes>();
  const ownInterests = new Map<string, string[]>();
  const profileAttributes = {
    publicAttributesOf: vi.fn(async (ids: readonly string[]) => {
      const out = new Map<string, PublicProfileAttributes>();
      for (const id of ids) {
        const value = attributes.get(id);
        if (value !== undefined) out.set(id, value);
      }
      return out;
    }),
    ownInterestsOf: vi.fn(async (id: string) => ownInterests.get(id) ?? []),
  };
  const dataSource = {
    transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run({}),
  };
  /*
   * P100d. The profile catalogue's answer to "which sensitive fields may be
   * collected here": all four everywhere, unless a test takes one away for a
   * country (`regionHides.set('DE', ['religion'])`) or makes the lookup throw.
   */
  const regionHides = new Map<string, SensitiveProfileFieldKey[]>();
  const regions = {
    offeredIn: vi.fn(async (country: string | undefined) => {
      if (country === 'XX') throw new Error('profile catalogue unavailable');
      const hidden = new Set(regionHides.get(country ?? '') ?? []);
      return new Set(SENSITIVE_PROFILE_FIELD_KEYS.filter((key) => !hidden.has(key)));
    }),
  };
  const forms = new RegistrationFormPolicy(configStore as never, flags as never, regions);

  const notifier = new RsvpNotifier(notifications as never);
  const reminders = new RsvpReminders(
    queues as never,
    configStore as never,
    events,
    store as never,
    notifier,
  );
  const rsvpEvents = new RsvpEvents(bus as never);
  const timers = new WaitlistTimers(queues as never);
  const promotion = new WaitlistPromotion(
    store as never,
    configStore as never,
    timers,
    notifier,
    rsvpEvents,
  );
  const settings = new RsvpSettingsService(
    dataSource as never,
    store as never,
    events,
    configStore as never,
    resolver as never,
    audit as never,
    promotion,
    forms,
  );
  const rsvps = new RsvpService(
    dataSource as never,
    store as never,
    events,
    profileNames,
    configStore as never,
    audit as never,
    notifier,
    reminders,
    rsvpEvents,
    promotion,
    forms,
  );
  const waitlist = new EventWaitlistService(
    dataSource as never,
    store as never,
    events,
    profileNames,
    configStore as never,
    flags as never,
    resolver as never,
    audit as never,
    promotion,
    timers,
    notifier,
    rsvpEvents,
  );
  const attendance = new AttendanceService(
    dataSource as never,
    store as never,
    events,
    profileNames,
    configStore as never,
    flags as never,
    rsvpEvents,
  );
  const lists = new AttendeeListService(
    store as never,
    events,
    profileNames,
    resolver as never,
    configStore as never,
  );
  const insights = new AttendeeInsightsService(
    store as never,
    lists,
    profileAttributes,
    configStore as never,
  );

  // P100d · the one export that carries answers.
  const answersExport = new AnswersExportService(
    store as never,
    events,
    profileNames,
    configStore as never,
    audit as never,
    // TASK-173: no Meetup guests in these fixtures.
    { guestsOf: async () => [] } as never,
  );

  /** Open RSVPs on the event with these limits, as its organizer. */
  async function open(
    overrides: Partial<{
      capacity: number | null;
      maxGuests: number;
      opensAt: string;
      closesAt: string;
      questions: Parameters<RsvpSettingsService['set']>[2]['questions'];
      waitlistEnabled: boolean;
    }> = {},
    limit: number | null = 100,
  ) {
    return settings.set(
      actor(ORGANIZER),
      EVENT,
      {
        capacity: 10,
        maxGuests: 2,
        questions: [],
        waitlistEnabled: false,
        opensAt: new Date(NOW.getTime() - 86_400_000).toISOString(),
        ...overrides,
      },
      limit,
      NOW,
    );
  }

  return {
    store,
    events,
    config,
    configStore,
    denied,
    resolver,
    audit,
    bus,
    queues,
    notifications,
    names,
    attributes,
    ownInterests,
    profileAttributes,
    notifier,
    reminders,
    settings,
    rsvps,
    lists,
    insights,
    open,
    // P86a.
    flags,
    flagsOff,
    flagsThrowOn,
    timers,
    promotion,
    waitlist,
    attendance,
    // P100d.
    forms,
    regions,
    regionHides,
    answersExport,
  };
}

export type Harness = ReturnType<typeof harness>;

export async function refusal(
  run: () => Promise<unknown>,
): Promise<{ reason: string; details?: Record<string, unknown> }> {
  try {
    await run();
  } catch (error) {
    if (error instanceof Error && 'reason' in error) {
      return error as unknown as { reason: string; details?: Record<string, unknown> };
    }
    throw error;
  }
  throw new Error('expected a refusal');
}
