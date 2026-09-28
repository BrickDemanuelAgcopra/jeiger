/**
 * A business's reservation inventory, as the pure engine takes it (P81 ·
 * `RST-1`; ADR-089 §1, §3).
 *
 * Two halves, read at two different moments:
 *
 * - **the rules** — settings, active shifts and areas, the venue's declared
 *   capacity, the platform's bounds — read **before** any lock (P60), and
 * - **the holdings** — every reservation that holds covers over the window
 *   and every accepted venue booking, which holds the room — read **under** the
 *   venue lock by a writer, so the answer cannot change before it writes.
 *
 * Every effective number is the stricter of the business's and the platform's:
 * a business may ask more notice or a shorter window than
 * `reservation.booking_rules`, never less or longer, and no party past
 * `reservation.max_party_size`.
 */

import { Injectable } from '@nestjs/common';
import {
  DEFAULT_RESERVATION_SETTINGS,
  addCalendarDays,
  instantOfZoned,
  openSeatingHoldings,
  type CalendarDate,
  type ConfigContext,
  type ReservationBookingRules,
  type ReservationEngineContext,
  type ReservationHolding,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import type { ServiceProviderFacts } from '../../business/service-providers/service-providers.port.js';
import { VenueService } from '../../business/venue/venue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type {
  ReservationAreaRow,
  ReservationSettingsRow,
  ReservationShiftRow,
} from '../entities/restaurant.entities.js';
import { GuestManagerStore } from '../guest-manager/guest-manager.store.js';
import { RestaurantStore } from '../restaurant.store.js';
import { VenueBookingStore } from '../venue-booking.store.js';

export interface ReservationInventory {
  readonly businessId: string;
  readonly timezone: string | null;
  readonly settings: ReservationSettingsRow | null;
  readonly shifts: readonly ReservationShiftRow[];
  readonly areas: readonly ReservationAreaRow[];
  readonly venueCeiling: number | null;
  readonly rules: ReservationBookingRules;
  readonly defaultInterval: number;
  readonly platformMaxParty: number;
  readonly holdMinutes: number;
}

/** A front-of-house booking is taken now, at the door or on the phone: no notice applies. */
export interface ContextOptions {
  readonly host?: boolean;
}

@Injectable()
export class ReservationInventoryService {
  constructor(
    private readonly store: RestaurantStore,
    private readonly venueBookings: VenueBookingStore,
    private readonly venues: VenueService,
    private readonly config: ConfigStore,
    private readonly floor: GuestManagerStore,
  ) {}

  async load(facts: ServiceProviderFacts): Promise<ReservationInventory> {
    const context: ConfigContext = facts.country === null ? {} : { region: facts.country };
    const [
      settings,
      shifts,
      areas,
      profile,
      rules,
      defaultInterval,
      platformMaxParty,
      holdMinutes,
    ] = await Promise.all([
      this.store.settingsOf(facts.businessId),
      this.store.shiftsOf(facts.businessId),
      this.store.areasOf(facts.businessId),
      this.venues.bookingProfile(facts.businessId),
      this.config.get('reservation.booking_rules', context),
      this.config.get('reservation.interval_minutes', context),
      this.config.get('reservation.max_party_size', context),
      this.config.get('reservation.hold_minutes', context),
    ]);
    return {
      businessId: facts.businessId,
      timezone: facts.timezone,
      settings,
      shifts,
      areas,
      venueCeiling: profile?.capacity ?? null,
      rules,
      defaultInterval,
      platformMaxParty,
      holdMinutes,
    };
  }

  /** The party sizes a guest may book, after the platform's ceiling. */
  partyRange(inventory: ReservationInventory): { minParty: number; maxParty: number } {
    const settings = inventory.settings ?? DEFAULT_RESERVATION_SETTINGS;
    return {
      minParty: settings.minParty,
      maxParty: Math.min(settings.maxParty, inventory.platformMaxParty),
    };
  }

  maxDaysAhead(inventory: ReservationInventory): number {
    const own = inventory.settings?.maxDaysAhead ?? null;
    return own === null
      ? inventory.rules.maxDaysAhead
      : Math.min(own, inventory.rules.maxDaysAhead);
  }

  /** The engine's context. `timezone` must be known — callers refuse `no_timezone` first. */
  contextFor(
    inventory: ReservationInventory,
    holdings: readonly ReservationHolding[],
    now: Date,
    options: ContextOptions = {},
  ): ReservationEngineContext {
    const settings = inventory.settings ?? DEFAULT_RESERVATION_SETTINGS;
    const range = this.partyRange(inventory);
    const ownNotice = settings.minNoticeMinutes ?? 0;
    return {
      timezone: inventory.timezone ?? 'UTC',
      shifts: inventory.shifts
        .filter((shift) => shift.active)
        .map((shift) => ({
          id: shift.id,
          windows: shift.windows,
          intervalMinutes:
            shift.intervalMinutes ?? settings.intervalMinutes ?? inventory.defaultInterval,
          maxParty: shift.maxParty,
        })),
      areas: inventory.areas
        .filter((area) => area.active)
        .map((area) => ({
          id: area.id,
          covers: area.covers,
          minParty: area.minParty,
          maxParty: area.maxParty,
          sortOrder: area.sortOrder,
        })),
      minParty: range.minParty,
      maxParty: range.maxParty,
      durations: settings.durations,
      minNoticeMinutes:
        options.host === true ? 0 : Math.max(inventory.rules.minNoticeMinutes, ownNotice),
      maxDaysAhead: this.maxDaysAhead(inventory),
      venueCeiling: inventory.venueCeiling,
      holdings,
      now,
    };
  }

  /**
   * Everything holding the room over `[from, to)`: reservations (a hold only
   * while unexpired), accepted venue bookings, and — P97a, PRD §12 q535 — the
   * open seatings of parties with no reservation (a walk-in, a waitlist party
   * the floor seated), each in its tables' area until it is expected to leave.
   * A business that keeps no tables has no seatings, so its answer is P81's.
   * Pass the transaction's manager when the answer decides a write.
   */
  async holdings(
    businessId: string,
    from: Date,
    to: Date,
    now: Date,
    excludeReservationId: string | null,
    manager?: EntityManager,
  ): Promise<ReservationHolding[]> {
    // Sequential, not `Promise.all`: inside a transaction both run on the one
    // connection the manager holds, and `pg` deprecates a second query issued
    // while the first is in flight (it becomes an error in pg 9).
    const reservations = await this.store.reservationHoldings(
      businessId,
      from,
      to,
      now,
      excludeReservationId,
      manager,
    );
    const bookings = await this.venueBookings.acceptedHoldings(businessId, from, to, manager);
    const seated = openSeatingHoldings(
      await this.floor.openPartySeatings(businessId, to, manager),
      now,
    ).filter((holding) => holding.end.getTime() > from.getTime());
    return [...reservations, ...bookings, ...seated];
  }

  /** The instants bounding one local date's seatings, overnight shifts included. */
  dayWindow(timezone: string, date: CalendarDate): { from: Date; to: Date } {
    const [year, month, day] = date.split('-').map(Number) as [number, number, number];
    const next = addCalendarDays(date, 2);
    const [nextYear, nextMonth, nextDay] = next.split('-').map(Number) as [number, number, number];
    return {
      from: instantOfZoned(timezone, { year, month, day, hour: 0, minute: 0 }),
      to: instantOfZoned(timezone, {
        year: nextYear,
        month: nextMonth,
        day: nextDay,
        hour: 0,
        minute: 0,
      }),
    };
  }
}
