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
  CONFIG_KEYS,
  COUNTED_RSVP_STATUSES,
  LISTED_RSVP_STATUSES,
  type Decision,
  type FeatureKey,
  type RsvpStatus,
} from '@jeiger/contracts';

import { AttendeeInsightsService } from '../../../../src/modules/rsvp/attendees/attendee-insights.service.js';
import { AttendeeListService } from '../../../../src/modules/rsvp/attendees/attendee-list.service.js';
import type {
  RsvpRow,
  RsvpSettingsRow,
} from '../../../../src/modules/rsvp/entities/rsvp.entity.js';
import { RsvpNotifier } from '../../../../src/modules/rsvp/notifications/rsvp-notifier.service.js';
import { RsvpReminders } from '../../../../src/modules/rsvp/reminders/rsvp-reminders.service.js';
import { RsvpService } from '../../../../src/modules/rsvp/responding/rsvp.service.js';
import { RsvpEvents } from '../../../../src/modules/rsvp/rsvp.events.js';
import type {
  NewRsvp,
  RsvpCounts,
  RsvpPatch,
  SettingsWrite,
} from '../../../../src/modules/rsvp/rsvp.store.js';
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

  async headcount(eventId: string, _manager?: unknown, excludeUserId?: string): Promise<number> {
    return this.rows
      .filter((row) => row.eventId === eventId && COUNTED_RSVP_STATUSES.includes(row.status))
      .filter((row) => row.userId !== excludeUserId)
      .reduce((total, row) => total + 1 + row.guests, 0);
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
  return { userId, entitlement: { userId, ...(country === undefined ? {} : { country }) } };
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

  const notifier = new RsvpNotifier(notifications as never);
  const reminders = new RsvpReminders(
    queues as never,
    configStore as never,
    events,
    store as never,
    notifier,
  );
  const rsvpEvents = new RsvpEvents(bus as never);
  const settings = new RsvpSettingsService(
    dataSource as never,
    store as never,
    events,
    configStore as never,
    resolver as never,
    audit as never,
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

  /** Open RSVPs on the event with these limits, as its organizer. */
  async function open(
    overrides: Partial<{
      capacity: number | null;
      maxGuests: number;
      opensAt: string;
      closesAt: string;
      questions: Parameters<RsvpSettingsService['set']>[2]['questions'];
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
