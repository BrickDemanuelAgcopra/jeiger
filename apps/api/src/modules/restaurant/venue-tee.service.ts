/**
 * Booking places at a golf tee time — TASK-243c (`RST-7`; PRD §12 q1350,
 * ADR-181 §3).
 *
 * A golf course is sold by player place: an event that starts at one of the
 * course's tee times takes `places` there (or the whole tee time, where the
 * course offers it), never the course. The sheet is the owner's
 * (`TeeSheetsService`); this is the booking half the hold
 * (`VenueHoldService`), the acceptance (`VenueBookingService.decide`), the
 * court payment and the public tee-time list share — so what is offered, what a
 * hold takes and what an acceptance refuses are one rule, `teeBookingFit`.
 *
 * Capacity is a sum across rows, so `take` runs under the venue advisory lock
 * its caller already holds (ADR-052), reads the live holdings and inserts.
 */

import { Injectable } from '@nestjs/common';
import {
  isTeeTime,
  localDateOf,
  teeHoldingsAt,
  teePlacesFree,
  teeProductFor,
  teeRouteFit,
  teeShotgunWindow,
  teeTimesOn,
  teeTurnTime,
  type CalendarDate,
  type VenueTeeHoldOptions,
  type VenueTeeHoles,
  type VenueTeeNine,
  type VenueTeeRefusal,
  type VenueTeeTime,
  type VenueTeeTimes,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { TeeSheetsService, type VenueTeeOffer } from '../business/venue/tee-sheets.service.js';
import { VenueTeeStore } from './venue-tee.store.js';

const DAY_MS = 86_400_000;

/** A golf offer whose sheet an event's start fits. */
export interface VenueTeePlan {
  readonly businessId: string;
  readonly venueTypeId: string;
  readonly offer: VenueTeeOffer;
  readonly timezone: string;
  readonly teeTime: Date;
}

/** What a booking asks of the tee time. */
export interface VenueTeeAsk {
  readonly places: number;
  readonly exclusive: boolean;
  readonly holes?: VenueTeeHoles | undefined;
  /** TASK-243j: the nine the round starts on (hole 1 when absent). */
  readonly nine?: VenueTeeNine | undefined;
}

@Injectable()
export class VenueTeeService {
  constructor(
    private readonly sheets: TeeSheetsService,
    private readonly store: VenueTeeStore,
  ) {}

  /** The golf offer an event would book, or `undefined` when there is no sheet to book by. */
  offerFor(businessId: string, venueTypeId: string): Promise<VenueTeeOffer | undefined> {
    return this.sheets.sheetFor(businessId, venueTypeId);
  }

  /**
   * Does `startsAt` fall on one of the offer's tee times (a day it runs, not
   * blocked, in the listing's zone)? A listing with no zone has no tee times.
   */
  async planFor(
    businessId: string,
    venueTypeId: string,
    offer: VenueTeeOffer,
    startsAt: Date,
  ): Promise<VenueTeePlan | 'no_tee_time'> {
    const timezone = offer.timezone;
    if (timezone === null) return 'no_tee_time';
    const blocks = await this.sheets.blocksBetween(
      businessId,
      venueTypeId,
      new Date(startsAt.getTime() - DAY_MS),
      new Date(startsAt.getTime() + DAY_MS),
    );
    if (!isTeeTime(offer.sheet, startsAt, timezone, blocks)) return 'no_tee_time';
    return { businessId, venueTypeId, offer, timezone, teeTime: startsAt };
  }

  /** The tee times of one local date with the places still free at each. */
  async teeTimesOn(
    businessId: string,
    venueTypeId: string,
    offer: VenueTeeOffer,
    date: CalendarDate,
    now: Date,
    exclude: string | null = null,
  ): Promise<VenueTeeTime[]> {
    if (offer.timezone === null) return [];
    const [year, month, day] = date.split('-').map(Number) as [number, number, number];
    const middle = Date.UTC(year, month - 1, day, 12);
    const from = new Date(middle - 2 * DAY_MS);
    const to = new Date(middle + 2 * DAY_MS);
    const [blocks, held] = await Promise.all([
      this.sheets.blocksBetween(businessId, venueTypeId, from, to),
      this.store.heldBetween(businessId, venueTypeId, from, to, now, exclude),
    ]);
    const { sheet } = offer;
    const twoNines = (sheet.turnMin ?? null) !== null;
    return teeTimesOn(sheet, date, offer.timezone, blocks)
      .filter((time) => time.getTime() > now.getTime())
      .map((time): VenueTeeTime => {
        const free = teePlacesFree(sheet.playersPerTeeTime, teeHoldingsAt(held, time, 'front'));
        if (!twoNines) return { at: time.toISOString(), free };
        // TASK-243j: hole 10's places, less the 18-hole rounds turning there.
        const freeBack = teePlacesFree(sheet.playersPerTeeTime, teeHoldingsAt(held, time, 'back'));
        return { at: time.toISOString(), free, freeBack };
      });
  }

  /** `GET /businesses/:id/tee-times`: a day's tee times, narrowed to those `players` fit. */
  async publicTeeTimes(
    businessId: string,
    venueTypeId: string,
    date: CalendarDate,
    players: number | undefined,
    now: Date = new Date(),
  ): Promise<VenueTeeTimes | undefined> {
    const offer = await this.offerFor(businessId, venueTypeId);
    if (offer?.timezone == null) return undefined;
    const times = await this.teeTimesOn(businessId, venueTypeId, offer, date, now);
    const { sheet } = offer;
    return {
      venueTypeId,
      date,
      timezone: offer.timezone,
      playersPerTeeTime: sheet.playersPerTeeTime,
      minPlayers: sheet.minPlayers,
      pairing: sheet.pairing,
      products: sheet.products,
      turnMin: sheet.turnMin ?? null,
      crossover: sheet.crossover === true,
      teeTimes: players === undefined ? times : times.filter((time) => time.free >= players),
    };
  }

  /** What the event's hold panel draws for a golf offer. */
  async holdOptions(
    businessId: string,
    venueTypeId: string,
    offer: VenueTeeOffer,
    startsAt: Date,
    teeTime: Date | null,
    holdBookingId: string | null,
    now: Date,
  ): Promise<VenueTeeHoldOptions> {
    const date = localDateOf(offer.timezone ?? 'UTC', startsAt);
    const [teeTimes, held] = await Promise.all([
      this.teeTimesOn(businessId, venueTypeId, offer, date, now, holdBookingId),
      holdBookingId === null ? null : this.store.forBooking(holdBookingId),
    ]);
    const { sheet } = offer;
    return {
      pairing: sheet.pairing,
      playersPerTeeTime: sheet.playersPerTeeTime,
      minPlayers: sheet.minPlayers,
      products: sheet.products,
      turnMin: sheet.turnMin ?? null,
      crossover: sheet.crossover === true,
      currency: offer.currency,
      teeTime: teeTime?.toISOString() ?? null,
      teeTimes,
      held:
        held === null
          ? null
          : {
              places: held.places,
              exclusive: held.exclusive,
              holes: held.holes,
              nine: held.nine,
              turnTime: held.turnTime?.toISOString() ?? null,
            },
    };
  }

  /**
   * Take the places for `booking` — inside the caller's transaction, under the
   * venue lock it already holds. Answers the refusal, or null once taken.
   *
   * TASK-243j: the round is checked at its start and, for 18 holes from hole 1
   * on a course with a turn, at the back-nine tee time it reaches
   * (`teeRouteFit`), so the holdings read span both instants.
   */
  async take(
    plan: VenueTeePlan,
    booking: { readonly id: string },
    ask: VenueTeeAsk,
    expiresAt: Date | null,
    now: Date,
    manager: EntityManager,
  ): Promise<VenueTeeRefusal | null> {
    const { sheet } = plan.offer;
    const product = teeProductFor(sheet.products, ask.holes);
    const holes = product?.holes ?? 18;
    const nine = ask.nine ?? 'front';
    const turn = teeTurnTime(sheet, plan.teeTime, holes, nine);
    const held = await this.store.heldBetween(
      plan.businessId,
      plan.venueTypeId,
      plan.teeTime,
      new Date((turn ?? plan.teeTime).getTime() + 1),
      now,
      booking.id,
      manager,
    );
    const fit = teeRouteFit({
      sheet,
      held,
      teeTime: plan.teeTime,
      nine,
      holes,
      places: ask.places,
      exclusive: ask.exclusive,
    });
    if (!fit.ok) return fit.refusal;
    await this.store.insert(
      {
        bookingId: booking.id,
        businessId: plan.businessId,
        venueTypeId: plan.venueTypeId,
        teeTime: plan.teeTime,
        places: ask.places,
        exclusive: fit.exclusive,
        holes,
        nine,
        turnTime: fit.turnTime,
        expiresAt,
      },
      manager,
    );
    return null;
  }

  /**
   * The court payment of a golf booking: places × the round's price per player.
   * `undefined` when the booking holds no places (not golf); `null` when it does
   * but the round is not priced or the venue states no currency.
   */
  async priceFor(
    booking: { readonly id: string; readonly businessId: string },
    venueTypeId: string,
  ): Promise<
    | {
        readonly places: number;
        readonly pricePerPlayerMinor: number;
        readonly currency: string;
        readonly cancelCutoffHours: number | null;
      }
    | null
    | undefined
  > {
    const held = await this.store.forBooking(booking.id);
    if (held === null) return undefined;
    const offer = await this.offerFor(booking.businessId, venueTypeId);
    const price = offer?.sheet.products.find(
      (product) => product.holes === held.holes,
    )?.pricePerPlayerMinor;
    if (offer === undefined || price == null || offer.currency === null) return null;
    return {
      places: held.places,
      pricePerPlayerMinor: price,
      currency: offer.currency,
      cancelCutoffHours: offer.cancelCutoffHours,
    };
  }

  /**
   * TASK-243l: the window a shotgun round of `holes` from `startsAt` closes on
   * the sheet, or null when there is no sheet to book by or it states no turn.
   */
  async shotgunWindow(
    businessId: string,
    venueTypeId: string,
    startsAt: Date,
    holes: VenueTeeHoles,
  ): Promise<{ readonly startsAt: Date; readonly endsAt: Date } | null> {
    const offer = await this.offerFor(businessId, venueTypeId);
    return offer === undefined ? null : teeShotgunWindow(offer.sheet, startsAt, holes);
  }

  /** TASK-243l: close the sheet for an accepted shotgun outing (once per booking). */
  blockShotgun(input: {
    readonly businessId: string;
    readonly venueTypeId: string;
    readonly bookingId: string;
    readonly startsAt: Date;
    readonly endsAt: Date;
    readonly note: string;
    readonly actorId: string;
    /** TASK-247b (q1412): a tournament's accepted round closes the sheet as `tournament`. */
    readonly reason?: 'shotgun' | 'tournament';
  }): Promise<void> {
    return this.sheets.addShotgunBlock(input);
  }

  /** TASK-243l: reopen what `blockShotgun` closed. */
  releaseShotgun(bookingId: string, reason: 'shotgun' | 'tournament' = 'shotgun'): Promise<void> {
    return this.sheets.removeShotgunBlock(bookingId, reason);
  }

  /**
   * TASK-247b (q1412): what already stands on the sheet over `[from, to)` — the
   * places other bookings hold and the blocks already written — so a
   * tournament's window is accepted only onto an empty stretch of the sheet.
   */
  async occupiedBetween(
    businessId: string,
    venueTypeId: string,
    from: Date,
    to: Date,
    now: Date,
    exclude: string,
    manager?: EntityManager,
  ): Promise<{ readonly places: number; readonly blocks: number }> {
    const [held, blocks] = await Promise.all([
      this.store.heldBetween(businessId, venueTypeId, from, to, now, exclude, manager),
      this.sheets.blocksBetween(businessId, venueTypeId, from, to),
    ]);
    return { places: held.length, blocks: blocks.length };
  }

  /** Whether a booking is priced per player (it holds tee-time places). */
  async holdsPlaces(bookingId: string): Promise<boolean> {
    return (await this.store.forBooking(bookingId)) !== null;
  }
}
