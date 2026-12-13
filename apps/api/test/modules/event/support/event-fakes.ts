/**
 * An in-memory `EventStore` and the small fakes the P43 specs share.
 *
 * A fake rather than mocks for the reason `group-fakes.ts` gives: the rules are
 * about what ends up in the rows. It reproduces the database behaviours the
 * specs depend on and nothing else:
 *
 * - child sets are replaced wholesale, as the delete-then-insert does;
 * - a participant with the same account, email index or phone index on one
 *   event raises PostgreSQL's unique violation (`23505`), as the partial unique
 *   indexes do;
 * - deleting an event removes its children, as `ON DELETE CASCADE` does.
 */

import { ONLINE_PROVIDER_DEFAULTS } from '@jeiger/contracts';
import { QueryFailedError } from 'typeorm';
import { vi } from 'vitest';

import type {
  EventHostRow,
  EventParticipantRow,
} from '../../../../src/modules/event/entities/event-children.entity.js';
import type { EventRow } from '../../../../src/modules/event/entities/event.entity.js';
import type { NewHost, NewParticipant } from '../../../../src/modules/event/event.store.js';

export const ORGANIZER = 'aaaaaaaa-0000-4000-8000-000000000001';
export const MEMBER = 'aaaaaaaa-0000-4000-8000-000000000002';
export const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000000003';
export const EVENT = 'eeeeeeee-0000-4000-8000-000000000001';
export const GROUP = 'bbbbbbbb-0000-4000-8000-000000000001';
export const PRODUCT = 'cccccccc-0000-4000-8000-000000000001';
export const BUSINESS = 'dddddddd-0000-4000-8000-000000000001';

const HOUR = 3_600_000;

export function eventRow(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: EVENT,
    type: 'standard',
    status: 'draft',
    state: 'Draft',
    groupId: null,
    networkId: null,
    networkGroupIds: null,
    organizerUserId: ORGANIZER,
    title: 'Tuesday bake-off',
    description: null,
    startsAt: new Date(Date.now() + 48 * HOUR),
    durationMin: 120,
    timezone: 'Europe/Berlin',
    format: 'in_person',
    onlineUrl: null,
    isPaid: false,
    venueBusinessId: null,
    locationId: null,
    address: null,
    directions: null,
    categoryId: null,
    coverMediaId: null,
    currency: 'EUR',
    estimatedCostMinor: null,
    costSchemeId: null,
    inviteExpiresAt: null,
    maxRounds: null,
    createdFromProductId: null,
    createdFromDraftId: null,
    publishedAt: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
    archivedFromStatus: null,
    seriesId: null,
    occurrenceStartsAt: null,
    seriesDetached: false,
    onlinePassword: null,
    onlineInstructions: null,
    onlineProvider: null,
    onlineLinkHidden: true,
    onlineMeetingId: null,
    onlineMeetingOwnerId: null,
    createdBy: ORGANIZER,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    ...overrides,
  } as EventRow;
}

let sequence = 0;
const nextId = (prefix: string): string =>
  `${prefix}-0000-4000-8000-${String((sequence += 1)).padStart(12, '0')}`;

function uniqueViolation(): QueryFailedError {
  const error = new QueryFailedError('INSERT', [], new Error('duplicate key'));
  (error as unknown as { driverError: { code: string } }).driverError = { code: '23505' };
  return error;
}

export class FakeEventStore {
  readonly eventRows = new Map<string, EventRow>();
  readonly themeRows = new Map<string, string[]>();
  readonly themeQuantities = new Map<string, Map<string, number>>();
  /** TASK-294: the combination each Theme product names, per event. */
  readonly themeVariants = new Map<string, Map<string, { id: string; label: string }>>();
  readonly hostRows = new Map<string, EventHostRow[]>();
  readonly participantRows = new Map<string, EventParticipantRow[]>();

  seed(row: EventRow = eventRow()): EventRow {
    this.eventRows.set(row.id, row);
    return row;
  }

  async findById(id: string): Promise<EventRow | undefined> {
    return this.eventRows.get(id);
  }

  /** The lock is the database's; the fake only records that it was asked for. */
  readonly locked: string[] = [];
  async findForUpdate(id: string): Promise<EventRow | undefined> {
    this.locked.push(id);
    return this.eventRows.get(id);
  }

  async findMany(ids: readonly string[]): Promise<Map<string, EventRow>> {
    return new Map(
      ids.flatMap((id) =>
        this.eventRows.has(id) ? [[id, this.eventRows.get(id) as EventRow] as const] : [],
      ),
    );
  }

  async insert(row: Partial<EventRow>): Promise<EventRow> {
    const created = eventRow({ ...row, id: nextId('eeeeeeee') } as Partial<EventRow>);
    this.eventRows.set(created.id, created);
    return created;
  }

  async update(id: string, patch: Partial<EventRow>): Promise<EventRow | undefined> {
    const existing = this.eventRows.get(id);
    if (existing === undefined) return undefined;
    const next = { ...existing, ...patch } as EventRow;
    this.eventRows.set(id, next);
    return next;
  }

  async delete(id: string): Promise<void> {
    this.eventRows.delete(id);
    this.themeRows.delete(id);
    this.themeQuantities.delete(id);
    this.hostRows.delete(id);
    this.participantRows.delete(id);
  }

  async scanIds(after: string | null, limit: number): Promise<string[]> {
    return [...this.eventRows.keys()]
      .toSorted()
      .filter((id) => after === null || id > after)
      .slice(0, limit);
  }

  async themesFor(eventId: string): Promise<string[]> {
    return [...(this.themeRows.get(eventId) ?? [])];
  }

  /** TASK-230: each Theme product's quantity. */
  async themeQuantitiesFor(eventId: string): Promise<Map<string, number>> {
    return new Map(this.themeQuantities.get(eventId) ?? []);
  }

  /** TASK-294: the combination each Theme product names. */
  async themeVariantsFor(eventId: string): Promise<Map<string, { id: string; label: string }>> {
    return new Map(this.themeVariants.get(eventId) ?? []);
  }

  async setThemeVariant(
    eventId: string,
    productId: string,
    variant: { id: string; label: string },
  ): Promise<void> {
    const held =
      this.themeVariants.get(eventId) ?? new Map<string, { id: string; label: string }>();
    held.set(productId, { id: variant.id, label: variant.label });
    this.themeVariants.set(eventId, held);
  }

  /** As the store: a product that stays keeps its quantity unless `quantities` names it. */
  async replaceThemes(
    eventId: string,
    productIds: readonly string[],
    _manager?: unknown,
    quantities?: ReadonlyMap<string, number>,
  ): Promise<void> {
    const kept = this.themeQuantities.get(eventId) ?? new Map<string, number>();
    this.themeRows.set(eventId, [...productIds]);
    this.themeQuantities.set(
      eventId,
      new Map(
        productIds.map((productId) => [
          productId,
          quantities?.get(productId) ?? kept.get(productId) ?? 1,
        ]),
      ),
    );
  }

  async hostsFor(eventId: string): Promise<EventHostRow[]> {
    return this.hostRows.get(eventId) ?? [];
  }

  async replaceHosts(eventId: string, hosts: readonly NewHost[]): Promise<EventHostRow[]> {
    const rows = hosts.map(
      (host, position) =>
        ({
          id: nextId('ffffffff'),
          eventId,
          userId: host.userId,
          name: host.name,
          role: host.role,
          position,
          createdAt: new Date(),
        }) as EventHostRow,
    );
    this.hostRows.set(eventId, rows);
    return rows;
  }

  async isHost(eventId: string, userId: string): Promise<boolean> {
    return (this.hostRows.get(eventId) ?? []).some(
      (host) => host.userId === userId && host.role === 'host',
    );
  }

  async participantsFor(eventId: string): Promise<EventParticipantRow[]> {
    return this.participantRows.get(eventId) ?? [];
  }

  async countParticipantsForUpdate(eventId: string): Promise<number> {
    return (this.participantRows.get(eventId) ?? []).length;
  }

  /** The three partial unique indexes, as the database enforces them. */
  async insertParticipant(participant: NewParticipant): Promise<EventParticipantRow> {
    const rows = this.participantRows.get(participant.eventId) ?? [];
    const clash = rows.some(
      (row) =>
        (participant.userId !== null && row.userId === participant.userId) ||
        (participant.emailIndex !== null && row.emailIndex === participant.emailIndex) ||
        (participant.phoneIndex !== null && row.phoneIndex === participant.phoneIndex),
    );
    if (clash) throw uniqueViolation();

    const row = {
      id: nextId('99999999'),
      ...participant,
      sharePct: null,
      status: 'Invited',
      inviteTokenHash: null,
      inviteTokenUsedAt: null,
      respondedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as EventParticipantRow;
    this.participantRows.set(participant.eventId, [...rows, row]);
    return row;
  }

  async findParticipant(id: string): Promise<EventParticipantRow | undefined> {
    return [...this.participantRows.values()].flat().find((row) => row.id === id);
  }

  async findParticipantByTokenHash(
    eventId: string,
    tokenHash: string,
  ): Promise<EventParticipantRow | undefined> {
    return (this.participantRows.get(eventId) ?? []).find(
      (row) => row.inviteTokenHash === tokenHash,
    );
  }

  async findParticipantByUser(
    eventId: string,
    userId: string,
  ): Promise<EventParticipantRow | undefined> {
    return (this.participantRows.get(eventId) ?? []).find((row) => row.userId === userId);
  }

  async updateParticipant(
    eventId: string,
    participantId: string,
    patch: Partial<EventParticipantRow>,
  ): Promise<void> {
    const row = (this.participantRows.get(eventId) ?? []).find(
      (candidate) => candidate.id === participantId,
    );
    if (row !== undefined) Object.assign(row, patch);
  }

  async removeParticipant(eventId: string, participantId: string): Promise<boolean> {
    const rows = this.participantRows.get(eventId) ?? [];
    const kept = rows.filter((row) => row.id !== participantId);
    this.participantRows.set(eventId, kept);
    return kept.length !== rows.length;
  }
}

/** A `DataSource` whose `transaction` just runs the callback. */
export const fakeDataSource = () =>
  ({
    transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run({}),
    manager: {},
  }) as never;

/** A `ConfigStore` serving these values and the catalogue defaults P43 ships. */
export const fakeConfig = (values: Record<string, unknown> = {}) =>
  ({
    get: vi.fn(async (key: string) => {
      if (key in values) return values[key];
      const defaults: Record<string, unknown> = {
        'event.title_max_length': 120,
        'event.description_max_length': 10_000,
        'event.max_hosts': 10,
        'event.max_speakers': 10,
        'event.min_lead_minutes': 0,
        'event.max_advance_days': 365,
        'event.max_duration_minutes': 10_080,
        'event.max_theme_products': 10,
        // TASK-240: the catalogued default.
        'event.min_theme_products': 1,
        'event.cancel_cutoff_minutes': 0,
        'event.participant_invites_per_day': 200,
        'event.max_participants': 50,
        // P61: the catalogued default.
        'date_event.require_match': true,
        // P49.
        'event.online_providers': ONLINE_PROVIDER_DEFAULTS,
        'event.online_link_policy': 'organizer_choice',
        'event.online_instructions_max_length': 2_000,
        'event.recurrence_max_occurrences': 52,
        'event.recurrence_horizon_days': 90,
        'calendar.feed_past_days': 30,
        'calendar.feed_max_events': 500,
        'calendar.feed_base_url': 'https://api.jeiger.com',
        'calendar.sync_upcoming_days': 365,
        'notification.web_base_url': 'https://jeiger.com',
      };
      return defaults[key];
    }),
  }) as never;

/** A `CONTACT_VAULT` whose envelope is the value and whose index is the lower-cased value. */
export const fakeVault = () => ({
  seal: vi.fn((field: string, value: string) => ({
    envelope: Buffer.from(`${field}|${value}`, 'utf8'),
    index: `${field.endsWith('email') ? 'e' : 'p'}:${value.trim().toLowerCase()}`,
  })),
  open: vi.fn((_field: string, envelope: Buffer) => envelope.toString('utf8').split('|')[1] ?? ''),
});

export const fakeAudit = () => ({ record: vi.fn(async () => undefined) });
export const fakeEvents = () => ({
  published: vi.fn(async () => undefined),
  updated: vi.fn(async () => undefined),
  cancelled: vi.fn(async () => undefined),
});
