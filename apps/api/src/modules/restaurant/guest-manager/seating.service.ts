/**
 * Working the floor: seat a party, move its course, clear its tables, take a
 * table out of service, and set tables aside for a booking (P97a · `RST-2`;
 * feature map §22 row 3 "assignment, statuses, course status, party mgmt";
 * ADR-130).
 *
 * ## One transaction moves the floor and the party
 *
 * Seating a reservation also seats the reservation, and seating a waitlist
 * party also takes it out of the line — in the **same transaction** that writes
 * the seating, through `ReservationService.applyHostAction` and
 * `WaitlistService.departIn`, so the floor and the book can never disagree
 * about who is sitting down. Clearing a reservation's tables completes it. Each
 * service's notices, timers and domain events run after commit, through its
 * own `after…` half, exactly as they do when the host acts on the book.
 *
 * ## The lock order
 *
 * The venue (`RestaurantStore.lockVenue`), then the rows — the reservation or
 * the seating, then the tables in id order — then, for a waitlist party, the
 * waitlist lock and the party. Every path that takes two of these keeps this
 * order (ADR-130 §3), and every lookup that needs another connection (the
 * business's durations, the course list) runs before the first.
 *
 * ## Nothing here is gated by a plan
 *
 * Seating, clearing, courses and blocking are working the floor; a restaurant
 * whose add-on lapsed still clears the guests it has (ADR-089 §2). Setting
 * tables aside (`assign`) is taking on work and asks `can('guest_manager')`
 * of the owner, as the floor's setup does.
 */

import { Injectable } from '@nestjs/common';
import {
  ClearSeatingSchema,
  CourseUpdateSchema,
  SeatRequestSchema,
  TABLE_HOST_ACTION_STATUS,
  TableAssignmentWriteSchema,
  TableHostActionSchema,
  seatingAreaOf,
  seatingExpectedEnd,
  seatingFit,
  tableAssignmentFit,
  tableHostActionAllowed,
  type RestaurantTable,
  type TableAssignment,
  type TableFacts,
  type TableFit,
  type TableSeating,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import type { ReservationRow } from '../entities/restaurant.entities.js';
import type { RestaurantActor } from '../restaurant.announcer.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { RestaurantStore } from '../restaurant.store.js';
import { ReservationService } from '../reservations/reservation.service.js';
import { WaitlistService, type WaitlistDeparture } from '../waitlist/waitlist.service.js';
import {
  GuestManagerStore,
  type RestaurantTableRow,
  type TableSeatingRow,
} from './guest-manager.store.js';
import { toRestaurantTable, toTableAssignment, toTableSeating } from './guest-manager.views.js';
import { GuestOperationsStore } from './guest-operations.store.js';
import { PosRegistry, type PosSeatingEvent } from './pos.port.js';
import { TableCommitments } from './table-commitments.service.js';

function factsOf(table: RestaurantTableRow): TableFacts {
  return {
    id: table.id,
    minCovers: table.minCovers,
    maxCovers: table.maxCovers,
    status: table.status,
    archived: table.archivedAt !== null,
  };
}

function refused(fit: Extract<TableFit, { ok: false }>): RestaurantRejectedError {
  const message = {
    table_unavailable: 'One of these tables is not free.',
    too_small: 'That table is for a larger party.',
    too_large: 'These tables do not seat that many.',
    overlap: 'One of these tables is already set aside for then.',
  }[fit.refusal];
  return new RestaurantRejectedError('table_refused', message, {
    refusal: fit.refusal,
    tableIds: [...fit.tableIds],
  });
}

function notFound(): RestaurantRejectedError {
  return new RestaurantRejectedError('not_found', 'Not found.');
}

@Injectable()
export class SeatingService {
  constructor(
    private readonly store: GuestManagerStore,
    private readonly restaurant: RestaurantStore,
    private readonly commitments: TableCommitments,
    private readonly reservations: ReservationService,
    private readonly waitlist: WaitlistService,
    private readonly capabilities: RestaurantCapabilities,
    private readonly config: ConfigStore,
    private readonly operations: GuestOperationsStore,
    private readonly pos: PosRegistry,
  ) {}

  /* ------------------------------------------------------------------- seat */

  async seat(
    businessId: string,
    body: unknown,
    actorId: string,
    now = new Date(),
  ): Promise<TableSeating> {
    const request = parse(SeatRequestSchema, body);
    const settings = await this.restaurant.settingsOf(businessId);
    const durations = settings?.durations ?? [];
    const { party } = request;

    // A waitlist party's size is fixed when it joins (nothing edits it), so it
    // is read before the transaction and the fit is decided before the party
    // leaves the line.
    const waiting =
      party.kind === 'waitlist' ? await this.restaurant.findParty(party.partyId) : null;
    if (party.kind === 'waitlist' && (waiting === null || waiting.businessId !== businessId)) {
      throw notFound();
    }

    const outcome = await this.restaurant.transaction(async (manager) => {
      await this.restaurant.lockVenue(businessId, manager);
      // Refuse before anything moves: the booking, then the tables, are read
      // under the venue lock (which every change of a booking's size takes),
      // the fit is asked, and only then does the reservation or the party move.
      let partySize: number;
      if (party.kind === 'reservation') {
        const booking = await this.restaurant.lockReservation(party.reservationId, manager);
        if (booking === null || booking.businessId !== businessId) throw notFound();
        partySize = booking.partySize;
      } else {
        partySize = party.kind === 'walk_in' ? party.partySize : (waiting?.partySize ?? 0);
      }
      const tables = await this.store.lockTables(businessId, request.tableIds, manager);
      const fit = seatingFit(request.tableIds, tables.map(factsOf), partySize);
      if (!fit.ok) throw refused(fit);

      let reservation: ReservationRow | null = null;
      let departure: WaitlistDeparture | null = null;
      if (party.kind === 'reservation') {
        reservation = await this.reservations.applyHostAction(manager, {
          businessId,
          reservationId: party.reservationId,
          action: 'seat',
          note: null,
          now,
          // Only a no-show reads the grace; seating never does.
          graceMinutes: 0,
        });
      } else if (party.kind === 'waitlist') {
        departure = await this.waitlist.departIn(manager, businessId, party.partyId, 'seated', now);
      }
      const byId = new Map(tables.map((table) => [table.id, table]));
      const seating = await this.store.insertSeating(
        {
          businessId,
          partyKind: party.kind,
          reservationId: reservation?.id ?? null,
          waitlistPartyId: departure?.row.id ?? null,
          partySize,
          areaId: seatingAreaOf(request.tableIds.map((id) => byId.get(id)?.areaId ?? null)),
          seatedAt: now,
          // A reservation is expected to leave when its booking ends; anybody
          // else by the business's durations — which is what holds their covers.
          expectedEndAt: reservation?.endsAt ?? seatingExpectedEnd(durations, partySize, now),
          seatedBy: actorId,
          tableIds: request.tableIds,
        },
        manager,
      );
      await this.store.setStatus(request.tableIds, 'seated', now, manager);
      return { seating, reservation, departure };
    });

    if (outcome.reservation !== null) {
      await this.reservations.afterHostAction(businessId, outcome.reservation, 'seat', actorId);
    }
    if (outcome.departure !== null) {
      await this.waitlist.afterDepart(outcome.departure, this.actor(actorId), now);
    }
    await this.tellPos(outcome.seating, 'opened', now);
    return toTableSeating(outcome.seating);
  }

  /* ------------------------------------------------------------------ clear */

  /** The party leaves: its tables go to be bussed (or straight back), a reservation completes. */
  async clear(
    businessId: string,
    seatingId: string,
    body: unknown,
    actorId: string,
    now = new Date(),
  ): Promise<TableSeating> {
    const { nextStatus } = parse(ClearSeatingSchema, body);
    const outcome = await this.restaurant.transaction(async (manager) => {
      await this.restaurant.lockVenue(businessId, manager);
      const seating = await this.store.lockSeating(businessId, seatingId, manager);
      if (seating === null) throw notFound();
      if (seating.clearedAt !== null) {
        throw new RestaurantRejectedError(
          'invalid_transition',
          'These tables were already cleared.',
          {
            from: 'cleared',
          },
        );
      }
      let completed: ReservationRow | null = null;
      if (seating.reservationId !== null) {
        const booking = await this.restaurant.lockReservation(seating.reservationId, manager);
        // The host may already have completed the booking from the book.
        if (booking?.status === 'seated') {
          completed = await this.reservations.applyHostAction(manager, {
            businessId,
            reservationId: booking.id,
            action: 'complete',
            note: null,
            now,
            graceMinutes: 0,
          });
        }
      }
      const tables = await this.store.lockTables(businessId, seating.tableIds, manager);
      await this.store.clearSeating(seatingId, now, actorId, manager);
      const stillSeated = tables.filter((table) => table.status === 'seated').map((t) => t.id);
      await this.store.setStatus(stillSeated, nextStatus, now, manager);
      return {
        seating: (await this.store.findSeating(businessId, seatingId, manager)) ?? seating,
        completed,
      };
    });
    if (outcome.completed !== null) {
      await this.reservations.afterHostAction(businessId, outcome.completed, 'complete', actorId);
    }
    await this.tellPos(outcome.seating, 'cleared', now);
    return toTableSeating(outcome.seating);
  }

  /* ----------------------------------------------------------------- course */

  async course(businessId: string, seatingId: string, body: unknown): Promise<TableSeating> {
    const { courseStatus } = parse(CourseUpdateSchema, body);
    if (courseStatus !== null) {
      const courses = await this.config.get('guest_manager.course_statuses');
      if (!courses.includes(courseStatus)) {
        throw new RestaurantRejectedError('invalid', 'That is not one of this floor’s courses.', {
          field: 'courseStatus',
          courses: [...courses],
        });
      }
    }
    const seating = await this.restaurant.transaction(async (manager) => {
      const found = await this.store.lockSeating(businessId, seatingId, manager);
      if (found === null) throw notFound();
      if (found.clearedAt !== null) {
        throw new RestaurantRejectedError(
          'invalid_transition',
          'These tables were already cleared.',
          {
            from: 'cleared',
          },
        );
      }
      await this.store.setCourse(seatingId, courseStatus, manager);
      return { ...found, courseStatus };
    });
    return toTableSeating(seating);
  }

  /* ----------------------------------------------------------- table action */

  /** Block, unblock or mark a bussed table clean. */
  async tableAction(
    businessId: string,
    tableId: string,
    body: unknown,
    now = new Date(),
  ): Promise<RestaurantTable> {
    const { action } = parse(TableHostActionSchema, body);
    const table = await this.restaurant.transaction(async (manager) => {
      const [found] = await this.store.lockTables(businessId, [tableId], manager);
      if (found === undefined || found.archivedAt !== null) throw notFound();
      if (!tableHostActionAllowed(found.status, action)) {
        throw new RestaurantRejectedError(
          'invalid_transition',
          `A ${found.status} table cannot be ${action.replace('_', ' ')}ed.`,
          { from: found.status, action },
        );
      }
      const status = TABLE_HOST_ACTION_STATUS[action];
      await this.store.setStatus([tableId], status, now, manager);
      return { ...found, status, statusChangedAt: now };
    });
    return toRestaurantTable(table);
  }

  /* ------------------------------------------------------------ assignments */

  /** Set tables — or a whole floor plan, a room — aside for a reservation or an accepted venue booking. */
  async assign(
    businessId: string,
    body: unknown,
    actorId: string,
    now = new Date(),
  ): Promise<TableAssignment[]> {
    const request = parse(TableAssignmentWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId);
    const assigned = await this.restaurant.transaction(async (manager) => {
      await this.restaurant.lockVenue(businessId, manager);
      const window = await this.commitments.windowOf(
        businessId,
        request.subjectType,
        request.subjectId,
        now,
        manager,
      );
      if (window === null) {
        throw new RestaurantRejectedError(
          'not_assignable',
          request.subjectType === 'reservation'
            ? 'Tables can be set aside only for a booking that still stands.'
            : 'Tables can be set aside only for an accepted venue booking.',
          { subjectType: request.subjectType },
        );
      }
      let tableIds: readonly string[];
      if (request.floorPlanId !== undefined) {
        const plan = await this.store.lockPlan(businessId, request.floorPlanId, manager);
        if (plan === null || plan.archivedAt !== null) {
          throw new RestaurantRejectedError('invalid', 'No such floor plan.', {
            field: 'floorPlanId',
          });
        }
        tableIds = await this.store.liveTableIdsOfPlan(businessId, plan.id, manager);
        if (tableIds.length === 0) {
          throw new RestaurantRejectedError('invalid', 'That floor plan has no tables.', {
            field: 'floorPlanId',
          });
        }
      } else {
        tableIds = request.tableIds ?? [];
      }
      const tables = await this.store.lockTables(businessId, tableIds, manager);
      const taken = (await this.commitments.ofTables(businessId, tableIds, now, manager)).filter(
        (commitment) =>
          !(
            commitment.subjectType === request.subjectType &&
            commitment.subjectId === request.subjectId
          ),
      );
      // A room is set aside whole: P44 accepted the venue booking against the
      // room's capacity, so only whether the tables are free is asked.
      const partySize = request.floorPlanId === undefined ? window.partySize : null;
      const fit = tableAssignmentFit(tableIds, tables.map(factsOf), partySize, window, taken);
      if (!fit.ok) throw refused(fit);
      await this.store.insertAssignments(
        businessId,
        tableIds,
        request.subjectType,
        request.subjectId,
        actorId,
        manager,
      );
      return this.commitments.ofTables(businessId, tableIds, now, manager);
    });
    return assigned
      .filter(
        (commitment) =>
          commitment.subjectType === request.subjectType &&
          commitment.subjectId === request.subjectId,
      )
      .map(toTableAssignment);
  }

  /** Release one table from a booking. Never gated. */
  async unassign(businessId: string, assignmentId: string): Promise<void> {
    const removed = await this.restaurant.transaction(async (manager) => {
      await this.restaurant.lockVenue(businessId, manager);
      return this.store.deleteAssignment(businessId, assignmentId, manager);
    });
    if (!removed) throw notFound();
  }

  /** Every live commitment at this business, optionally only those overlapping `[from, to)`. */
  async assignments(
    businessId: string,
    window: { readonly from?: Date; readonly to?: Date },
    now = new Date(),
  ): Promise<TableAssignment[]> {
    const live = await this.commitments.ofBusiness(businessId, now);
    return live
      .filter(
        (commitment) =>
          (window.from === undefined || commitment.end.getTime() > window.from.getTime()) &&
          (window.to === undefined || commitment.start.getTime() < window.to.getTime()),
      )
      .toSorted((left, right) => left.start.getTime() - right.start.getTime())
      .map(toTableAssignment);
  }

  /* ---------------------------------------------------------------- private */

  /**
   * P97b: the business's chosen till hears that a check opened or closed
   * (ADR-131 §6). After commit and never raised — `PosRegistry` swallows a
   * failing adapter, and an unreadable setting is `none`.
   */
  private async tellPos(
    seating: TableSeatingRow,
    change: PosSeatingEvent['change'],
    now: Date,
  ): Promise<void> {
    let provider: string | undefined;
    try {
      provider = (await this.operations.settings(seating.businessId))?.posProvider;
    } catch {
      provider = undefined;
    }
    if (provider === undefined) return;
    await this.pos.seatingChanged(provider, {
      businessId: seating.businessId,
      seatingId: seating.id,
      change,
      partyKind: seating.partyKind,
      partySize: seating.partySize,
      tableIds: seating.tableIds,
      at: now.toISOString(),
    });
  }

  private actor(actorId: string): RestaurantActor {
    return { type: 'business', id: actorId };
  }
}
