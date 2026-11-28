/**
 * In-memory stand-ins for everything `modules/restaurant` reaches for (P44).
 *
 * The store fake keeps the two database rules the service relies on — one
 * active booking per event (the partial unique index, as a `23505`) and the
 * overlap sum — so the unit tests exercise the same refusals the integration
 * test proves against PostgreSQL.
 */

import { vi } from 'vitest';
import {
  ACTIVE_VENUE_BOOKING_STATUSES,
  type OpenSeating,
  type VenueBookingStatus,
} from '@jeiger/contracts';

import type { EventBookingFacts } from '../../../../src/modules/event/bookings/event-bookings.port.js';
import type {
  OpenSystemThreadInput,
  OpenedThread,
} from '../../../../src/modules/social/inbox/business-threads.port.js';
import {
  DEFAULT_VENUE_LANE_RULES,
  type VenueLaneRules,
  type VenueUnitFacts,
} from '../../../../src/modules/business/venue/venue-units.service.js';
import type { VenueBookingRow } from '../../../../src/modules/restaurant/entities/venue-booking.entity.js';
import { VenueBookingEvents } from '../../../../src/modules/restaurant/venue-booking.events.js';
import { VenueBookingService } from '../../../../src/modules/restaurant/venue-booking.service.js';
import { ThemeNoticeService } from '../../../../src/modules/restaurant/theme-notice.service.js';
import type {
  NewVenueBooking,
  VenueBookingFilter,
} from '../../../../src/modules/restaurant/venue-booking.store.js';

export const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
export const MANAGER = 'aaaaaaaa-0000-4000-8000-00000000a002';
export const BILLING = 'aaaaaaaa-0000-4000-8000-00000000a003';
export const EVENT = 'eeeeeeee-0000-4000-8000-00000000e001';
export const OTHER_EVENT = 'eeeeeeee-0000-4000-8000-00000000e002';
export const THIRD_EVENT = 'eeeeeeee-0000-4000-8000-00000000e003';
export const VENUE = 'dddddddd-0000-4000-8000-00000000d001';
export const OTHER_VENUE = 'dddddddd-0000-4000-8000-00000000d002';
export const BAKERY = 'dddddddd-0000-4000-8000-00000000d003';
export const COCKTAIL = 'cccccccc-0000-4000-8000-00000000c001';
export const LOAF = 'cccccccc-0000-4000-8000-00000000c002';

/** Friday 2 October 2026, 19:00 UTC, two hours. */
export const STARTS_AT = new Date('2026-10-02T19:00:00.000Z');
export const NOW = new Date('2026-09-20T12:00:00.000Z');

export function facts(overrides: Partial<EventBookingFacts> = {}): EventBookingFacts {
  return {
    eventId: EVENT,
    type: 'meetup',
    status: 'published',
    state: 'Confirmed',
    title: 'Cocktail night',
    organizerUserId: ORGANIZER,
    venueBusinessId: VENUE,
    startsAt: STARTS_AT,
    durationMin: 120,
    timezone: 'Europe/London',
    partySize: 10,
    themeProductIds: [COCKTAIL],
    ...overrides,
  };
}

let sequence = 0;
function nextId(): string {
  sequence += 1;
  return `ffffffff-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
}

export class FakeVenueBookingStore {
  readonly rows = new Map<string, VenueBookingRow>();
  readonly notices = new Map<
    string,
    {
      id: string;
      eventId: string;
      businessId: string;
      productIds: string[];
      conversationId: string | null;
    }
  >();
  readonly locks: string[] = [];

  seed(row: Partial<VenueBookingRow>): VenueBookingRow {
    const complete = { ...bookingRow(), ...row } as VenueBookingRow;
    this.rows.set(complete.id, complete);
    return complete;
  }

  async insert(booking: NewVenueBooking): Promise<VenueBookingRow> {
    if (
      [...this.rows.values()].some((row) => row.eventId === booking.eventId && isActive(row.status))
    ) {
      throw Object.assign(new Error('duplicate key value violates unique constraint'), {
        code: '23505',
      });
    }
    return this.seed({
      id: nextId(),
      ...booking,
      preorder: [...booking.preorder],
      status: 'requested',
    });
  }

  async findById(id: string): Promise<VenueBookingRow | null> {
    const row = this.rows.get(id);
    return row === undefined ? null : { ...row };
  }

  async findForUpdate(id: string): Promise<VenueBookingRow | null> {
    return this.findById(id);
  }

  async findActiveForEvent(eventId: string): Promise<VenueBookingRow | null> {
    const row = [...this.rows.values()].find(
      (candidate) => candidate.eventId === eventId && isActive(candidate.status),
    );
    return row === undefined ? null : { ...row };
  }

  async latestForEvent(eventId: string): Promise<VenueBookingRow | null> {
    const rows = [...this.rows.values()].filter((row) => row.eventId === eventId);
    return rows.at(-1) ?? null;
  }

  async update(id: string, patch: Partial<VenueBookingRow>): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return;
    const next = { ...row, ...patch };
    // `venue_bookings_capacity_check`, held by the fake as the table holds it.
    if (next.capacityBlocked !== (next.status === 'accepted')) {
      throw new Error('violates check constraint "venue_bookings_capacity_check"');
    }
    this.rows.set(id, next);
  }

  async list(filter: VenueBookingFilter, page: { limit: number; offset: number }) {
    const items = [...this.rows.values()].filter(
      (row) =>
        row.businessId === filter.businessId &&
        (filter.status === undefined || row.status === filter.status),
    );
    return { items: items.slice(page.offset, page.offset + page.limit), total: items.length };
  }

  async lockVenue(businessId: string): Promise<void> {
    this.locks.push(businessId);
  }

  async placesHeld(
    businessId: string,
    slotStart: Date,
    slotEnd: Date,
    excludeBookingId: string | null,
  ): Promise<number> {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.businessId === businessId &&
          row.status === 'accepted' &&
          row.id !== excludeBookingId &&
          row.slotStart.getTime() < slotEnd.getTime() &&
          row.slotEnd.getTime() > slotStart.getTime(),
      )
      .reduce((sum, row) => sum + row.partySize, 0);
  }

  async placesHeldByVenue(
    businessIds: readonly string[],
    slotStart: Date,
    slotEnd: Date,
  ): Promise<Map<string, number>> {
    const held = new Map<string, number>();
    for (const businessId of businessIds) {
      // oxlint-disable-next-line no-await-in-loop
      const places = await this.placesHeld(businessId, slotStart, slotEnd, null);
      if (places > 0) held.set(businessId, places);
    }
    return held;
  }

  async insertNotice(notice: {
    eventId: string;
    businessId: string;
    productIds: readonly string[];
  }): Promise<string | null> {
    const key = `${notice.eventId}:${notice.businessId}`;
    if (this.notices.has(key)) return null;
    const id = nextId();
    this.notices.set(key, {
      id,
      ...notice,
      productIds: [...notice.productIds],
      conversationId: null,
    });
    return id;
  }

  async setNoticeConversation(noticeId: string, conversationId: string): Promise<void> {
    for (const notice of this.notices.values()) {
      if (notice.id === noticeId) notice.conversationId = conversationId;
    }
  }

  async decidedBy(userId: string): Promise<VenueBookingRow[]> {
    return [...this.rows.values()].filter((row) => row.decidedBy === userId);
  }

  async forgetDecider(userId: string): Promise<number> {
    let changed = 0;
    for (const row of this.rows.values()) {
      if (row.decidedBy === userId) {
        row.decidedBy = null;
        changed += 1;
      }
    }
    return changed;
  }

  active(): VenueBookingRow[] {
    return [...this.rows.values()].filter((row) => isActive(row.status));
  }

  /*
   * TASK-241a/b: `venue_booking_units` and `venue_cell_holds`, with the
   * exclusion constraint held by the fake as the table holds it.
   */
  readonly bookingUnits = new Map<string, string[]>();
  readonly cells: {
    bookingId: string;
    businessId: string;
    key: number;
    spaceId: string;
    cell: number;
    start: Date;
    end: Date;
    expiresAt: Date | null;
  }[] = [];

  async unitIdsFor(bookingIds: readonly string[]): Promise<Map<string, string[]>> {
    return new Map(
      bookingIds.flatMap((id) => {
        const units = this.bookingUnits.get(id);
        return units === undefined ? [] : [[id, units.toSorted()] as const];
      }),
    );
  }

  async cellHolds(businessId: string, from: Date, to: Date, now: Date) {
    return this.cells
      .filter(
        (hold) =>
          hold.businessId === businessId &&
          hold.start < to &&
          hold.end > from &&
          (hold.expiresAt === null || hold.expiresAt > now),
      )
      .map((hold) => ({
        spaceId: hold.spaceId,
        cell: hold.cell,
        start: hold.start,
        end: hold.end,
      }));
  }

  async deleteLapsedHolds(businessId: string, now: Date): Promise<void> {
    for (let index = this.cells.length - 1; index >= 0; index -= 1) {
      const hold = this.cells[index]!;
      if (hold.businessId === businessId && hold.expiresAt !== null && hold.expiresAt <= now) {
        this.cells.splice(index, 1);
      }
    }
  }

  async holdUnits(
    booking: { id: string; businessId: string },
    units: readonly { id: string; spaceId: string; cellBase: number; cells: readonly number[] }[],
    slot: { start: Date; end: Date },
    expiresAt: Date | null,
  ): Promise<void> {
    const rows = units.flatMap((unit) =>
      [...new Set(unit.cells)].map((cell) => ({
        bookingId: booking.id,
        businessId: booking.businessId,
        key: unit.cellBase * 64 + cell,
        spaceId: unit.spaceId,
        cell,
        start: slot.start,
        end: slot.end,
        expiresAt,
      })),
    );
    for (const row of rows) {
      if (
        this.cells.some(
          (hold) => hold.key === row.key && hold.start < row.end && hold.end > row.start,
        )
      ) {
        throw Object.assign(new Error('conflicting key value violates exclusion constraint'), {
          code: '23P01',
        });
      }
    }
    this.cells.push(...rows);
    this.bookingUnits.set(booking.id, [
      ...new Set([...(this.bookingUnits.get(booking.id) ?? []), ...units.map((unit) => unit.id)]),
    ]);
  }

  async releaseCells(bookingId: string): Promise<void> {
    for (let index = this.cells.length - 1; index >= 0; index -= 1) {
      if (this.cells[index]!.bookingId === bookingId) this.cells.splice(index, 1);
    }
  }

  /* TASK-241c: holds. */

  async insertHold(booking: NewVenueBooking, expiresAt: Date): Promise<VenueBookingRow> {
    const inserted = await this.insert(booking);
    const held = { ...inserted, status: 'held' as const, holdExpiresAt: expiresAt, instant: true };
    this.rows.set(held.id, held);
    return { ...held };
  }

  async expireLapsedHolds(eventId: string, now: Date): Promise<number> {
    let moved = 0;
    for (const row of this.rows.values()) {
      if (
        row.eventId === eventId &&
        row.status === 'held' &&
        row.holdExpiresAt !== null &&
        row.holdExpiresAt <= now
      ) {
        row.status = 'expired';
        // oxlint-disable-next-line no-await-in-loop -- a few rows in a fake
        await this.releaseCells(row.id);
        moved += 1;
      }
    }
    return moved;
  }

  async keepCells(bookingId: string): Promise<void> {
    for (const cell of this.cells) if (cell.bookingId === bookingId) cell.expiresAt = null;
  }

  /* TASK-243o: session extensions. */

  /** Minutes each booking was extended by, as `venue_booking_extensions` sums them. */
  readonly extended = new Map<string, number>();
  /** Bookings holding tee-time places. */
  readonly teePlaces = new Set<string>();

  /** The constraint's judgement, row by row: another booking's hold on the cell refuses (23P01). */
  async extendCells(bookingId: string, minutes: number): Promise<number> {
    const own = this.cells.filter((hold) => hold.bookingId === bookingId);
    for (const hold of own) {
      const end = new Date(hold.end.getTime() + minutes * 60_000);
      if (
        this.cells.some(
          (other) =>
            other.bookingId !== bookingId &&
            other.key === hold.key &&
            other.start < end &&
            other.end > hold.start,
        )
      ) {
        throw Object.assign(new Error('conflicting key value violates exclusion constraint'), {
          code: '23P01',
        });
      }
    }
    for (const hold of own) hold.end = new Date(hold.end.getTime() + minutes * 60_000);
    return own.length;
  }

  async extendSlot(bookingId: string, slotEnd: Date): Promise<void> {
    const row = this.rows.get(bookingId);
    if (row !== undefined) row.slotEnd = slotEnd;
  }

  async holdsTeePlaces(bookingId: string): Promise<boolean> {
    return this.teePlaces.has(bookingId);
  }

  async extendedMinutes(bookingId: string): Promise<number> {
    return this.extended.get(bookingId) ?? 0;
  }
}

function isActive(status: VenueBookingStatus): boolean {
  return (ACTIVE_VENUE_BOOKING_STATUSES as readonly string[]).includes(status);
}

export function bookingRow(overrides: Partial<VenueBookingRow> = {}): VenueBookingRow {
  return {
    id: nextId(),
    eventId: EVENT,
    tournamentId: null,
    businessId: VENUE,
    slotStart: STARTS_AT,
    slotEnd: new Date(STARTS_AT.getTime() + 120 * 60_000),
    partySize: 10,
    status: 'requested',
    proposedSlotStart: null,
    proposedSlotEnd: null,
    capacityBlocked: false,
    preorder: [],
    notes: null,
    conversationId: null,
    decidedBy: null,
    decidedAt: null,
    holdExpiresAt: null,
    instant: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** `BUSINESS_THREADS`, remembering every thread and line. Idempotent per subject, as the real one is. */
export class FakeThreads {
  readonly opened: (OpenSystemThreadInput & { conversationId: string })[] = [];
  readonly lines: { conversationId: string; body: string }[] = [];
  team: string[] = [MANAGER];
  failing = false;

  async openSystemThread(input: OpenSystemThreadInput): Promise<OpenedThread> {
    if (this.failing) throw new Error('cassandra unavailable');
    const existing = this.opened.find(
      (thread) => thread.subjectType === input.subjectType && thread.subjectId === input.subjectId,
    );
    if (existing !== undefined) return { conversationId: existing.conversationId, created: false };
    const conversationId = nextId();
    this.opened.push({ ...input, conversationId });
    return { conversationId, created: true };
  }

  async postSystemLine(conversationId: string, body: string): Promise<void> {
    this.lines.push({ conversationId, body });
  }

  /** P84b · `INB-1`. Nothing in `modules/restaurant` writes one; the port has it. */
  readonly summaries: { conversationId: string; summary: string | null }[] = [];
  async setAiSummary(conversationId: string, summary: string | null): Promise<void> {
    this.summaries.push({ conversationId, summary });
  }

  async businessTeam(): Promise<readonly string[]> {
    return this.team;
  }
}

export interface Harness {
  readonly service: VenueBookingService;
  readonly notices: ThemeNoticeService;
  readonly store: FakeVenueBookingStore;
  readonly threads: FakeThreads;
  readonly facts: Map<string, EventBookingFacts>;
  readonly venues: Map<
    string,
    { id: string; name: string; bookable: boolean; capacity: number | null }
  >;
  readonly notifications: { trigger: ReturnType<typeof vi.fn> };
  readonly bus: { publish: ReturnType<typeof vi.fn> };
  readonly config: Record<string, unknown>;
  readonly rbac: {
    assignmentsAt: ReturnType<typeof vi.fn>;
    can: ReturnType<typeof vi.fn>;
  };
}

export interface HarnessOptions {
  readonly requestOnSend?: boolean;
  /** Who holds a role at the venue — what `RbacService.assignmentsAt` answers. */
  readonly assignments?: readonly { userId: string }[];
  /** Which permissions each of them actually resolves to. */
  readonly grants?: Readonly<Record<string, readonly string[]>>;
  /** P81 · the room's reservations over the slot, as holdings. */
  readonly reservationHoldings?: readonly {
    start: Date;
    end: Date;
    partySize: number;
    areaId: string | null;
  }[];
  /** P97a · q535: parties the floor seated with no reservation, still at their tables. */
  readonly openSeatings?: readonly OpenSeating[];
  /** TASK-241a/b: the venue's units, and whether `venue_units` is on. */
  readonly units?: readonly VenueUnitFacts[];
  readonly unitsOn?: boolean;
  /** TASK-243b: the offer's lane rules; absent, the behaviour before them. */
  readonly laneRules?: Partial<VenueLaneRules>;
  /** TASK-243g: the offer's own booking page (flag on); absent, booked through JEIGER. */
  readonly externalBookingUrl?: string;
}

export function harness(options: HarnessOptions = {}): Harness {
  const store = new FakeVenueBookingStore();
  const threads = new FakeThreads();
  const eventFacts = new Map<string, EventBookingFacts>([[EVENT, facts()]]);
  const venues = new Map([
    [VENUE, { id: VENUE, name: 'The Old Hall', bookable: true, capacity: 40 }],
    [OTHER_VENUE, { id: OTHER_VENUE, name: 'The New Hall', bookable: true, capacity: 40 }],
    [BAKERY, { id: BAKERY, name: 'Crumb', bookable: false, capacity: null }],
  ]);
  const products = new Map([
    [
      COCKTAIL,
      { id: COCKTAIL, businessId: VENUE, name: 'Negroni', priceMinor: '1200', currency: 'GBP' },
    ],
    [
      LOAF,
      { id: LOAF, businessId: BAKERY, name: 'Sourdough loaf', priceMinor: null, currency: 'GBP' },
    ],
  ]);
  const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
  const bus = { publish: vi.fn(async () => ({ id: 'e', streamId: '1-0' })) };
  const config: Record<string, unknown> = {
    'venue.request_on_send': options.requestOnSend ?? false,
  };

  const eventsPort = {
    factsFor: async (eventId: string) => eventFacts.get(eventId),
    titlesFor: async (eventIds: readonly string[]) =>
      new Map(eventIds.map((id) => [id, eventFacts.get(id)?.title ?? null])),
  };

  /**
   * `RbacService` as the routing panel uses it: who is assigned here, and
   * whether each of them holds a permission. The tests that care supply their
   * own grants; the rest get an empty business.
   */
  const rbac = {
    assignmentsAt: vi.fn(async () => options.assignments ?? []),
    can: vi.fn(async (userId: string, permission: string) =>
      (options.grants?.[userId] ?? []).includes(permission),
    ),
  };
  const venueService = {
    bookingProfile: async (id: string) => {
      const venue = venues.get(id);
      return venue === undefined
        ? undefined
        : { ...venue, availability: null, timezone: 'Europe/London' };
    },
  };
  const productService = {
    getPublic: async (id: string) => {
      const product = products.get(id);
      if (product === undefined) throw new Error('No such product.');
      return product;
    },
  };
  const configStore = { get: async (key: string) => config[key] };
  const reservations = {
    reservationHoldings: vi.fn(async () => [...(options.reservationHoldings ?? [])]),
  };
  const floor = {
    openPartySeatings: vi.fn(async () => [...(options.openSeatings ?? [])]),
  };
  const dataSource = {
    transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run({}),
  };
  const units = {
    unitsOf: vi.fn(async (businessId: string, venueTypeId?: string) =>
      (options.units ?? []).filter(
        (unit) =>
          businessId === VENUE && (venueTypeId === undefined || unit.venueTypeId === venueTypeId),
      ),
    ),
    laneRules: vi.fn(async (): Promise<VenueLaneRules> => ({
      ...DEFAULT_VENUE_LANE_RULES,
      ...options.laneRules,
    })),
  };
  const flags = { isOn: async (key: string) => key === 'venue_units' && options.unitsOn === true };

  const notices = new ThemeNoticeService(
    store as never,
    productService as never,
    venueService as never,
    notifications as never,
    threads,
  );
  const service = new VenueBookingService(
    dataSource as never,
    store as never,
    new VenueBookingEvents(bus as never),
    eventsPort,
    threads,
    venueService as never,
    productService as never,
    notifications as never,
    configStore as never,
    notices,
    rbac as never,
    // P81: the room's reservations, as holdings. None unless a test supplies them.
    reservations as never,
    // P97a (q535): the floor's open seatings of parties with no reservation.
    floor as never,
    // TASK-241a: the venue's units, and whether `venue_units` is on.
    units as never,
    flags as never,
    // TASK-243c: no tee sheets here.
    undefined,
    // TASK-243g: the offer's external booking page, when a test gives one.
    { externalBookingUrl: async () => options.externalBookingUrl ?? null } as never,
  );

  return {
    service,
    notices,
    store,
    threads,
    facts: eventFacts,
    venues,
    notifications,
    bus,
    config,
    rbac,
  };
}

/** The template keys `trigger` was called with, in order. */
export function templatesFired(notifications: { trigger: ReturnType<typeof vi.fn> }): string[] {
  return notifications.trigger.mock.calls.map(
    (call) => (call[0] as { templateKey: string }).templateKey,
  );
}

/** The `venue.booking.updated` statuses published, in order. */
export function statusesPublished(bus: { publish: ReturnType<typeof vi.fn> }): string[] {
  return bus.publish.mock.calls
    .map((call) => call[0] as { name: string; payload: { status: string } })
    .filter((event) => event.name === 'venue.booking.updated')
    .map((event) => event.payload.status);
}
