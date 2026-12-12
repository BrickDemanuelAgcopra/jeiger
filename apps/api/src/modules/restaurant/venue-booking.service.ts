/**
 * Venue bookings — `EVT-4`, `RST-4`, `INB-1` routing (PDD §8.5; P44).
 *
 * > "`event.confirmed` (or `event.sent` if config `venue.request_on_send=true`) →
 * > `venue_bookings` row → routed into the business inbox as a "Venue request"
 * > thread with Accept / Decline / Propose time actions. Acceptance blocks
 * > capacity for the slot" — PDD §8.5
 *
 * ## The request is the platform's; the decision is the venue's
 *
 * Nobody *asks* for a booking over HTTP. The organizer chose the venue on the
 * event — `venue.book` was asked then, against the venue's categories
 * (`EventCapabilities.assertVenueBooking`) — and the request follows from the
 * event reaching the configured point. The venue answers through three gated
 * routes, and every answer is one transaction, one system line in the thread,
 * one notification to the organizer and one `venue.booking.updated`.
 *
 * ## Capacity is enforced on acceptance, and nowhere else
 *
 * A request is only a request: a venue may hold three for one Friday and accept
 * the one that fits. Accepting takes the venue's advisory lock, sums the places
 * other accepted bookings hold for an overlapping slot, and refuses with
 * `capacity` when this party does not fit in `venue_capacity`. Since P81 the
 * room's reservations count too — their peak over the slot, read under the same
 * lock every reservation write takes (ADR-089 §3). The declared
 * availability is a hint the search shows, never a refusal here — the venue
 * is the one who knows whether Friday's 23:00 close is negotiable.
 *
 * ## Everything after the commit is best-effort
 *
 * The booking row is the record. The thread line, the notification and the
 * domain event each log and carry on when they fail, because a venue told "your
 * acceptance failed" when it did not would accept again — and the second one is
 * refused as an illegal transition.
 *
 * ## Idempotent under redelivery
 *
 * `venue_bookings_active_event_key` allows one standing booking per event, so a
 * second `event.confirmed` finds the first. A booking whose thread could not be
 * opened the first time is routed again on the next delivery rather than left
 * invisible in the inbox.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  venueBookingReferencePrefix,
  BUSINESS_THREAD_SUBJECT_TYPES,
  VENUE_BOOKING_DECISION_STATUS,
  VenueBookingProposeTimeSchema,
  canTransitionVenueBooking,
  freeVenueUnits,
  isActiveVenueBooking,
  openSeatingHoldings,
  venueBookingStatusAt,
  pickVenueUnits,
  venueHoldSlot,
  venueUnitsNeeded,
  peakOccupancy,
  type ConfigContext,
  type EventState,
  type PermissionKey,
  type VenueBookingDecision,
  type VenueBookingStatus,
  type VenueCalendar,
  type VenueUnitChoices,
  type VenuePreorderItem,
  type VenueRouting,
  type VenueCellHold,
  type VenueSlotQuote,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { ProductService } from '../business/products/product.service.js';
import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import { VenueService } from '../business/venue/venue.service.js';
import {
  VenueUnitsService,
  type VenueLaneRules,
  type VenueUnitFacts,
} from '../business/venue/venue-units.service.js';
import { FlagsService } from '../flags/flags.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { RbacService } from '../config/rbac/rbac.service.js';
import {
  EVENT_BOOKINGS,
  type EventBookingFacts,
  type EventBookingsPort,
} from '../event/bookings/event-bookings.port.js';
import { NotificationsService } from '../notification/notifications.service.js';
import {
  BUSINESS_THREADS,
  type BusinessThreadsPort,
} from '../social/inbox/business-threads.port.js';
import type { VenueBookingRow } from './entities/venue-booking.entity.js';
import { GuestManagerStore } from './guest-manager/guest-manager.store.js';
import { RestaurantStore } from './restaurant.store.js';
import { ThemeNoticeService } from './theme-notice.service.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingEvents } from './venue-booking.events.js';
import { VenueBookingPriceService } from './venue-booking-price.service.js';
import { VenueBookingStore, type VenueBookingFilter } from './venue-booking.store.js';
import { VenueTeeService, type VenueTeeAsk, type VenueTeePlan } from './venue-tee.service.js';

const UNIQUE_VIOLATION = '23505';
/** `venue_cell_holds_no_overlap`: a cell already held over an overlapping slot. */
const EXCLUSION_VIOLATION = '23P01';
const MS_PER_MINUTE = 60_000;
/** The most bookings one calendar window draws (a week of a busy club). */
const CALENDAR_LIMIT = 500;

/** Who sees a Venue request thread, and who may answer it — PRD §12 q231. */
const THREAD_PERMISSION = 'permission.inbox.manage' satisfies PermissionKey;
const DECISION_PERMISSION = 'permission.reservation.manage' satisfies PermissionKey;

/**
 * A booking with its event's title (P54).
 *
 * The title is not a column: it is resolved through `EVENT_BOOKINGS` when the
 * row is read, because `modules/restaurant` may not read `events` and because a
 * corrected title should read as corrected. Kept beside the row rather than
 * spread into it so nothing can mistake it for something the table holds.
 */
export interface BookingWithEvent {
  readonly row: VenueBookingRow;
  readonly eventTitle: string | null;
  /** TASK-241a: the units it was given; empty when none were. */
  readonly unitIds?: readonly string[];
}

/** What a trigger was: PDD §8.5's two points in the event's life. */
export type VenueBookingTrigger = 'sent' | 'confirmed';

/** A decision's optional parts: the note to the organizer and, for a proposal, the slot. */
export interface VenueBookingDecisionInput {
  readonly notes?: string | undefined;
  /** TASK-241a: the venue's choice of units on an acceptance. */
  readonly unitIds?: readonly string[] | undefined;
  readonly slot?: { readonly start: string; readonly end: string } | undefined;
}

/**
 * Has the event reached the point at which its venue is asked?
 *
 * `Confirmed` always; `Sent` and `PartiallyAccepted` only when
 * `venue.request_on_send` is on. Exported because the trigger listener and the
 * reconciliation after an edit must agree on it.
 */
/** A negotiation still running — the only time a re-verification may jump the trigger. */
function isNegotiating(state: EventState): boolean {
  return state === 'Sent' || state === 'PartiallyAccepted' || state === 'Confirmed';
}

export function venueRequestDue(state: EventState, requestOnSend: boolean): boolean {
  if (state === 'Confirmed') return true;
  return requestOnSend && (state === 'Sent' || state === 'PartiallyAccepted');
}

@Injectable()
export class VenueBookingService {
  private readonly logger = new Logger(VenueBookingService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueBookingStore,
    private readonly bookingEvents: VenueBookingEvents,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    @Inject(BUSINESS_THREADS) private readonly threads: BusinessThreadsPort,
    private readonly venues: VenueService,
    private readonly products: ProductService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigStore,
    private readonly notices: ThemeNoticeService,
    private readonly rbac: RbacService,
    private readonly reservations: RestaurantStore,
    private readonly floor: GuestManagerStore,
    private readonly units: VenueUnitsService,
    private readonly flags: FlagsService,
    /** TASK-243c: golf tee times. Absent in hand-built services: no places are taken. */
    @Optional() private readonly tee?: VenueTeeService,
    /** TASK-243g: external booking links. Absent in hand-built services: none. */
    @Optional() private readonly offers?: VenueOffersService,
    /** TASK-243p: an acceptance copies the price onto the booking. Absent: priced at payment. */
    @Optional() private readonly prices?: VenueBookingPriceService,
  ) {}

  /*
   * ---------------------------------------------------------------- the trigger
   */

  /**
   * `event.sent` or `event.confirmed` arrived for this event.
   *
   * Requests the venue and tells the theme products' businesses. Answers the
   * booking that now stands, or `null` when this trigger is not the configured
   * one or the event has no venue to book (its theme notices still go).
   */
  async onTrigger(eventId: string, trigger: VenueBookingTrigger): Promise<VenueBookingRow | null> {
    const requestOnSend = await this.config.get('venue.request_on_send');
    // `event.confirmed` always qualifies: with the flag on, an event that went
    // straight to confirmed still needs its venue asked, and one already asked at
    // send finds its booking and does nothing.
    if (trigger === 'sent' && !requestOnSend) {
      // TASK-241c: Send is what confirms an instant booking's hold, whatever
      // `venue.request_on_send` says about requests.
      const standing = await this.store.findActiveForEvent(eventId);
      if (standing?.status !== 'held') return null;
      const facts = await this.events.factsFor(eventId);
      return facts === undefined ? null : this.confirmHold(standing, facts);
    }

    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) return null;
    const booking = await this.requestFor(facts);
    await this.notices.notify(facts);
    return booking;
  }

  /**
   * An event that already had its venue asked was cancelled, archived, moved to
   * another venue or another slot — or had a venue added after the fact.
   *
   * An acceptance is for a venue and a slot; one for a different slot is not an
   * acceptance of this one. So a standing booking that no longer matches is
   * withdrawn (releasing its capacity) and, if the event is past its trigger
   * point, a fresh request is made. PRD §12 q229 records that this is a working
   * rule rather than a documented one.
   *
   * `reverifyVenue` (P47, PDD §8.4, `event.counter.auto_reverify_venue`): an
   * organizer approved a counter-proposal that moved the venue and the platform
   * is configured to ask the new venue at once, so the request is made even
   * before the event reaches its trigger point. Cost-share reads the config key;
   * this service only honours the flag the domain event carries.
   */
  async reconcile(
    eventId: string,
    actorId: string | null,
    options: { readonly reverifyVenue?: boolean } = {},
  ): Promise<VenueBookingRow | null> {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined) return null;

    if (facts.status === 'cancelled' || facts.status === 'archived') {
      await this.cancelForEvent(eventId, `the event was ${facts.status}`, actorId);
      return null;
    }

    const active = await this.store.findActiveForEvent(eventId);
    if (active !== null && !(await this.stillMatches(active, facts))) {
      await this.cancelForEvent(eventId, 'the event’s venue or time changed', actorId);
    }

    const requestOnSend = await this.config.get('venue.request_on_send');
    const reverify = options.reverifyVenue === true && isNegotiating(facts.state);
    if (!reverify && !venueRequestDue(facts.state, requestOnSend)) return null;
    const booking = await this.requestFor(facts);
    await this.notices.notify(facts);
    return booking;
  }

  /**
   * TASK-243o: the booking still describes its event — read the minutes it was
   * extended by only when it runs past the event's end, so every other booking
   * is judged with no read at all.
   */
  private async stillMatches(booking: VenueBookingRow, facts: EventBookingFacts): Promise<boolean> {
    if (matches(booking, facts)) return true;
    if (!runsPastEvent(booking, facts)) return false;
    return matches(booking, facts, await this.store.extendedMinutes(booking.id));
  }

  /** The request itself. Idempotent; see the header. */
  async requestFor(facts: EventBookingFacts): Promise<VenueBookingRow | null> {
    const venueId = facts.venueBusinessId;
    if (venueId === null) return null;
    if (facts.status === 'cancelled' || facts.status === 'archived') return null;
    if (facts.startsAt === null || facts.durationMin === null || facts.organizerUserId === null) {
      this.logger.warn(
        `event ${facts.eventId} has a venue but no complete slot or organizer; not requested`,
      );
      return null;
    }

    let existing = await this.store.findActiveForEvent(facts.eventId);
    if (existing?.status === 'held') {
      // TASK-241c: an instant booking's hold is confirmed, not requested again.
      // One that lapsed is written `expired` and the venue is asked as before.
      const confirmed = await this.confirmHold(existing, facts);
      if (confirmed !== null) return confirmed;
      existing = await this.store.findActiveForEvent(facts.eventId);
    }
    if (existing !== null) {
      if (existing.conversationId === null) await this.route(existing, facts);
      return existing;
    }

    // TASK-243g (`BIZ-10`): the venue takes this booking on its own site, so it is
    // never asked here and nothing is charged; the event keeps it as its place.
    const typeId = facts.venueSetupTypeId ?? null;
    if (typeId !== null && this.offers !== undefined) {
      if ((await this.offers.externalBookingUrl(venueId, typeId)) !== null) {
        this.logger.log(
          `venue ${venueId} books event ${facts.eventId} on its own site; not requested`,
        );
        return null;
      }
    }

    const venue = await this.venues.bookingProfile(venueId);
    if (venue === undefined || !venue.bookable) {
      // The venue stopped being bookable between the organizer choosing it and
      // the event reaching its trigger. Recorded, not thrown: a redelivery would
      // find the same answer.
      this.logger.warn(`venue ${venueId} for event ${facts.eventId} is no longer bookable`);
      return null;
    }

    const slotStart = facts.startsAt;
    const slotEnd = new Date(slotStart.getTime() + facts.durationMin * MS_PER_MINUTE);
    const preorder = await this.preorderFor(facts.themeProductIds, venueId);

    let booking: VenueBookingRow;
    try {
      booking = await this.store.insert({
        eventId: facts.eventId,
        businessId: venueId,
        slotStart,
        slotEnd,
        partySize: facts.partySize,
        preorder,
      });
    } catch (error) {
      if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
      // A concurrent delivery won. Its booking is this booking.
      return this.store.findActiveForEvent(facts.eventId);
    }

    await this.route(booking, facts, venue.name);
    await this.bookingEvents.updated(booking, facts.organizerUserId);
    return booking;
  }

  /**
   * Put the request in the venue's inbox and tell whoever works it.
   *
   * The thread's customer is the organizer, so the two can talk in it; its
   * business side is everyone holding `permission.inbox.manage` at the venue —
   * a Manager, not a Billing Only account.
   */
  private async route(
    booking: VenueBookingRow,
    facts: EventBookingFacts,
    venueName?: string,
    instant = false,
  ): Promise<void> {
    if (facts.organizerUserId === null) return;
    const title = facts.title ?? 'Untitled event';
    try {
      const thread = await this.threads.openSystemThread({
        businessId: booking.businessId,
        customerId: facts.organizerUserId,
        subjectType: BUSINESS_THREAD_SUBJECT_TYPES.venueBooking,
        subjectId: booking.id,
        /*
         * An instant booking is already confirmed: the venue is told so, not
         * asked to answer (prod walk, 2026-11-23).
         */
        title: instant ? `Instant booking · ${title}` : `Venue request · ${title}`,
        body: requestLine(booking, title, facts.venueSetup ?? null, facts.timezone, instant),
      });
      await this.store.update(booking.id, { conversationId: thread.conversationId });
      booking.conversationId = thread.conversationId;
      if (!thread.created) return;

      const name = venueName ?? (await this.venues.bookingProfile(booking.businessId))?.name;
      const team = await this.threads.businessTeam(booking.businessId);
      if (team.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.venue_request',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          businessName: name ?? 'your venue',
          eventTitle: title,
          slotStart: booking.slotStart.toISOString(),
          partySize: String(booking.partySize),
          inboxUrl: `/b/${booking.businessId}/inbox/${thread.conversationId}`,
        },
        idempotencyKey: `venue-request:${booking.id}`,
      });
    } catch (error) {
      this.logger.error(
        `could not route venue booking ${booking.id} into the inbox: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * `RST-4`'s pre-order: the themed products the venue itself sells.
   *
   * One of each (PRD §12 q228 — no document says how many), at the price and
   * currency the catalogue holds now. A product that is no longer public is
   * left out rather than failing the request.
   */
  private async preorderFor(
    productIds: readonly string[],
    venueId: string,
  ): Promise<VenuePreorderItem[]> {
    const items: VenuePreorderItem[] = [];
    for (const productId of productIds) {
      try {
        // Sequential: a handful of theme products (`event.max_theme_products`).
        // oxlint-disable-next-line no-await-in-loop
        const product = await this.products.getPublic(productId);
        if (product.businessId !== venueId) continue;
        items.push({
          productId: product.id,
          name: product.name,
          quantity: 1,
          unitPriceMinor: product.priceMinor === null ? null : Number(product.priceMinor),
          currency: product.currency ?? null,
        });
      } catch {
        this.logger.debug?.(`theme product ${productId} is not public; left out of the pre-order`);
      }
    }
    return items;
  }

  /*
   * --------------------------------------------------------------- the decision
   */

  /** Accept, decline or propose a time — PDD §8.5's three inbox actions. */
  async decide(
    businessId: string,
    bookingId: string,
    decision: VenueBookingDecision,
    input: VenueBookingDecisionInput,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueBookingRow> {
    const booking = await this.store.findById(bookingId);
    // TASK-247b (q1412): a tournament's booking is decided through
    // `VenueTournamentHoldService`, whose answer the venue reads without an event.
    if (booking === null || booking.businessId !== businessId || booking.eventId === null) {
      throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    }
    const target = VENUE_BOOKING_DECISION_STATUS[decision];
    // TASK-241c: a hold is the platform's to confirm (the venue agreed in
    // advance by offering instant booking), never the venue's to answer.
    if (booking.status === 'held') {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        'This is an instant booking’s hold; it is confirmed when the organizer sends.',
      );
    }
    assertTransition(booking.status, target);

    const proposed = decision === 'propose_time' ? parseProposal(input, now) : null;

    let capacity: number | null = null;
    if (decision === 'accept') {
      const venue = await this.venues.bookingProfile(businessId);
      if (venue === undefined || !venue.bookable || venue.capacity === null) {
        throw new VenueBookingRejectedError(
          'not_bookable',
          'This listing is not currently a bookable venue, so nothing can be accepted.',
        );
      }
      capacity = venue.capacity;
    }
    const unitPlan = decision === 'accept' ? await this.unitPlanFor(booking, input) : null;
    const teePlan = decision === 'accept' ? await this.teePlanFor(booking) : null;
    // TASK-243p: the offer's terms, read before the lock; the price is made under it.
    const terms =
      unitPlan === null || this.prices === undefined
        ? undefined
        : await this.prices.termsFor(booking.businessId, unitPlan.typeId);

    const decided = await this.dataSource.transaction(async (manager) => {
      // The venue lock first, then the row: every acceptance takes them in this
      // order, so two cannot deadlock.
      if (capacity !== null) await this.store.lockVenue(businessId, manager);

      const row = await this.store.findForUpdate(bookingId, manager);
      /* c8 ignore next 3 -- deleted between the read and the lock; nothing deletes bookings. */
      if (row === null) {
        throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
      }
      // Re-checked under the lock: a colleague may have answered a moment ago.
      assertTransition(row.status, target);

      if (capacity !== null) await this.assertRoom(row, capacity, now, manager);

      // TASK-241a/b: the courts. Lapsed holds go first (the constraint cannot
      // see the clock), then the free units under the lock, then the insert the
      // exclusion constraint has the last word on.
      if (unitPlan !== null) {
        const taken = await this.assignUnits(row, unitPlan, input.unitIds, now, manager);
        // TASK-243p: priced by the occupancy before these units, copied onto the booking.
        if (terms !== undefined && this.prices !== undefined) {
          const { quote, occupancyBp } = this.prices.price(
            terms,
            {
              slot: { start: row.slotStart, end: row.slotEnd },
              cellSlot: taken.slot,
              units: unitPlan.units,
              chosenIds: taken.chosenIds,
              holds: taken.holds,
            },
            true,
          );
          await this.prices.copy(row, terms, quote, occupancyBp, manager);
        }
      }
      // TASK-243c: a golf request at a tee time takes its places, or is refused when full.
      if (teePlan !== null && this.tee !== undefined) {
        const refusal = await this.tee.take(teePlan.plan, row, teePlan.ask, null, now, manager);
        if (refusal !== null) {
          throw new VenueBookingRejectedError(
            'unit_taken',
            `That tee time does not have ${teePlan.ask.places} places free.`,
            { requested: teePlan.ask.places },
          );
        }
      }

      const patch = {
        status: target,
        capacityBlocked: target === 'accepted',
        proposedSlotStart: proposed?.start ?? null,
        proposedSlotEnd: proposed?.end ?? null,
        // The note belongs to this decision; an old one is not repeated on the next.
        notes: input.notes ?? null,
        decidedBy: actorId,
        decidedAt: now,
      };
      await this.store.update(row.id, patch, manager);
      return Object.assign(row, patch);
    });

    await this.announceDecision(decided, decision, actorId);
    return decided;
  }

  private async announceDecision(
    booking: VenueBookingRow,
    decision: VenueBookingDecision,
    actorId: string,
  ): Promise<void> {
    const proposal =
      booking.proposedSlotStart === null || booking.proposedSlotEnd === null
        ? null
        : `${booking.proposedSlotStart.toISOString()} to ${booking.proposedSlotEnd.toISOString()}`;

    if (booking.conversationId !== null) {
      await this.threads.postSystemLine(
        booking.conversationId,
        decisionLine(decision, proposal, booking.notes),
      );
    }

    const eventId = booking.eventId;
    if (eventId === null) {
      await this.bookingEvents.updated(booking, actorId);
      return;
    }
    try {
      const [facts, venue] = await Promise.all([
        this.events.factsFor(eventId),
        this.venues.bookingProfile(booking.businessId),
      ]);
      if (facts?.organizerUserId !== null && facts?.organizerUserId !== undefined) {
        await this.notifications.trigger({
          templateKey: 'events.venue_booking_decision',
          recipients: [{ userId: facts.organizerUserId }],
          variables: {
            venueName: venue?.name ?? 'The venue',
            eventTitle: facts.title ?? 'your event',
            decision: DECISION_PHRASE[decision],
            detail:
              [proposal === null ? null : `Proposed time: ${proposal}.`, booking.notes]
                .filter((part): part is string => part !== null)
                .join(' ') || 'No note was added.',
            eventUrl: `/events/${eventId}`,
          },
          idempotencyKey: `venue-decision:${booking.id}:${booking.status}:${booking.decidedAt?.getTime() ?? 0}`,
        });
      }
    } catch (error) {
      this.logger.warn(
        `could not tell the organizer about venue booking ${booking.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }

    await this.bookingEvents.updated(booking, actorId);
  }

  /*
   * ------------------------------------------------------------- withdrawal
   */

  /** Withdraw the event's standing booking, releasing any capacity it held. */
  async cancelForEvent(
    eventId: string,
    reason: string,
    actorId: string | null,
  ): Promise<VenueBookingRow | null> {
    const active = await this.store.findActiveForEvent(eventId);
    if (active === null) return null;

    const cancelled = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.findForUpdate(active.id, manager);
      if (row === null || !canTransitionVenueBooking(row.status, 'cancelled')) return null;
      const patch = { status: 'cancelled' as const, capacityBlocked: false };
      await this.store.update(row.id, patch, manager);
      // TASK-241a/b: its courts are free again.
      await this.store.releaseCells(row.id, manager);
      return Object.assign(row, patch);
    });
    if (cancelled === null) return null;

    if (cancelled.conversationId !== null) {
      await this.threads.postSystemLine(
        cancelled.conversationId,
        `This venue request was withdrawn: ${reason}.`,
      );
    }
    await this.bookingEvents.updated(cancelled, actorId);
    return cancelled;
  }

  /**
   * Refuse with `capacity` when this booking's party does not fit the room for
   * its slot, beside accepted bookings, reservations and walk-in seatings. Under
   * the venue lock the caller holds.
   */
  private async assertRoom(
    row: VenueBookingRow,
    capacity: number,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    const businessId = row.businessId;
    const bookings = await this.store.placesHeld(
      businessId,
      row.slotStart,
      row.slotEnd,
      row.id,
      manager,
    );
    // P81: the room's reservations draw on the same places (ADR-089 §3).
    // Their peak over the slot, under the same lock every reservation write
    // takes, so a table booked a moment ago is counted.
    // P97a (q535): and the parties the floor seated with no reservation.
    const reserved = peakOccupancy(
      [
        ...(await this.reservations.reservationHoldings(
          businessId,
          row.slotStart,
          row.slotEnd,
          now,
          null,
          manager,
        )),
        ...openSeatingHoldings(
          await this.floor.openPartySeatings(businessId, row.slotEnd, manager),
          now,
        ),
      ],
      row.slotStart,
      row.slotEnd,
    );
    const held = bookings + reserved;
    if (held + row.partySize > capacity) {
      throw new VenueBookingRejectedError(
        'capacity',
        `Accepting this would put ${held + row.partySize} people in a venue for ${capacity}.`,
        { capacity, held, reserved, partySize: row.partySize },
      );
    }
  }

  /*
   * -------------------------------------------------- holds (TASK-241c)
   */

  /**
   * Confirm an instant booking's hold: `accepted`, its cells kept for good, and
   * the venue told in its inbox that the booking is already confirmed. Under the
   * venue lock, with the room's capacity checked as an acceptance checks it.
   * Answers null when the hold lapsed (written `expired`, cells freed) or is no
   * longer a hold, so the caller asks the venue as before.
   */
  async confirmHold(
    hold: VenueBookingRow,
    facts: EventBookingFacts,
    now: Date = new Date(),
  ): Promise<VenueBookingRow | null> {
    const venue = await this.venues.bookingProfile(hold.businessId);
    const capacity = venue?.bookable === true ? venue.capacity : null;

    const confirmed = await this.dataSource.transaction(async (manager) => {
      await this.store.lockVenue(hold.businessId, manager);
      const row = await this.store.findForUpdate(hold.id, manager);
      if (row?.status !== 'held') return null;
      if (row.holdExpiresAt === null || row.holdExpiresAt.getTime() <= now.getTime()) {
        if (row.eventId !== null) await this.store.expireLapsedHolds(row.eventId, now, manager);
        return null;
      }
      if (capacity !== null) await this.assertRoom(row, capacity, now, manager);
      const patch = {
        status: 'accepted' as const,
        capacityBlocked: true,
        holdExpiresAt: null,
        decidedBy: null,
        decidedAt: now,
      };
      await this.store.update(row.id, patch, manager);
      await this.store.keepCells(row.id, manager);
      return Object.assign(row, patch);
    });
    if (confirmed === null) return null;

    await this.route(confirmed, facts, venue?.name, true);
    if (confirmed.conversationId !== null) {
      await this.threads.postSystemLine(
        confirmed.conversationId,
        'Booked instantly: these courts are confirmed for the slot, no answer is needed.',
      );
    }
    await this.bookingEvents.updated(confirmed, facts.organizerUserId);
    return confirmed;
  }

  /*
   * ------------------------------------------------------ units (TASK-241a/b)
   */

  /**
   * The units an acceptance must assign: the event's set-up names a type the
   * venue has units of, and how many it asks for. `null` — assign nothing, as
   * before units existed — when `venue_units` is off, the event has no set-up,
   * or the venue has no units of that type.
   */
  private async unitPlanFor(
    booking: VenueBookingRow,
    input: VenueBookingDecisionInput,
  ): Promise<{
    units: VenueUnitFacts[];
    count: number;
    rules: VenueLaneRules;
    typeId: string;
  } | null> {
    if (!(await this.flags.isOn('venue_units')) || booking.eventId === null) return null;
    const facts = await this.events.factsFor(booking.eventId);
    const typeId = facts?.venueSetupTypeId ?? null;
    if (typeId === null) return null;
    const units = (await this.units.unitsOf(booking.businessId, typeId)).filter(
      (unit) => unit.status === 'active',
    );
    if (units.length === 0) return null;
    // TASK-243a: a `places` type (a golf course) is accepted without holding a
    // course exclusively; tee-time places are TASK-243c's.
    const rules = await this.units.laneRules(booking.businessId, typeId);
    if (rules.bookingModel !== 'exclusive') return null;
    // TASK-243b: at least ⌈party ÷ people per unit⌉ units.
    const count =
      input.unitIds?.length ??
      venueUnitsNeeded({
        requested: facts?.unitsRequested ?? 1,
        partySize: booking.partySize,
        maxPerUnit: rules.maxPerUnit,
      });
    if (count > units.length) {
      throw new VenueBookingRejectedError(
        'unit_taken',
        `The event asks for ${count} and this venue has ${units.length}.`,
        { requested: count, units: units.length },
      );
    }
    return { units, count, rules, typeId };
  }

  /**
   * TASK-243c: the places an acceptance of a golf request takes — when tee
   * sheets are on for the course, the booking starts at one of its tee times and
   * the party fits one tee time. Otherwise null: the course accepted it by hand
   * (a start off the sheet, or a group bigger than a tee time — an outing,
   * TASK-243e) and nothing is counted.
   */
  private async teePlanFor(
    booking: VenueBookingRow,
  ): Promise<{ plan: VenueTeePlan; ask: VenueTeeAsk } | null> {
    if (this.tee === undefined || booking.eventId === null) return null;
    const facts = await this.events.factsFor(booking.eventId);
    const typeId = facts?.venueSetupTypeId ?? null;
    if (typeId === null) return null;
    const offer = await this.tee.offerFor(booking.businessId, typeId);
    if (offer === undefined) return null;
    const { sheet } = offer;
    if (booking.partySize > sheet.playersPerTeeTime) return null;
    const plan = await this.tee.planFor(booking.businessId, typeId, offer, booking.slotStart);
    if (plan === 'no_tee_time') return null;
    return {
      plan,
      ask: {
        places: Math.max(sheet.minPlayers, booking.partySize),
        exclusive: sheet.pairing === 'exclusive_only',
      },
    };
  }

  /**
   * The courts an acceptance may give this booking, each marked free or not for
   * its slot — the same predicate the acceptance applies (`freeVenueUnits` over
   * the live cell holds). `null` when units are not in play (flag off, no
   * set-up, no units of its type) or the booking cannot be accepted.
   */
  async unitChoices(
    businessId: string,
    bookingId: string,
    now: Date = new Date(),
  ): Promise<VenueUnitChoices | null> {
    const booking = await this.store.findById(bookingId);
    if (booking === null || booking.businessId !== businessId) {
      throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    }
    if (!canTransitionVenueBooking(booking.status, 'accepted') || booking.status === 'held') {
      return null;
    }
    const plan = await this.unitPlanFor(booking, {}).catch(() => null);
    if (plan === null) return null;
    const cellSlot = venueHoldSlot(
      { start: booking.slotStart, end: booking.slotEnd },
      plan.rules.turnaroundMinutes,
    );
    const holds = await this.store.cellHolds(businessId, cellSlot.start, cellSlot.end, now);
    const free = new Set(freeVenueUnits(plan.units, holds, cellSlot).map((unit) => unit.id));
    return {
      requested: plan.count,
      units: plan.units.map((unit) => ({
        id: unit.id,
        label: unit.label,
        free: free.has(unit.id),
      })),
    };
  }

  private async assignUnits(
    row: VenueBookingRow,
    plan: {
      readonly units: VenueUnitFacts[];
      readonly count: number;
      readonly rules: VenueLaneRules;
    },
    preferred: readonly string[] | undefined,
    now: Date,
    manager: EntityManager,
  ): Promise<{
    readonly chosenIds: string[];
    readonly holds: VenueCellHold[];
    readonly slot: { readonly start: Date; readonly end: Date };
  }> {
    // TASK-243b: the cells stay taken through the offer's turnaround.
    const slot = venueHoldSlot(
      { start: row.slotStart, end: row.slotEnd },
      plan.rules.turnaroundMinutes,
    );
    await this.store.deleteLapsedHolds(row.businessId, now, manager);
    const holds = await this.store.cellHolds(row.businessId, slot.start, slot.end, now, manager);
    const chosen = pickVenueUnits(plan.units, holds, slot, plan.count, preferred, {
      adjacency: plan.rules.adjacency,
    });
    if (chosen === null) {
      throw new VenueBookingRejectedError(
        'unit_taken',
        preferred === undefined || preferred.length === 0
          ? plan.rules.adjacency === 'required'
            ? `No ${plan.count} neighbouring units are free for this slot.`
            : `Fewer than ${plan.count} free for this slot.`
          : 'One of those is taken for this slot, or two of them overlap.',
        { requested: plan.count },
      );
    }
    try {
      await this.store.holdUnits(row, chosen, slot, null, manager);
    } catch (error) {
      if ((error as { code?: string }).code === EXCLUSION_VIOLATION) {
        throw new VenueBookingRejectedError('unit_taken', 'That was taken a moment ago.', {
          requested: plan.count,
        });
      }
      throw error;
    }
    return { chosenIds: chosen.map((unit) => unit.id), holds, slot };
  }

  /*
   * ------------------------------------------------------------------- reads
   */

  async list(
    filter: VenueBookingFilter,
    page: { limit: number; offset: number },
  ): Promise<{ items: BookingWithEvent[]; total: number }> {
    const result = await this.store.list(filter, page);
    return { items: await this.withEventTitles(result.items), total: result.total };
  }

  /**
   * TASK-241a (`RST-5`): the per-court calendar — the venue's layout and every
   * standing or accepted booking overlapping `[from, to)`, with its units.
   */
  async calendar(businessId: string, from: Date, to: Date): Promise<VenueCalendar> {
    const [layout, page] = await Promise.all([
      this.units.layout(businessId),
      this.store.list({ businessId, from, to }, { limit: CALENDAR_LIMIT, offset: 0 }),
    ]);
    const now = new Date();
    const rows = page.items.filter((row) => isActiveVenueBooking(venueBookingStatusAt(row, now)));
    const items = await this.withEventTitles(rows);
    // TASK-243p: each booking's copied price, by the one rule, where it has one.
    const prices = await this.prices?.copiesOf(items.map((item) => item.row.id));
    return {
      layout,
      entries: items.map((item) =>
        Object.assign(
          {
            bookingId: item.row.id,
            eventTitle: item.eventTitle,
            status: venueBookingStatusAt(item.row, now),
            slotStart: item.row.slotStart.toISOString(),
            slotEnd: item.row.slotEnd.toISOString(),
            partySize: item.row.partySize,
            unitIds: [...(item.unitIds ?? [])],
          },
          withPrice(prices?.get(item.row.id)?.quote),
        ),
      ),
    };
  }

  async forBusiness(businessId: string, bookingId: string): Promise<BookingWithEvent> {
    const booking = await this.store.findById(bookingId);
    // TASK-247b (q1412): this wire names an event; a tournament's booking has none.
    if (booking === null || booking.businessId !== businessId || booking.eventId === null) {
      throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    }
    return (await this.withEventTitles([booking]))[0] as BookingWithEvent;
  }

  /**
   * One booking, whichever venue it belongs to — §40's platform-wide console
   * (P55).
   *
   * {@link forBusiness} with the business check removed and nothing else
   * changed. Separate rather than an optional argument, because a method whose
   * ownership check is a parameter is a method somebody eventually calls
   * without it: the venue console has no way to reach this one.
   */
  async anyById(bookingId: string): Promise<BookingWithEvent> {
    const booking = await this.store.findById(bookingId);
    if (booking === null || booking.eventId === null) {
      throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    }
    return (await this.withEventTitles([booking]))[0] as BookingWithEvent;
  }

  /** The organizer's view: the newest booking for their event, or 404. */
  async forOrganizer(eventId: string, userId: string): Promise<BookingWithEvent> {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined || facts.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
    const booking = await this.store.latestForEvent(eventId);
    if (booking === null) {
      throw new VenueBookingRejectedError('not_found', 'This event has no venue booking.');
    }
    // The organizer's own event: the title is already theirs, and `factsFor`
    // has it — no second read.
    return { row: booking, eventTitle: facts.title };
  }

  /**
   * The rows with their events' titles, in one port call for the whole page.
   *
   * A title that cannot be resolved is `null` rather than a missing row: a
   * bookings calendar that dropped a booking because its event was erased would
   * hide something the venue has agreed to.
   */
  /**
   * One row's event title, for a decision's response.
   *
   * `decide` still answers the row — it is the write path and its tests are
   * about the row — so the controller pairs it with this rather than the read
   * path growing a shape the writer does not have.
   */
  async withTitle(row: VenueBookingRow): Promise<BookingWithEvent> {
    return (await this.withEventTitles([row]))[0] as BookingWithEvent;
  }

  private async withEventTitles(rows: readonly VenueBookingRow[]): Promise<BookingWithEvent[]> {
    if (rows.length === 0) return [];
    let titles: ReadonlyMap<string, string | null> = new Map();
    try {
      titles = await this.events.titlesFor(
        rows.flatMap((row) => (row.eventId === null ? [] : [row.eventId])),
      );
    } catch (error) {
      this.logger.warn(
        `could not resolve event titles for ${rows.length} bookings: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
    const units = await this.store.unitIdsFor(rows.map((row) => row.id));
    return rows.map((row) => ({
      row,
      eventTitle: row.eventId === null ? null : (titles.get(row.eventId) ?? null),
      unitIds: units.get(row.id) ?? [],
    }));
  }

  /**
   * TASK-288 (q1498 (9)): the venue's bookings a reference names
   * (`venueBookingReference`), or none when it is not one.
   */
  async lookupByReference(businessId: string, reference: string): Promise<string[]> {
    const prefix = venueBookingReferencePrefix(reference);
    return prefix === null ? [] : this.store.idsByPrefix(businessId, prefix);
  }

  /**
   * How requests reach this business's inbox (P54, feature map §24).
   *
   * Read-only, and every figure is resolved rather than restated: the trigger
   * comes from `venue.request_on_send` through the config ladder, and the two
   * holder counts are `RbacService` answering the same question the guards ask,
   * so the panel cannot drift from what actually happens. Feature map §24 puts
   * the *rules* in the Super Admin column and no document gives a business
   * editable ones — PRD §12 q317.
   */
  async routingFor(businessId: string, context: ConfigContext = {}): Promise<VenueRouting> {
    const [requestOnSend, venue, threadHolders, decisionHolders] = await Promise.all([
      this.config.get('venue.request_on_send', context),
      this.venues.bookingProfile(businessId),
      this.holdersOf(businessId, THREAD_PERMISSION),
      this.holdersOf(businessId, DECISION_PERMISSION),
    ]);

    return {
      requestTrigger: requestOnSend ? 'sent' : 'confirmed',
      subjects: [
        { subjectType: BUSINESS_THREAD_SUBJECT_TYPES.venueBooking, decidable: true },
        // Nothing to answer on a notice — PRD §12 q230.
        { subjectType: BUSINESS_THREAD_SUBJECT_TYPES.themeNotice, decidable: false },
      ],
      threadPermission: THREAD_PERMISSION,
      decisionPermission: DECISION_PERMISSION,
      threadHolders,
      decisionHolders,
      venueCapable: venue?.bookable ?? false,
      capacity: venue?.capacity ?? null,
    };
  }

  /**
   * How many accounts hold one permission at this business.
   *
   * The same two steps `BusinessInboxService.teamOf` takes — every assignment at
   * the scope, then `can()` on each — rather than counting role rows, because a
   * role's grant is the catalogue's and a count of rows would be a count of a
   * different thing the day the matrix changes.
   */
  private async holdersOf(businessId: string, permission: PermissionKey): Promise<number> {
    const assignments = await this.rbac.assignmentsAt(businessId);
    const candidates = [...new Set(assignments.map((assignment) => assignment.userId))];
    const allowed = await Promise.all(
      candidates.map(async (userId) => this.rbac.can(userId, permission, businessId)),
    );
    return allowed.filter(Boolean).length;
  }
}

/*
 * ---------------------------------------------------------------------------
 * Helpers
 * ---------------------------------------------------------------------------
 */

const DECISION_PHRASE: Readonly<Record<VenueBookingDecision, string>> = {
  accept: 'accepted your venue request',
  decline: 'declined your venue request',
  propose_time: 'proposed another time',
};

function assertTransition(from: VenueBookingStatus, to: VenueBookingStatus): void {
  if (!canTransitionVenueBooking(from, to)) {
    throw new VenueBookingRejectedError(
      'illegal_transition',
      `A ${from} venue booking cannot become ${to}.`,
      { from, to },
    );
  }
}

/** A proposed slot: well-formed, running forwards, and in the future. */
function parseProposal(input: VenueBookingDecisionInput, now: Date): { start: Date; end: Date } {
  const parsed = VenueBookingProposeTimeSchema.safeParse({
    slot: input.slot,
    ...(input.notes === undefined ? {} : { notes: input.notes }),
  });
  if (!parsed.success) {
    throw new VenueBookingRejectedError(
      'invalid',
      'A proposed time needs a start and a later end.',
      {
        field: 'slot',
      },
    );
  }
  const start = new Date(parsed.data.slot.start);
  const end = new Date(parsed.data.slot.end);
  if (start.getTime() <= now.getTime()) {
    throw new VenueBookingRejectedError('invalid', 'A proposed time must be in the future.', {
      field: 'slot',
    });
  }
  return { start, end };
}

/**
 * Does the standing booking still describe this event's venue and slot? The
 * same venue and start, and an end the booking reaches: exactly the event's,
 * or — TASK-243o — up to `extendedMin` minutes later, the session having been
 * extended past the event's own end.
 */
export function matches(
  booking: VenueBookingRow,
  facts: EventBookingFacts,
  extendedMin = 0,
): boolean {
  if (facts.venueBusinessId !== booking.businessId) return false;
  if (facts.startsAt === null || facts.durationMin === null) return false;
  if (facts.startsAt.getTime() !== booking.slotStart.getTime()) return false;
  const eventEnd = facts.startsAt.getTime() + facts.durationMin * MS_PER_MINUTE;
  const bookingEnd = booking.slotEnd.getTime();
  return eventEnd <= bookingEnd && eventEnd >= bookingEnd - extendedMin * MS_PER_MINUTE;
}

/** Only a booking that runs past its event's end can have been extended. */
function runsPastEvent(booking: VenueBookingRow, facts: EventBookingFacts): boolean {
  if (facts.startsAt === null || facts.durationMin === null) return false;
  return (
    facts.venueBusinessId === booking.businessId &&
    facts.startsAt.getTime() === booking.slotStart.getTime() &&
    facts.startsAt.getTime() + facts.durationMin * MS_PER_MINUTE < booking.slotEnd.getTime()
  );
}

function requestLine(
  booking: VenueBookingRow,
  title: string,
  venueSetup: string | null,
  timezone: string | null,
  instant: boolean,
): string {
  const head = instant ? 'Instant booking' : 'Venue request';
  const lines = [
    `${head} for “${title}”: ${slotText(booking.slotStart, booking.slotEnd, timezone)}, party of ${booking.partySize}.`,
  ];
  // TASK-240 (`EVT-21`): what the organizer needs of the venue, in their words.
  if (venueSetup !== null) lines.push(`Set-up: ${venueSetup}.`);
  if (booking.preorder.length > 0) {
    lines.push(
      `Pre-order: ${booking.preorder.map((item) => `${item.quantity} × ${item.name}`).join(', ')}.`,
    );
  }
  lines.push(
    instant
      ? 'Confirmed as booked: there is nothing to answer.'
      : 'Accept, decline or propose another time.',
  );
  return lines.join('\n');
}

/**
 * "Sat, Nov 28, 2026, 10:00 AM – 12:00 PM (America/Chicago)": the slot in the
 * event's own zone, named, rather than two UTC instants (prod walk,
 * 2026-11-23). No zone, or one Intl does not know, reads in UTC and says so.
 */
function slotText(start: Date, end: Date, timezone: string | null): string {
  const zone = timezone ?? 'UTC';
  try {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    return `${format.formatRange(start, end)} (${zone})`;
  } catch {
    return `${start.toISOString()} to ${end.toISOString()} (UTC)`;
  }
}

function decisionLine(
  decision: VenueBookingDecision,
  proposal: string | null,
  notes: string | null,
): string {
  const head =
    decision === 'accept'
      ? 'The venue accepted this request.'
      : decision === 'decline'
        ? 'The venue declined this request.'
        : `The venue proposed ${proposal ?? 'another time'} instead.`;
  return notes === null ? head : `${head}\n${notes}`;
}

/** TASK-243p: a calendar entry's copied price, present only when there is one. */
function withPrice(price: VenueSlotQuote | undefined): { price?: VenueSlotQuote } {
  return price === undefined ? {} : { price };
}
