/**
 * Outings and parties: quotes on a booking request — TASK-243e (`RST-4`,
 * `RST-6`, `RST-7`; PRD §12 q1350, ADR-181 §4).
 *
 * - **The venue quotes** a request it has not answered (`requested`): lines,
 *   an expiry, a deposit, the balance and final-headcount dates, a cancellation
 *   schedule, in its pricing currency. A new quote withdraws the one before.
 *   The routes carry `permission.reservation.manage` and `@Requires('venue.book')`
 *   — quoting is taking a booking, as accepting is.
 * - **The organizer answers.** Accepting a quote still standing (sent, not
 *   expired, the booking still `requested`) accepts the booking through the
 *   venue's own `decide`, so capacity, courts and lanes are checked exactly as
 *   an acceptance checks them; the facility payment then asks for the deposit
 *   (`VenueBookingPaymentService.openFor`). Declining leaves the request open
 *   for another quote or the venue's answer.
 *
 * Behind `venue_quotes`, asked here (no plan sells it separately).
 *
 * TASK-243l: a **shotgun** quote names the round and the groups per starting
 * hole. It is refused unless the course's sheet states its turn (the round's
 * length), and accepting it closes the sheet for that length (`blockShotgun`)
 * before the booking is accepted — a refused acceptance reopens it.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  venueQuoteTotal,
  venueShotgunGroups,
  type VenueQuote,
  type VenueQuoteShotgun,
  type VenueQuoteWrite,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { InjectDataSource } from '@nestjs/typeorm';

import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import {
  EVENT_BOOKINGS,
  type EventBookingFacts,
  type EventBookingsPort,
} from '../event/bookings/event-bookings.port.js';
import { FlagsService } from '../flags/flags.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import type { VenueBookingRow } from './entities/venue-booking.entity.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingService } from './venue-booking.service.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { VenueQuoteStore, type VenueQuoteRow } from './venue-quote.store.js';
import { VenueTeeService } from './venue-tee.service.js';

/** TASK-243l: the tee sheet a shotgun outing closes. */
interface ShotgunWindow {
  readonly venueTypeId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
}

@Injectable()
export class VenueQuoteService {
  private readonly logger = new Logger(VenueQuoteService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueQuoteStore,
    private readonly bookingsStore: VenueBookingStore,
    private readonly bookings: VenueBookingService,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly offers: VenueOffersService,
    private readonly flags: FlagsService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly tee?: VenueTeeService,
  ) {}

  /*
   * ------------------------------------------------------------ the venue
   */

  /** Quote a request this venue has not answered; replaces a quote already sent. */
  async send(
    businessId: string,
    bookingId: string,
    write: VenueQuoteWrite,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueQuote> {
    await this.assertOpen();
    if (Date.parse(write.expiresAt) <= now.getTime()) {
      throw new VenueBookingRejectedError('invalid', 'A quote must stay open past now.');
    }
    const currency = await this.offers.pricingCurrency(businessId);
    if (currency === null) {
      throw new VenueBookingRejectedError(
        'invalid',
        'Set the venue’s pricing currency before sending a quote.',
      );
    }
    if (write.shotgun != null) {
      const asked = await this.bookingsStore.findById(bookingId);
      if (asked === null || asked.businessId !== businessId) {
        throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
      }
      await this.shotgunWindow(asked, write.shotgun);
    }
    await this.dataSource.transaction(async (manager) => {
      const booking = await this.bookingsStore.findForUpdate(bookingId, manager);
      if (booking === null || booking.businessId !== businessId) {
        throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
      }
      if (booking.status !== 'requested') {
        throw new VenueBookingRejectedError(
          'illegal_transition',
          'Only a request still waiting for an answer can be quoted.',
        );
      }
      await this.store.replace(
        {
          bookingId,
          businessId,
          currency,
          write,
          totalMinor: venueQuoteTotal(write.lines),
          sentBy: actorId,
          now,
        },
        manager,
      );
    });
    const quote = await this.store.latestFor(bookingId);
    /* c8 ignore next 3 -- written in the transaction above. */
    if (quote === null) throw new VenueBookingRejectedError('not_found', 'No such quote.');
    const booking = await this.bookingsStore.findById(bookingId);
    if (booking !== null) await this.tellOrganizer(booking, quote);
    return viewOf(quote, now);
  }

  /** The booking's latest quote, as the venue reads it; `null` before one is sent. */
  async forBusiness(
    businessId: string,
    bookingId: string,
    now: Date = new Date(),
  ): Promise<VenueQuote | null> {
    const booking = await this.bookingsStore.findById(bookingId);
    if (booking === null || booking.businessId !== businessId) {
      throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    }
    const quote = await this.store.latestFor(bookingId);
    return quote === null ? null : viewOf(quote, now);
  }

  /*
   * -------------------------------------------------------- the organizer
   */

  /** The quote on the event's standing request, or `null`. */
  async forOrganizer(
    userId: string,
    eventId: string,
    now: Date = new Date(),
  ): Promise<VenueQuote | null> {
    await this.organizerFacts(userId, eventId);
    const booking = await this.bookingsStore.findActiveForEvent(eventId);
    if (booking === null) return null;
    const quote = await this.store.latestFor(booking.id);
    return quote === null ? null : viewOf(quote, now);
  }

  /** Accept the standing quote: the booking is accepted and the deposit falls due. */
  async accept(userId: string, eventId: string, now: Date = new Date()): Promise<VenueQuote> {
    await this.assertOpen();
    await this.organizerFacts(userId, eventId);
    const { booking, quote } = await this.standing(eventId, now);
    const shotgun =
      quote.shotgun === null ? null : await this.shotgunWindow(booking, quote.shotgun);
    /*
     * The quote is marked first: the acceptance announces the booking, and the
     * payment that answers it must find the quote accepted. Refused, it goes
     * back to `sent`.
     */
    if (!(await this.store.decide(quote.id, 'accepted', userId, now))) {
      throw new VenueBookingRejectedError('illegal_transition', 'This quote was already answered.');
    }
    try {
      if (shotgun !== null && quote.shotgun !== null && this.tee !== undefined) {
        await this.tee.blockShotgun({
          businessId: booking.businessId,
          venueTypeId: shotgun.venueTypeId,
          bookingId: booking.id,
          startsAt: shotgun.startsAt,
          endsAt: shotgun.endsAt,
          note: `Shotgun outing: ${String(venueShotgunGroups(quote.shotgun))} groups, ${String(quote.shotgun.holes)} holes.`,
          actorId: userId,
        });
      }
      // The venue's own acceptance, so capacity, courts and lanes are checked as ever.
      await this.bookings.decide(
        booking.businessId,
        booking.id,
        'accept',
        { notes: 'The organizer accepted the venue’s quote.' },
        userId,
        now,
      );
    } catch (error) {
      if (shotgun !== null) await this.tee?.releaseShotgun(booking.id);
      await this.store.reopen(quote.id);
      throw error;
    }
    return viewOf({ ...quote, status: 'accepted', decidedAt: now }, now);
  }

  /** Decline the standing quote; the request stays open for another. */
  async decline(userId: string, eventId: string, now: Date = new Date()): Promise<VenueQuote> {
    await this.assertOpen();
    await this.organizerFacts(userId, eventId);
    const { quote } = await this.standing(eventId, now);
    if (!(await this.store.decide(quote.id, 'declined', userId, now))) {
      throw new VenueBookingRejectedError('illegal_transition', 'This quote was already answered.');
    }
    return viewOf({ ...quote, status: 'declined', decidedAt: now }, now);
  }

  /** TASK-243e: the accepted quote a booking stands on, for the payment. */
  async acceptedFor(bookingId: string): Promise<VenueQuoteRow | null> {
    return this.store.acceptedFor(bookingId);
  }

  /*
   * ---------------------------------------------------------------- private
   */

  private async standing(
    eventId: string,
    now: Date,
  ): Promise<{ booking: VenueBookingRow; quote: VenueQuoteRow }> {
    const booking = await this.bookingsStore.findActiveForEvent(eventId);
    const quote = booking === null ? null : await this.store.latestFor(booking.id);
    if (booking === null || quote === null || quote.status !== 'sent') {
      throw new VenueBookingRejectedError('not_found', 'There is no quote waiting for an answer.');
    }
    if (booking.status !== 'requested') {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        'The venue has already answered this request.',
      );
    }
    if (quote.expiresAt.getTime() <= now.getTime()) {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        'This quote has expired; ask the venue for a new one.',
      );
    }
    return { booking, quote };
  }

  /**
   * TASK-243l: the window a shotgun quote closes on the booking's golf offer —
   * refused when the event names no offer or its sheet states no turn.
   */
  private async shotgunWindow(
    booking: VenueBookingRow,
    shotgun: VenueQuoteShotgun,
  ): Promise<ShotgunWindow> {
    const facts =
      booking.eventId === null ? undefined : await this.events.factsFor(booking.eventId);
    const venueTypeId = facts?.venueSetupTypeId ?? null;
    const window =
      venueTypeId === null || this.tee === undefined
        ? null
        : await this.tee.shotgunWindow(
            booking.businessId,
            venueTypeId,
            booking.slotStart,
            shotgun.holes,
          );
    if (venueTypeId === null || window === null) {
      throw new VenueBookingRejectedError(
        'invalid',
        'A shotgun start needs the course’s tee sheet with its turn (the minutes to the 10th tee).',
      );
    }
    return { venueTypeId, ...window };
  }

  private async assertOpen(): Promise<void> {
    if (!(await this.flags.isOn('venue_quotes'))) {
      throw new VenueBookingRejectedError('invalid', 'Quotes are not open yet.');
    }
  }

  private async organizerFacts(userId: string, eventId: string): Promise<EventBookingFacts> {
    const facts = await this.events.factsFor(eventId);
    if (facts?.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
    return facts;
  }

  /** The organizer hears a quote arrived; a failure to tell is logged, never the quote's. */
  private async tellOrganizer(booking: VenueBookingRow, quote: VenueQuoteRow): Promise<void> {
    try {
      if (booking.eventId === null) return;
      const facts = await this.events.factsFor(booking.eventId);
      if (facts?.organizerUserId == null) return;
      await this.notifications.trigger({
        templateKey: 'events.venue_booking_decision',
        recipients: [{ userId: facts.organizerUserId }],
        variables: {
          venueName: 'The venue',
          eventTitle: facts.title ?? 'your event',
          decision: 'sent you a quote',
          detail: `Open the event to read it and accept or decline before ${quote.expiresAt.toISOString()}.`,
          eventUrl: `/events/${booking.eventId}`,
        },
        idempotencyKey: `venue-quote:${quote.id}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not tell the organizer about quote ${quote.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function viewOf(quote: VenueQuoteRow, now: Date): VenueQuote {
  return {
    id: quote.id,
    bookingId: quote.bookingId,
    status: quote.status,
    expired: quote.status === 'sent' && quote.expiresAt.getTime() <= now.getTime(),
    currency: quote.currency,
    totalMinor: quote.totalMinor,
    lines: quote.lines,
    depositMinor: quote.depositMinor,
    depositDueAt: iso(quote.depositDueAt),
    balanceDueAt: iso(quote.balanceDueAt),
    finalHeadcountAt: iso(quote.finalHeadcountAt),
    cancellation: quote.cancellation,
    expiresAt: quote.expiresAt.toISOString(),
    note: quote.note,
    shotgun: quote.shotgun,
    sentAt: quote.sentAt.toISOString(),
    decidedAt: iso(quote.decidedAt),
  };
}
