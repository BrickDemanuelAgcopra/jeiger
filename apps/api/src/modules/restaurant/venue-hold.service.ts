/**
 * Instant booking and short holds — TASK-241c (`EVT-22`; PRD §12 q1348,
 * ADR-180 §3–4).
 *
 * A venue that offers a type for instant booking (and is at
 * `venue.instant_book_min_tier`) has agreed in advance: an organizer whose event
 * is set up as that type may take its free units for the event's slot with no
 * decision, as Playtomic and Peerspace's instant book do. The organizer first
 * **holds** them — a booking in `held` with `hold_expires_at = now +
 * venue.hold_minutes` and its cells under the exclusion constraint, expiring
 * with it — and Send confirms the hold (`VenueBookingService.confirmHold`), or
 * the facility payment does when the offer is priced (TASK-241d).
 *
 * Inside the offer's `min_notice_hours`, or for anything else this refuses, the
 * form falls back to request-to-book (`RST-4`), which is unchanged.
 *
 * ## One lock, and the clock the constraint cannot see
 *
 * Every write takes the venue's advisory lock first (the lock acceptances take),
 * writes `expired` on this event's lapsed holds, deletes the venue's lapsed cell
 * holds, then reads what is free and inserts — the exclusion constraint has the
 * last word, and its `23P01` is `unit_taken`.
 *
 * Organizer only: a participant or a stranger gets the 404 an event that does
 * not exist would give, the posture of `GET /events/:id/venue-booking`.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  freeVenueUnits,
  pickVenueUnits,
  venueHoldSlot,
  venueTierAtLeast,
  venueUnitsNeeded,
  type VenueHoldOptions,
  type VenueHoldRefusal,
  type VenueHoldWrite,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import {
  VenueUnitsService,
  type VenueLaneRules,
  type VenueUnitFacts,
} from '../business/venue/venue-units.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  EVENT_BOOKINGS,
  type EventBookingFacts,
  type EventBookingsPort,
} from '../event/bookings/event-bookings.port.js';
import { FlagsService } from '../flags/flags.service.js';
import type { VenueBookingRow } from './entities/venue-booking.entity.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingEvents } from './venue-booking.events.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueBookingStore } from './venue-booking.store.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const UNIQUE_VIOLATION = '23505';
const EXCLUSION_VIOLATION = '23P01';

/** A hold refused for a reason the form words and then falls back on a request. */
export class VenueHoldRefusedError extends Error {
  constructor(readonly refusal: VenueHoldRefusal) {
    super(`The venue cannot be held: ${refusal}.`);
    this.name = 'VenueHoldRefusedError';
  }
}

interface Plan {
  readonly facts: EventBookingFacts;
  readonly venueId: string;
  readonly slot: { readonly start: Date; readonly end: Date };
  /** TASK-243b: what the cells are held for — the slot plus the offer's turnaround. */
  readonly cellSlot: { readonly start: Date; readonly end: Date };
  readonly rules: VenueLaneRules;
  readonly units: VenueUnitFacts[];
  readonly count: number;
  readonly holdMinutes: number;
}

@Injectable()
export class VenueHoldService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueBookingStore,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly offers: VenueOffersService,
    private readonly units: VenueUnitsService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly bookingEvents: VenueBookingEvents,
    /** TASK-241d: a priced hold owes its court before Send. Absent in hand-built services. */
    @Optional() private readonly payments?: VenueBookingPaymentService,
  ) {}

  /** May this event hold its venue now, what is free for its slot, and the hold it has. */
  async options(
    userId: string,
    eventId: string,
    now: Date = new Date(),
  ): Promise<VenueHoldOptions> {
    const facts = await this.organizerFacts(userId, eventId);
    const holdMinutes = await this.config.get('venue.hold_minutes');
    const planned = await this.plan(facts, holdMinutes, now);
    const active = await this.store.findActiveForEvent(eventId);
    const live = liveHold(active, now);

    if (typeof planned === 'string') {
      return {
        available: false,
        refusal: planned,
        holdMinutes,
        unitsRequested: facts.unitsRequested ?? 1,
        freeUnits: [],
        hold: live === null ? null : await this.holdView(live),
      };
    }
    const holds = await this.store.cellHolds(
      planned.venueId,
      planned.cellSlot.start,
      planned.cellSlot.end,
      now,
    );
    // The event's own live hold does not make its units look taken to itself.
    const own = live === null ? [] : ((await this.store.unitIdsFor([live.id])).get(live.id) ?? []);
    const ownUnits = planned.units.filter((unit) => own.includes(unit.id));
    const foreign = holds.filter(
      (hold) =>
        !ownUnits.some((unit) => unit.spaceId === hold.spaceId && unit.cells.includes(hold.cell)),
    );
    const free = freeVenueUnits(planned.units, foreign, planned.cellSlot);
    const blocked = active !== null && live === null && active.status !== 'held';
    // TASK-243b: enough free units, and neighbouring ones when the offer requires it.
    const fits =
      pickVenueUnits(planned.units, foreign, planned.cellSlot, planned.count, undefined, {
        adjacency: planned.rules.adjacency,
      }) !== null;
    const refusal: VenueHoldRefusal | null = blocked
      ? 'already_booked'
      : !fits
        ? 'unit_taken'
        : null;
    return {
      available: refusal === null,
      refusal,
      holdMinutes,
      unitsRequested: planned.count,
      freeUnits: free.map((unit) => ({ id: unit.id, label: unit.label })),
      hold: live === null ? null : await this.holdView(live),
    };
  }

  /** Hold the units (the venue's first free ones, or `unitIds`) for the hold window. */
  async hold(
    userId: string,
    eventId: string,
    input: VenueHoldWrite,
    now: Date = new Date(),
  ): Promise<VenueHoldOptions> {
    const facts = await this.organizerFacts(userId, eventId);
    const holdMinutes = await this.config.get('venue.hold_minutes');
    const planned = await this.plan(facts, holdMinutes, now);
    if (typeof planned === 'string') throw new VenueHoldRefusedError(planned);
    // TASK-243b: picking units by hand cannot go below the people-per-unit floor;
    // fewer ids than that are refused as `unit_taken` by `pickVenueUnits`.
    const count =
      input.unitIds === undefined
        ? planned.count
        : planned.rules.maxPerUnit === null
          ? input.unitIds.length
          : Math.max(input.unitIds.length, planned.count);
    const expiresAt = new Date(now.getTime() + holdMinutes * MS_PER_MINUTE);

    let held: VenueBookingRow;
    try {
      held = await this.dataSource.transaction(async (manager) => {
        await this.store.lockVenue(planned.venueId, manager);
        await this.store.expireLapsedHolds(eventId, now, manager);
        await this.store.deleteLapsedHolds(planned.venueId, now, manager);

        const standing = await this.store.findActiveForEvent(eventId, manager);
        if (standing !== null) {
          if (standing.status !== 'held') throw new VenueHoldRefusedError('already_booked');
          // Holding again replaces the hold: other courts, or a fresh window.
          await this.store.update(
            standing.id,
            { status: 'cancelled', holdExpiresAt: null },
            manager,
          );
          await this.store.releaseCells(standing.id, manager);
        }

        const holds = await this.store.cellHolds(
          planned.venueId,
          planned.cellSlot.start,
          planned.cellSlot.end,
          now,
          manager,
        );
        const chosen = pickVenueUnits(
          planned.units,
          holds,
          planned.cellSlot,
          count,
          input.unitIds,
          { adjacency: planned.rules.adjacency },
        );
        if (chosen === null) throw new VenueHoldRefusedError('unit_taken');

        const row = await this.store.insertHold(
          {
            eventId,
            businessId: planned.venueId,
            slotStart: planned.slot.start,
            slotEnd: planned.slot.end,
            partySize: facts.partySize,
            preorder: [],
          },
          expiresAt,
          manager,
        );
        await this.store.holdUnits(row, chosen, planned.cellSlot, expiresAt, manager);
        return row;
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === EXCLUSION_VIOLATION) throw new VenueHoldRefusedError('unit_taken');
      if (code === UNIQUE_VIOLATION) throw new VenueHoldRefusedError('already_booked');
      throw error;
    }

    await this.bookingEvents.updated(held, userId);
    // TASK-241d: priced, the hold is paid for before it lapses (or it lapses).
    await this.payments?.openFor(held, facts, expiresAt);
    return this.options(userId, eventId, now);
  }

  /** Give the hold back before it lapses. Nothing to give back is not an error. */
  async release(userId: string, eventId: string, now: Date = new Date()): Promise<void> {
    await this.organizerFacts(userId, eventId);
    const released = await this.dataSource.transaction(async (manager) => {
      const active = await this.store.findActiveForEvent(eventId, manager);
      if (active === null || active.status !== 'held') return null;
      const row = await this.store.findForUpdate(active.id, manager);
      if (row === null || row.status !== 'held') return null;
      const status = liveHold(row, now) === null ? ('expired' as const) : ('cancelled' as const);
      await this.store.update(row.id, { status, holdExpiresAt: null }, manager);
      await this.store.releaseCells(row.id, manager);
      return Object.assign(row, { status, holdExpiresAt: null });
    });
    if (released !== null) await this.bookingEvents.updated(released, userId);
  }

  /*
   * ---------------------------------------------------------------- private
   */

  private async organizerFacts(userId: string, eventId: string): Promise<EventBookingFacts> {
    const facts = await this.events.factsFor(eventId);
    if (facts?.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
    return facts;
  }

  /** Everything that decides whether a hold may be made, in the order a person fixes it. */
  private async plan(
    facts: EventBookingFacts,
    holdMinutes: number,
    now: Date,
  ): Promise<Plan | VenueHoldRefusal> {
    if (!(await this.flags.isOn('venue_instant_book'))) return 'off';
    const venueId = facts.venueBusinessId;
    if (venueId === null) return 'no_venue';
    if (facts.startsAt === null || facts.durationMin === null) return 'no_slot';
    const typeId = facts.venueSetupTypeId ?? null;
    if (typeId === null) return 'no_setup';

    const offer = await this.offers.instantOffer(venueId, typeId);
    if (offer === undefined || !offer.instantBook) return 'not_instant';
    const floor = await this.config.get('venue.instant_book_min_tier');
    if (!venueTierAtLeast(offer.tier, floor)) return 'tier';
    if (facts.startsAt.getTime() - now.getTime() < offer.minNoticeHours * MS_PER_HOUR) {
      return 'notice';
    }

    const units = (await this.units.unitsOf(venueId, typeId)).filter(
      (unit) => unit.status === 'active',
    );
    if (units.length === 0) return 'unit_taken';
    // TASK-243a: a `places` type (a golf course) is never held as an exclusive
    // unit — until tee sheets ship (TASK-243c) it takes requests only.
    const rules = await this.units.laneRules(venueId, typeId);
    if (rules.bookingModel !== 'exclusive') return 'not_instant';
    // TASK-243b: at least ⌈party ÷ people per unit⌉ units (8 bowlers at 6 a lane: 2).
    const count = venueUnitsNeeded({
      requested: facts.unitsRequested ?? 1,
      partySize: facts.partySize,
      maxPerUnit: rules.maxPerUnit,
    });
    if (units.length < count) return 'unit_taken';
    const slot = {
      start: facts.startsAt,
      end: new Date(facts.startsAt.getTime() + facts.durationMin * MS_PER_MINUTE),
    };
    return {
      facts,
      venueId,
      slot,
      cellSlot: venueHoldSlot(slot, rules.turnaroundMinutes),
      rules,
      units,
      count,
      holdMinutes,
    };
  }

  private async holdView(row: VenueBookingRow): Promise<VenueHoldOptions['hold']> {
    return {
      bookingId: row.id,
      expiresAt: (row.holdExpiresAt ?? row.updatedAt).toISOString(),
      unitIds: (await this.store.unitIdsFor([row.id])).get(row.id) ?? [],
    };
  }
}

/** The booking if it is a hold still standing at `now`, else null. */
export function liveHold(row: VenueBookingRow | null, now: Date): VenueBookingRow | null {
  if (row?.status !== 'held' || row.holdExpiresAt === null) return null;
  return row.holdExpiresAt.getTime() > now.getTime() ? row : null;
}
