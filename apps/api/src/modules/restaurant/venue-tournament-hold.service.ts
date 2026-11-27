/**
 * A tournament's round held on a golf course's tee sheet — TASK-247b (`TRN-6`,
 * `RST-7`; PRD §12 q1407, q1412, q1413) — or on a bowling centre's lanes —
 * TASK-247c (q1416).
 *
 * The tournament module asks through `VENUE_TOURNAMENT_HOLDS` (this service);
 * the venue answers on `/businesses/:id/tournament-holds`. The booking is an
 * ordinary `venue_bookings` row whose subject is the tournament, so it moves
 * through the same machine (`canTransitionVenueBooking`: requested → accepted |
 * declined, standing → cancelled) under the same venue lock every acceptance
 * takes. Accepting a tee-sheet request closes the window on the sheet with a
 * `tournament` block keyed by the booking (`TeeSheetsService.addShotgunBlock`,
 * TASK-243l's write) — refused `unit_taken` when another booking already holds
 * places, or another block already stands, inside it — and a withdrawal
 * reopens it. Accepting a lanes request holds the lanes' cells for the window
 * plus the offer's turnaround (`holdUnits`, the write an event booking's
 * acceptance makes, so the exclusion constraint refuses an overlap), lane `n`
 * being the centre's `n`-th lane (`venueLanesByNumber`); a move away from
 * `accepted` frees them in the same transaction.
 *
 * Never instant (TASK-241c's hold): a whole stretch of the sheet or a run of
 * lanes is closed only on the venue's own answer (q1407).
 *
 * TASK-247c (q1417): a request opens a **Tournament request** thread in the
 * venue's inbox (`BUSINESS_THREADS`, subject `tournament_hold`) and tells the
 * inbox team (`business.tournament_hold_request`); every answer and a
 * withdrawal is a system line in it, and an answer tells the person who asked
 * (`events.tournament_venue_hold_decision`). None of it ever fails the act.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  BUSINESS_THREAD_SUBJECT_TYPES,
  canTransitionVenueBooking,
  freeVenueUnits,
  venueHoldSlot,
  venueLanesByNumber,
  type TournamentVenueHoldLane,
  type VenueBookingStatus,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { VenueService } from '../business/venue/venue.service.js';
import {
  VenueUnitsService,
  type VenueLaneRules,
  type VenueUnitFacts,
} from '../business/venue/venue-units.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import {
  BUSINESS_THREADS,
  type BusinessThreadsPort,
} from '../social/inbox/business-threads.port.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingEvents } from './venue-booking.events.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { VenueTeeService } from './venue-tee.service.js';
import {
  VenueTournamentHoldStore,
  type VenueTournamentHoldRecord,
} from './venue-tournament-hold.store.js';
import type {
  VenueTournamentHoldAnswer,
  VenueTournamentHoldAsk,
  VenueTournamentHoldFact,
  VenueTournamentHoldsPort,
} from './venue-tournament-holds.port.js';

/** The most requests one venue's list draws (a season of rounds). */
const BUSINESS_LIMIT = 200;

const EXCLUSION_VIOLATION = '23P01';

/** A lanes hold's units and the rules it is held under. */
interface LanePlan {
  readonly lanes: readonly { readonly lane: number; readonly unit: VenueUnitFacts }[];
  readonly rules: VenueLaneRules;
}

/** What the inbox line says the venue did. */
const DECISION_LINE: Readonly<Record<string, string>> = {
  accepted: 'The venue accepted this tournament request: the window is held.',
  declined: 'The venue declined this tournament request.',
  cancelled: 'The tournament withdrew this request.',
};

function iso(at: Date): string {
  return at.toISOString();
}

/** The first line of a request's thread: what is asked, and of what. */
export function tournamentHoldRequestLine(hold: VenueTournamentHoldRecord): string {
  const what =
    hold.laneRange === null
      ? hold.start === 'shotgun'
        ? 'a shotgun start on the tee sheet'
        : 'tee times on the tee sheet'
      : `lanes ${String(hold.laneRange.first)}–${String(hold.laneRange.last)}`;
  return (
    `${hold.label}: the tournament asks you to keep ${what} from ${iso(hold.startsAt)} ` +
    `to ${iso(hold.endsAt)} for ${String(hold.players)} players. Accept or decline it under ` +
    `Bookings ▸ Tournament requests.`
  );
}

@Injectable()
export class VenueTournamentHoldService implements VenueTournamentHoldsPort {
  private readonly logger = new Logger(VenueTournamentHoldService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueTournamentHoldStore,
    private readonly bookings: VenueBookingStore,
    private readonly events: VenueBookingEvents,
    /** Golf tee sheets. Absent in hand-built services: then no course is ever asked. */
    @Optional() private readonly tee?: VenueTeeService,
    /** TASK-247c: a venue's units (lanes). Absent in hand-built services: no lanes are held. */
    @Optional() private readonly units?: VenueUnitsService,
    /** TASK-247c (q1417): the venue's inbox. Absent in hand-built services: no thread. */
    @Optional() @Inject(BUSINESS_THREADS) private readonly threads?: BusinessThreadsPort,
    /** TASK-247c (q1417): notices. Absent in hand-built services: nobody is told. */
    @Optional() private readonly notifications?: NotificationsService,
    /** TASK-247c (q1417): the venue's name for a notice. */
    @Optional() private readonly venues?: VenueService,
  ) {}

  /* ------------------------------------------------------------ the port */

  async request(ask: VenueTournamentHoldAsk): Promise<VenueTournamentHoldAnswer> {
    if (ask.start === 'lanes') {
      if (ask.lanes === undefined) return { ok: false, refusal: 'no_lanes' };
      const plan = await this.lanePlan(ask.businessId, ask.venueTypeId, ask.lanes);
      if (plan === null) return { ok: false, refusal: 'no_lanes' };
    } else {
      if (this.tee === undefined) return { ok: false, refusal: 'no_tee_sheet' };
      const offer = await this.tee.offerFor(ask.businessId, ask.venueTypeId);
      if (offer === undefined) return { ok: false, refusal: 'no_tee_sheet' };
    }
    const written = await this.dataSource.transaction(async (manager) => {
      await this.bookings.lockVenue(ask.businessId, manager);
      if ((await this.store.standing(ask.tournamentId, ask.holdKey, manager)) !== null) {
        return null;
      }
      const bookingId = await this.store.insert(ask, manager);
      return this.store.byId(bookingId, manager);
    });
    if (written === null) return { ok: false, refusal: 'already_held' };
    await this.announce(written, ask.actorUserId);
    await this.openThread(written);
    return { ok: true, hold: await this.factOf(written) };
  }

  async holdsFor(tournamentId: string): Promise<VenueTournamentHoldFact[]> {
    return this.factsOf(await this.store.forTournament(tournamentId));
  }

  async withdraw(
    tournamentId: string,
    bookingId: string,
    actorUserId: string,
  ): Promise<VenueTournamentHoldAnswer> {
    const hold = await this.store.byId(bookingId);
    if (hold?.tournamentId !== tournamentId) return { ok: false, refusal: 'not_found' };
    const moved = await this.move(hold, 'cancelled', null, actorUserId, new Date());
    if (moved === null) return { ok: false, refusal: 'illegal_transition' };
    return { ok: true, hold: moved };
  }

  /* ------------------------------------------------------- the venue's side */

  /** The tournament requests made to this venue, by window. */
  async forBusiness(businessId: string): Promise<VenueTournamentHoldFact[]> {
    return this.factsOf(await this.store.forBusiness(businessId, BUSINESS_LIMIT));
  }

  /** The venue accepts (closing the window on its sheet or lanes) or declines a tournament's request. */
  async decide(
    businessId: string,
    bookingId: string,
    decision: 'accept' | 'decline',
    notes: string | null,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueTournamentHoldFact> {
    const hold = await this.store.byId(bookingId);
    if (hold?.businessId !== businessId) {
      throw new VenueBookingRejectedError('not_found', 'No such tournament request.');
    }
    const target: VenueBookingStatus = decision === 'accept' ? 'accepted' : 'declined';
    if (!canTransitionVenueBooking(hold.status, target)) {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        `A ${hold.status} request cannot be ${target}.`,
        { status: hold.status },
      );
    }
    if (decision === 'accept') {
      const absent = hold.laneRange === null ? this.tee === undefined : this.units === undefined;
      if (absent) {
        throw new VenueBookingRejectedError(
          'not_bookable',
          hold.laneRange === null
            ? 'This course has no tee sheet here.'
            : 'This venue has no lanes here.',
        );
      }
    }
    const moved = await this.move(hold, target, notes, actorId, now);
    if (moved === null) {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        'This request was answered a moment ago.',
        { status: hold.status },
      );
    }
    return moved;
  }

  /* -------------------------------------------------------------- private */

  /**
   * The units lanes `first…last` are at this venue (q1416): the offer books
   * units exclusively and has that many lanes. `null` otherwise.
   */
  private async lanePlan(
    businessId: string,
    venueTypeId: string,
    range: { readonly first: number; readonly last: number },
  ): Promise<LanePlan | null> {
    const units = this.units;
    if (units === undefined) return null;
    const rules = await units.laneRules(businessId, venueTypeId);
    if (rules.bookingModel !== 'exclusive') return null;
    const lanes = venueLanesByNumber(
      await units.unitsOf(businessId, venueTypeId),
      range.first,
      range.last,
    );
    return lanes === null ? null : { lanes, rules };
  }

  /**
   * Holds a lanes request's units under the venue lock the caller holds: the
   * cells must be free over the window plus the turnaround (the predicate the
   * exclusion constraint enforces), and a race the constraint catches is the
   * same `unit_taken`.
   */
  private async holdLanes(
    hold: VenueTournamentHoldRecord,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    const range = hold.laneRange;
    const plan =
      range === null ? null : await this.lanePlan(hold.businessId, hold.venueTypeId, range);
    if (plan === null) {
      throw new VenueBookingRejectedError(
        'unit_taken',
        'This venue no longer has the lanes this request names.',
        { lanes: range },
      );
    }
    const slot = venueHoldSlot(
      { start: hold.startsAt, end: hold.endsAt },
      plan.rules.turnaroundMinutes,
    );
    await this.bookings.deleteLapsedHolds(hold.businessId, now, manager);
    const taken = await this.bookings.cellHolds(
      hold.businessId,
      slot.start,
      slot.end,
      now,
      manager,
    );
    const units = plan.lanes.map((lane) => lane.unit);
    const free = new Set(freeVenueUnits(units, taken, slot).map((unit) => unit.id));
    const busy = plan.lanes.filter((lane) => !free.has(lane.unit.id)).map((lane) => lane.lane);
    if (busy.length > 0) {
      throw new VenueBookingRejectedError(
        'unit_taken',
        'Lanes inside this window are already booked.',
        { lanes: busy },
      );
    }
    try {
      await this.bookings.holdUnits(
        { id: hold.bookingId, businessId: hold.businessId },
        units,
        slot,
        null,
        manager,
      );
    } catch (error) {
      if ((error as { code?: string }).code === EXCLUSION_VIOLATION) {
        throw new VenueBookingRejectedError('unit_taken', 'That was taken a moment ago.', {
          lanes: plan.lanes.map((lane) => lane.lane),
        });
      }
      throw error;
    }
  }

  /**
   * Moves the booking under the venue lock, re-checking the machine on the
   * locked row; an acceptance first checks the window is empty on the sheet
   * (or the lanes are free) and closes it, a move away from `accepted` reopens
   * it. `null` when the locked row may no longer move there.
   */
  private async move(
    hold: VenueTournamentHoldRecord,
    target: VenueBookingStatus,
    notes: string | null,
    actorId: string,
    now: Date,
  ): Promise<VenueTournamentHoldFact | null> {
    const tee = this.tee;
    const lanes = hold.laneRange !== null;
    let blocked = false;
    try {
      const moved = await this.dataSource.transaction(async (manager) => {
        await this.bookings.lockVenue(hold.businessId, manager);
        const row = await this.bookings.findForUpdate(hold.bookingId, manager);
        if (row === null || !canTransitionVenueBooking(row.status, target)) return null;
        if (target === 'accepted' && lanes) {
          await this.holdLanes(hold, now, manager);
        } else if (target === 'accepted' && tee !== undefined) {
          const taken = await tee.occupiedBetween(
            hold.businessId,
            hold.venueTypeId,
            hold.startsAt,
            hold.endsAt,
            now,
            hold.bookingId,
            manager,
          );
          if (taken.places > 0 || taken.blocks > 0) {
            throw new VenueBookingRejectedError(
              'unit_taken',
              'Tee times inside this window are already booked or closed.',
              { places: taken.places, blocks: taken.blocks },
            );
          }
          await tee.blockShotgun({
            businessId: hold.businessId,
            venueTypeId: hold.venueTypeId,
            bookingId: hold.bookingId,
            startsAt: hold.startsAt,
            endsAt: hold.endsAt,
            note: `Tournament: ${hold.label}`,
            actorId,
            reason: 'tournament',
          });
          blocked = true;
        }
        if (lanes && target !== 'accepted') {
          // TASK-247c: a lanes hold's cells go with the acceptance, in this transaction.
          await this.bookings.releaseCells(hold.bookingId, manager);
        }
        const decided = target === 'accepted' || target === 'declined';
        await this.bookings.update(
          row.id,
          {
            status: target,
            capacityBlocked: target === 'accepted',
            ...(decided ? { notes, decidedBy: actorId, decidedAt: now } : {}),
          },
          manager,
        );
        return this.store.byId(hold.bookingId, manager);
      });
      if (moved === null) return null;
      if (!lanes && hold.status === 'accepted' && target !== 'accepted') {
        await tee?.releaseShotgun(hold.bookingId, 'tournament');
      }
      await this.announce(moved, actorId);
      await this.tellThread(moved, target);
      if (target === 'accepted' || target === 'declined') await this.tellRequester(moved);
      const fact = await this.factOf(moved);
      return target === 'accepted' ? fact : { ...fact, held: false };
    } catch (error) {
      // The block is written outside the transaction (TASK-243l's write): a refused
      // acceptance takes it back.
      if (blocked) await tee?.releaseShotgun(hold.bookingId, 'tournament');
      throw error;
    }
  }

  /** The port's fact: the record without the module's own columns, with a lanes hold's lanes. */
  private async factOf(record: VenueTournamentHoldRecord): Promise<VenueTournamentHoldFact> {
    const [fact] = await this.factsOf([record]);
    /* c8 ignore next -- one record in, one fact out */
    if (fact === undefined) throw new Error('the tournament hold was not read');
    return fact;
  }

  private async factsOf(
    records: readonly VenueTournamentHoldRecord[],
  ): Promise<VenueTournamentHoldFact[]> {
    const facts: VenueTournamentHoldFact[] = [];
    for (const record of records) {
      const laneRange = record.laneRange;
      const fact: VenueTournamentHoldFact = {
        bookingId: record.bookingId,
        tournamentId: record.tournamentId,
        holdKey: record.holdKey,
        label: record.label,
        businessId: record.businessId,
        venueTypeId: record.venueTypeId,
        start: record.start,
        startsAt: record.startsAt,
        endsAt: record.endsAt,
        players: record.players,
        status: record.status,
        held: record.held,
        decidedAt: record.decidedAt,
        notes: record.notes,
      };
      if (laneRange === null) {
        facts.push(fact);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- a lanes hold is one of a few per page
      const lanes = await this.lanesOf(record, laneRange);
      facts.push(lanes === null ? fact : { ...fact, lanes });
    }
    return facts;
  }

  /**
   * A lanes hold's lanes with the venue's units (q1416): the units it holds,
   * in the venue's lane order, once accepted; before that the venue's lanes by
   * number now. `null` when the venue no longer has them.
   */
  private async lanesOf(
    record: VenueTournamentHoldRecord,
    range: { readonly first: number; readonly last: number },
  ): Promise<TournamentVenueHoldLane[] | null> {
    const units = this.units;
    if (units === undefined) return null;
    const all = await units.unitsOf(record.businessId, record.venueTypeId);
    const held = new Set(await this.store.heldUnitIds(record.bookingId));
    if (held.size > 0) {
      const ordered = all.filter((unit) => held.has(unit.id));
      return ordered.map((unit, index) => ({
        lane: range.first + index,
        unitId: unit.id,
        label: unit.label,
      }));
    }
    const lanes = venueLanesByNumber(all, range.first, range.last);
    return (
      lanes?.map((lane) => ({ lane: lane.lane, unitId: lane.unit.id, label: lane.unit.label })) ??
      null
    );
  }

  /** `venue.booking.updated` (it logs a failed publish and never throws), with no event id. */
  private async announce(hold: VenueTournamentHoldFact, actorId: string): Promise<void> {
    await this.events.updated(
      {
        id: hold.bookingId,
        eventId: null,
        businessId: hold.businessId,
        slotStart: hold.startsAt,
        slotEnd: hold.endsAt,
        status: hold.status,
      },
      actorId,
    );
  }

  /**
   * TASK-247c (q1417): the request's thread in the venue's inbox — its customer
   * is the person who asked, so the two can talk in it — and, the first time,
   * a notice to the inbox team. Never fails the request.
   */
  private async openThread(hold: VenueTournamentHoldRecord): Promise<void> {
    const threads = this.threads;
    if (threads === undefined || hold.requestedBy === null) return;
    try {
      const thread = await threads.openSystemThread({
        businessId: hold.businessId,
        customerId: hold.requestedBy,
        subjectType: BUSINESS_THREAD_SUBJECT_TYPES.tournamentHold,
        subjectId: hold.bookingId,
        title: `Tournament request · ${hold.label}`.slice(0, 200),
        body: tournamentHoldRequestLine(hold),
      });
      await this.bookings.update(hold.bookingId, { conversationId: thread.conversationId });
      if (!thread.created || this.notifications === undefined) return;
      const team = await threads.businessTeam(hold.businessId);
      if (team.length === 0) return;
      const venue = await this.venues?.bookingProfile(hold.businessId);
      await this.notifications.trigger({
        templateKey: 'business.tournament_hold_request',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          businessId: hold.businessId,
          businessName: venue?.name ?? 'your venue',
          holdLabel: hold.label,
          startsAt: iso(hold.startsAt),
          endsAt: iso(hold.endsAt),
          conversationId: thread.conversationId,
        },
        idempotencyKey: `tournament-hold-request:${hold.bookingId}`,
      });
    } catch (error) {
      this.logger.error(
        `could not route tournament hold ${hold.bookingId} into the inbox: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** TASK-247c (q1417): an answer or a withdrawal, as a line in the request's thread. */
  private async tellThread(
    hold: VenueTournamentHoldRecord,
    target: VenueBookingStatus,
  ): Promise<void> {
    const line = DECISION_LINE[target];
    if (this.threads === undefined || hold.conversationId === null || line === undefined) return;
    try {
      await this.threads.postSystemLine(
        hold.conversationId,
        hold.notes === null || target === 'cancelled' ? line : `${line} Note: ${hold.notes}`,
      );
    } catch (error) {
      this.logger.warn(
        `could not write to the thread of tournament hold ${hold.bookingId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** TASK-247c (q1417): the person who asked is told the venue's answer. */
  private async tellRequester(hold: VenueTournamentHoldRecord): Promise<void> {
    if (this.notifications === undefined || hold.requestedBy === null) return;
    try {
      const venue = await this.venues?.bookingProfile(hold.businessId);
      await this.notifications.trigger({
        templateKey: 'events.tournament_venue_hold_decision',
        recipients: [{ userId: hold.requestedBy }],
        variables: {
          tournamentId: hold.tournamentId,
          holdLabel: hold.label,
          venueName: venue?.name ?? 'The venue',
          decision: hold.status === 'accepted' ? 'accepted' : 'declined',
          detail: hold.notes ?? 'No note was added.',
        },
        idempotencyKey: `tournament-hold-decision:${hold.bookingId}:${hold.status}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not tell the organizer about tournament hold ${hold.bookingId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
