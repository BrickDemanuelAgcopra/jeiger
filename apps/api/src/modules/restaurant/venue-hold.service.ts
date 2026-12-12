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
  venueBookingReference,
  venueHoldSlot,
  venueTierAtLeast,
  venueUnitsNeeded,
  type VenueCellHold,
  type VenuePromoRefusal,
  type VenueHoldOptions,
  type VenueHoldRefusal,
  type VenueHoldWrite,
  type VenueSlotQuote,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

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
import {
  VenueBookingExtrasService,
  VenueExtraUnavailableError,
} from './venue-booking-extras.service.js';
import { VenueBookingEvents } from './venue-booking.events.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueBookingPriceService } from './venue-booking-price.service.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { VenuePromoRefusedError, VenuePromosService } from './venue-promos.service.js';
import { VenueTeeService, type VenueTeePlan } from './venue-tee.service.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const UNIQUE_VIOLATION = '23505';
const EXCLUSION_VIOLATION = '23P01';

/** A hold refused for a reason the form words and then falls back on a request. */
export class VenueHoldRefusedError extends Error {
  constructor(
    readonly refusal: VenueHoldRefusal,
    /** TASK-287: with `promo`, why the code did not apply. */
    readonly promoRefusal?: VenuePromoRefusal,
  ) {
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
  /** TASK-243c: a golf course's tee time — places are held there, never units. */
  readonly tee: VenueTeePlan | null;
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
    /** TASK-243c: golf tee times. Absent in hand-built services: a golf course is then never held. */
    @Optional() private readonly tee?: VenueTeeService,
    /** TASK-243d: priced extras taken with a hold. Absent in hand-built services: none are. */
    @Optional() private readonly extras?: VenueBookingExtrasService,
    /**
     * TASK-243p: the one price rule — the quote the panel shows, and the price
     * copied onto the hold. Absent in hand-built services: priced as before.
     */
    @Optional() private readonly prices?: VenueBookingPriceService,
    /** TASK-287: promo codes. Absent in hand-built services: a typed code is refused. */
    @Optional() private readonly promos?: VenuePromosService,
  ) {}

  /** May this event hold its venue now, what is free for its slot, and the hold it has. */
  async options(
    userId: string,
    eventId: string,
    now: Date = new Date(),
  ): Promise<VenueHoldOptions> {
    const facts = await this.organizerFacts(userId, eventId);
    const options = await this.withDesk(await this.optionsFor(eventId, facts, now), facts);
    // TASK-243d: the offer's extras, with what is free over the event's slot.
    const typeId = facts.venueSetupTypeId ?? null;
    const venueId = facts.venueBusinessId;
    if (
      this.extras === undefined ||
      options.refusal === 'off' ||
      typeId === null ||
      venueId === null ||
      facts.startsAt === null ||
      facts.durationMin === null
    ) {
      return options;
    }
    const slot = {
      start: facts.startsAt,
      end: new Date(facts.startsAt.getTime() + facts.durationMin * MS_PER_MINUTE),
    };
    const extras = await this.extras.offered(
      venueId,
      typeId,
      slot,
      now,
      options.hold?.bookingId ?? null,
    );
    return extras === undefined ? options : { ...options, extras };
  }

  private async optionsFor(
    eventId: string,
    facts: EventBookingFacts,
    now: Date,
  ): Promise<VenueHoldOptions> {
    const holdMinutes = await this.config.get('venue.hold_minutes');
    const planned = await this.plan(facts, holdMinutes, now);
    const active = await this.store.findActiveForEvent(eventId);
    const live = liveHold(active, now);

    if (typeof planned === 'string') {
      // TASK-243c: a start between tee times still shows the day's tee times to move to.
      const tee = planned === 'no_tee_time' ? await this.teeOptionsAway(facts, now) : undefined;
      // TASK-243g: the venue's own booking page, where the organizer books instead.
      const external =
        planned === 'external' && facts.venueBusinessId !== null && facts.venueSetupTypeId
          ? await this.offers.externalBookingUrl(facts.venueBusinessId, facts.venueSetupTypeId)
          : null;
      return {
        available: false,
        refusal: planned,
        holdMinutes,
        unitsRequested: facts.unitsRequested ?? 1,
        freeUnits: [],
        hold: live === null ? null : await this.holdView(live),
        ...(tee === undefined ? {} : { tee }),
        ...(external === null ? {} : { externalBookingUrl: external }),
      };
    }
    if (planned.tee !== null && this.tee !== undefined) {
      const teeTime = planned.tee.teeTime;
      const options = await this.tee.holdOptions(
        planned.venueId,
        planned.tee.venueTypeId,
        planned.tee.offer,
        planned.slot.start,
        teeTime,
        live?.id ?? null,
        now,
      );
      const here = options.teeTimes.find((time) => Date.parse(time.at) === teeTime.getTime());
      const blocked = active !== null && live === null && active.status !== 'held';
      const refusal: VenueHoldRefusal | null = blocked
        ? 'already_booked'
        : (here?.free ?? 0) < options.minPlayers
          ? 'tee_full'
          : null;
      return {
        available: refusal === null,
        refusal,
        holdMinutes,
        unitsRequested: teePlacesAsked(facts.partySize, options),
        freeUnits: [],
        hold: live === null ? null : await this.holdView(live),
        tee: options,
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
    const picked = pickVenueUnits(
      planned.units,
      foreign,
      planned.cellSlot,
      planned.count,
      undefined,
      {
        adjacency: planned.rules.adjacency,
      },
    );
    const fits = picked !== null;
    // TASK-243p: the held booking's copied price, else a quote by the same rule.
    const price =
      live !== null
        ? ((await this.prices?.copyOf(live.id))?.quote ?? undefined)
        : picked === null
          ? undefined
          : await this.quoteFor(planned, picked, foreign);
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
      ...(price === undefined ? {} : { price }),
    };
  }

  /** TASK-243p: what the picked units would cost now — a quote, never a promise. */
  private async quoteFor(
    planned: Plan,
    picked: readonly VenueUnitFacts[],
    holds: readonly VenueCellHold[],
  ): Promise<VenueSlotQuote | undefined> {
    const typeId = planned.facts.venueSetupTypeId ?? null;
    if (this.prices === undefined || typeId === null) return undefined;
    const terms = await this.prices.termsFor(planned.venueId, typeId);
    if (terms === undefined) return undefined;
    return this.prices.price(
      terms,
      {
        slot: planned.slot,
        cellSlot: planned.cellSlot,
        units: planned.units,
        chosenIds: picked.map((unit) => unit.id),
        holds,
      },
      false,
    ).quote;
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
    // TASK-286 (q1498 (8)): the venue's court rules are agreed to before anything is held.
    const rules =
      facts.venueSetupTypeId == null
        ? []
        : await this.offers.courtRules(planned.venueId, facts.venueSetupTypeId);
    if (rules.length > 0 && input.acceptRules !== true) throw new VenueHoldRefusedError('rules');
    // TASK-287: a code needs the capability, and a court offer to take money off.
    if (
      input.promoCode !== undefined &&
      (this.promos === undefined || planned.tee !== null || !(await this.promos.isOn()))
    ) {
      throw new VenueHoldRefusedError('promo', 'inactive');
    }
    if (planned.tee !== null) {
      return this.holdTee(userId, eventId, facts, planned, planned.tee, input, now);
    }
    // TASK-243b: picking units by hand cannot go below the people-per-unit floor;
    // fewer ids than that are refused as `unit_taken` by `pickVenueUnits`.
    const count =
      input.unitIds === undefined
        ? planned.count
        : planned.rules.maxPerUnit === null
          ? input.unitIds.length
          : Math.max(input.unitIds.length, planned.count);
    const expiresAt = new Date(now.getTime() + holdMinutes * MS_PER_MINUTE);
    // TASK-243p: the offer's terms, read before the lock; the price is made under it.
    const typeId = facts.venueSetupTypeId ?? null;
    const terms =
      this.prices === undefined || typeId === null
        ? undefined
        : await this.prices.termsFor(planned.venueId, typeId);

    let held: VenueBookingRow;
    try {
      held = await this.dataSource.transaction(async (manager) => {
        await this.clearForHold(eventId, planned.venueId, now, manager);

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
        // TASK-243p: priced by the occupancy read under the lock, before these
        // units are taken, and copied onto the hold: what it is charged.
        if (terms !== undefined && this.prices !== undefined) {
          const { quote, occupancyBp } = this.prices.price(
            terms,
            {
              slot: planned.slot,
              cellSlot: planned.cellSlot,
              units: planned.units,
              chosenIds: chosen.map((unit) => unit.id),
              holds,
            },
            true,
          );
          await this.prices.copy(row, terms, quote, occupancyBp, manager);
        }
        await this.store.holdUnits(row, chosen, planned.cellSlot, expiresAt, manager);
        await this.takeExtras(row, facts, input, now, manager);
        if (rules.length > 0) await this.recordConsent(row.id, rules, userId, manager);
        if (input.promoCode !== undefined && this.promos !== undefined && typeId !== null) {
          await this.promos.applyIn(manager, row, typeId, input.promoCode, now);
        }
        return row;
      });
    } catch (error) {
      if (error instanceof VenueExtraUnavailableError) {
        throw new VenueHoldRefusedError('extra_unavailable');
      }
      if (error instanceof VenuePromoRefusedError) {
        throw new VenueHoldRefusedError('promo', error.reason);
      }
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

  /**
   * TASK-286/287/288: what the panel draws beside the courts — the rules to
   * agree to, whether a code box is offered, and the live hold's code and
   * reference.
   */
  private async withDesk(
    options: VenueHoldOptions,
    facts: EventBookingFacts,
  ): Promise<VenueHoldOptions> {
    if (options.refusal === 'off' || options.refusal === 'no_venue') return options;
    const venueId = facts.venueBusinessId;
    const typeId = facts.venueSetupTypeId ?? null;
    const rules =
      venueId === null || typeId === null ? [] : await this.offers.courtRules(venueId, typeId);
    const promoCodes =
      this.promos !== undefined && options.tee === undefined && (await this.promos.isOn());
    const held = options.hold;
    const promo =
      held === null || this.promos === undefined
        ? null
        : await this.promos.forBooking(held.bookingId);
    return {
      ...options,
      ...(rules.length === 0 ? {} : { rules }),
      ...(promoCodes ? { promoCodes: true } : {}),
      ...(promo === null
        ? {}
        : { promo: { code: promo.code, discountMinor: promo.discountMinor ?? 0 } }),
      ...(held === null ? {} : { reference: venueBookingReference(held.bookingId) }),
    };
  }

  /** TASK-286: the rules as the organizer agreed to them, copied onto the hold. */
  private async recordConsent(
    bookingId: string,
    rules: readonly string[],
    userId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO venue_booking_rule_consents (booking_id, rules, accepted_by)
       VALUES ($1, $2::text[], $3)
       ON CONFLICT (booking_id) DO NOTHING`,
      [bookingId, [...rules], userId],
    );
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

  /**
   * Under the venue lock: settle this event's lapsed holds, free the venue's
   * lapsed cells and places, and cancel a standing hold — holding again
   * replaces it (other courts, another round, or a fresh window). A booking
   * that is more than a hold is `already_booked`.
   */
  private async clearForHold(
    eventId: string,
    venueId: string,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    await this.store.lockVenue(venueId, manager);
    await this.store.expireLapsedHolds(eventId, now, manager);
    await this.store.deleteLapsedHolds(venueId, now, manager);
    const standing = await this.store.findActiveForEvent(eventId, manager);
    if (standing !== null) {
      if (standing.status !== 'held') throw new VenueHoldRefusedError('already_booked');
      await this.store.update(standing.id, { status: 'cancelled', holdExpiresAt: null }, manager);
      await this.store.releaseCells(standing.id, manager);
    }
  }

  /**
   * TASK-243c: hold places at the event's tee time — `places` of them (the
   * party, inside the course's smallest and largest booking), or the whole tee
   * time where the course offers it — for the hold window, as a court hold is.
   */
  private async holdTee(
    userId: string,
    eventId: string,
    facts: EventBookingFacts,
    planned: Plan,
    tee: VenueTeePlan,
    input: VenueHoldWrite,
    now: Date,
  ): Promise<VenueHoldOptions> {
    const service = this.tee;
    if (service === undefined) throw new VenueHoldRefusedError('not_instant');
    const { sheet } = tee.offer;
    const places = input.places ?? teePlacesAsked(facts.partySize, sheet);
    const expiresAt = new Date(now.getTime() + planned.holdMinutes * MS_PER_MINUTE);

    let held: VenueBookingRow;
    try {
      held = await this.dataSource.transaction(async (manager) => {
        await this.clearForHold(eventId, planned.venueId, now, manager);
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
        const refusal = await service.take(
          tee,
          row,
          { places, exclusive: input.exclusive ?? false, holes: input.holes, nine: input.nine },
          expiresAt,
          now,
          manager,
        );
        if (refusal === 'tee_full') throw new VenueHoldRefusedError('tee_full');
        if (refusal === 'exclusive_not_offered') {
          throw new VenueBookingRejectedError(
            'invalid',
            'This course does not sell a whole tee time to one group.',
          );
        }
        if (refusal === 'route_not_offered') {
          throw new VenueBookingRejectedError(
            'invalid',
            sheet.turnMin == null
              ? 'This course has one nine, so every round starts on the 1st tee.'
              : 'This course starts only 9-hole rounds on the 10th tee.',
          );
        }
        if (refusal === 'group_size') {
          throw new VenueBookingRejectedError(
            'invalid',
            `A tee time here takes ${sheet.minPlayers} to ${sheet.playersPerTeeTime} players.`,
          );
        }
        await this.takeExtras(row, facts, input, now, manager);
        return row;
      });
    } catch (error) {
      if (error instanceof VenueExtraUnavailableError) {
        throw new VenueHoldRefusedError('extra_unavailable');
      }
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new VenueHoldRefusedError('already_booked');
      }
      throw error;
    }

    await this.bookingEvents.updated(held, userId);
    await this.payments?.openFor(held, facts, expiresAt);
    return this.options(userId, eventId, now);
  }

  /**
   * TASK-243d: take the extras asked for with the hold, under the venue lock
   * `clearForHold` took. Asking for extras where none are sold is refused, never
   * dropped: the organizer would otherwise pay for less than they chose.
   */
  private async takeExtras(
    row: VenueBookingRow,
    facts: EventBookingFacts,
    input: VenueHoldWrite,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    const asks = input.extras ?? [];
    if (asks.length === 0) return;
    const typeId = facts.venueSetupTypeId ?? null;
    if (this.extras === undefined || typeId === null) {
      throw new VenueBookingRejectedError('invalid', 'This venue does not offer extras.');
    }
    await this.extras.take(row, typeId, asks, now, manager);
  }

  /** A golf event whose start is not a tee time: the day's tee times, to move it to one. */
  private async teeOptionsAway(
    facts: EventBookingFacts,
    now: Date,
  ): Promise<VenueHoldOptions['tee']> {
    const venueId = facts.venueBusinessId;
    const typeId = facts.venueSetupTypeId ?? null;
    if (this.tee === undefined || venueId === null || typeId === null || facts.startsAt === null) {
      return undefined;
    }
    const offer = await this.tee.offerFor(venueId, typeId);
    if (offer === undefined) return undefined;
    return this.tee.holdOptions(venueId, typeId, offer, facts.startsAt, null, null, now);
  }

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
    const venueId = facts.venueBusinessId;
    const typeId = facts.venueSetupTypeId ?? null;
    // TASK-243g (`BIZ-10`): an offer the venue books on its own site is never held
    // here, whether or not instant booking is open — the organizer is sent there.
    if (venueId !== null && typeId !== null) {
      if ((await this.offers.externalBookingUrl(venueId, typeId)) !== null) return 'external';
    }
    if (!(await this.flags.isOn('venue_instant_book'))) return 'off';
    if (venueId === null) return 'no_venue';
    if (facts.startsAt === null || facts.durationMin === null) return 'no_slot';
    if (typeId === null) return 'no_setup';

    const offer = await this.offers.instantOffer(venueId, typeId);
    if (offer === undefined || !offer.instantBook) return 'not_instant';
    const floor = await this.config.get('venue.instant_book_min_tier');
    if (!venueTierAtLeast(offer.tier, floor)) return 'tier';
    if (facts.startsAt.getTime() - now.getTime() < offer.minNoticeHours * MS_PER_HOUR) {
      return 'notice';
    }

    const slot = {
      start: facts.startsAt,
      end: new Date(facts.startsAt.getTime() + facts.durationMin * MS_PER_MINUTE),
    };
    const rules = await this.units.laneRules(venueId, typeId);
    // TASK-243a/c: a `places` type (a golf course) is never held as an exclusive
    // unit: it holds places at one of its sheet's tee times, or takes requests.
    if (rules.bookingModel !== 'exclusive') {
      const tee = this.tee;
      const golf = tee === undefined ? undefined : await tee.offerFor(venueId, typeId);
      if (tee === undefined || golf === undefined) return 'not_instant';
      // TASK-243e: more golfers than one tee time takes is an outing — one request,
      // quoted by the course, never a hold of a foursome or several.
      if (facts.partySize > golf.sheet.playersPerTeeTime) return 'outing';
      const teePlan = await tee.planFor(venueId, typeId, golf, facts.startsAt);
      if (teePlan === 'no_tee_time') return 'no_tee_time';
      return {
        facts,
        venueId,
        slot,
        cellSlot: slot,
        rules,
        units: [],
        count: 0,
        holdMinutes,
        tee: teePlan,
      };
    }
    const units = (await this.units.unitsOf(venueId, typeId)).filter(
      (unit) => unit.status === 'active',
    );
    if (units.length === 0) return 'unit_taken';
    // TASK-243b: at least ⌈party ÷ people per unit⌉ units (8 bowlers at 6 a lane: 2).
    const count = venueUnitsNeeded({
      requested: facts.unitsRequested ?? 1,
      partySize: facts.partySize,
      maxPerUnit: rules.maxPerUnit,
    });
    if (units.length < count) return 'unit_taken';
    return {
      facts,
      venueId,
      slot,
      cellSlot: venueHoldSlot(slot, rules.turnaroundMinutes),
      rules,
      units,
      count,
      holdMinutes,
      tee: null,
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

/** Places a golf hold asks for by default: the party, inside the course's smallest and largest booking. */
function teePlacesAsked(
  partySize: number,
  sheet: { readonly minPlayers: number; readonly playersPerTeeTime: number },
): number {
  return Math.min(sheet.playersPerTeeTime, Math.max(sheet.minPlayers, partySize, 1));
}

/** The booking if it is a hold still standing at `now`, else null. */
export function liveHold(row: VenueBookingRow | null, now: Date): VenueBookingRow | null {
  if (row?.status !== 'held' || row.holdExpiresAt === null) return null;
  return row.holdExpiresAt.getTime() > now.getTime() ? row : null;
}
