/**
 * Rain checks and lost-time credits — TASK-243f (`RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * - **Issued by the venue's staff** (`permission.reservation.manage`): one by
 *   hand for a booking (an interrupted round, lane time lost to a fault), or
 *   one for every booking a closure reaches — worth what the booking paid the
 *   venue, otherwise its places (tee places, else its party). One per booking
 *   and kind, so a closure run twice issues nothing twice. The organizer of the
 *   booking holds it.
 * - **Redeemed by the venue's staff** against a later booking of the same
 *   organizer at the same venue, still standing, for no more than is left —
 *   decided under the check's row lock, so two redemptions cannot both spend
 *   the last of it (`venueRainCheckRefusal`).
 * - **Never cash.** Nothing pays a check out; a value check cannot be issued
 *   for a refunded booking, and a check whose booking is refunded later is
 *   void. Redeeming one records the credit; the later booking's payment is the
 *   venue's to settle with it, as at the counter.
 *
 * Behind `venue_rain_checks`, asked here (no plan sells it separately).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  VENUE_RAIN_CHECK_REFUSAL_TEXT,
  venueRainCheckRefusal,
  venueRainCheckRemaining,
  venueRainCheckStatus,
  type VenueRainCheck,
  type VenueRainCheckClosure,
  type VenueRainCheckClosureResult,
  type VenueRainCheckIssue,
  type VenueRainCheckRedeem,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import { EVENT_BOOKINGS, type EventBookingsPort } from '../event/bookings/event-bookings.port.js';
import { FlagsService } from '../flags/flags.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import {
  VenueRainCheckStore,
  type NewVenueRainCheck,
  type VenueRainCheckBookingFacts,
  type VenueRainCheckRedemptionRow,
  type VenueRainCheckRow,
} from './venue-rain-check.store.js';

@Injectable()
export class VenueRainCheckService {
  private readonly logger = new Logger(VenueRainCheckService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueRainCheckStore,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly offers: VenueOffersService,
    private readonly flags: FlagsService,
    private readonly notifications: NotificationsService,
  ) {}

  /*
   * ------------------------------------------------------------- issuing
   */

  /** One check, by hand, for one booking of this venue. */
  async issue(
    businessId: string,
    bookingId: string,
    issue: VenueRainCheckIssue,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueRainCheck> {
    await this.assertOpen();
    this.assertFuture(issue.expiresAt, now);
    const booking = await this.store.bookingFacts(bookingId, now);
    if (booking === null || booking.businessId !== businessId) {
      throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    }
    if (booking.payment?.status === 'refunded') {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        'This booking was refunded; a rain check would pay it twice.',
      );
    }
    const holder = await this.holderOf(booking);
    let currency: string | null = null;
    if (issue.unit === 'value') {
      currency = booking.payment?.currency ?? (await this.offers.pricingCurrency(businessId));
      if (currency === null) {
        throw new VenueBookingRejectedError(
          'invalid',
          'Set the venue’s pricing currency before issuing a rain check worth money.',
        );
      }
    }
    const id = await this.store.insert({
      businessId,
      bookingId,
      holderUserId: holder,
      kind: issue.kind,
      reason: issue.reason,
      unit: issue.unit,
      amount: issue.amount,
      currency,
      restrictions: issue.restrictions,
      expiresAt: new Date(issue.expiresAt),
      issuedBy: actorId,
      issuedAt: now,
    });
    if (id === null) {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        issue.kind === 'lost_time'
          ? 'This booking already has a lost-time credit.'
          : 'This booking already has a rain check.',
      );
    }
    const check = await this.viewById(id, now);
    await this.tellHolder(booking, check);
    return check;
  }

  /**
   * A closure: a rain check for every booking standing in the window — what it
   * paid the venue, otherwise its places. A booking that already has one is
   * counted, not issued again.
   */
  async closure(
    businessId: string,
    closure: VenueRainCheckClosure,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueRainCheckClosureResult> {
    await this.assertOpen();
    this.assertFuture(closure.expiresAt, now);
    const reached = await this.store.standingBetween(
      businessId,
      new Date(closure.from),
      new Date(closure.to),
      now,
    );
    /*
     * Each booking on its own: one check per (booking, kind) is the unique key,
     * so the inserts do not depend on one another, and a re-run counts them.
     */
    const outcomes = await Promise.all(
      reached.map(async (booking): Promise<VenueRainCheck | 'already' | null> => {
        if (booking.payment?.status === 'refunded') return null;
        const holder = await this.holderOf(booking).catch(() => null);
        if (holder === null) return null;
        const id = await this.store.insert(
          closureCheck(booking, businessId, holder, closure, actorId, now),
        );
        if (id === null) return 'already';
        const check = await this.viewById(id, now);
        await this.tellHolder(booking, check);
        return check;
      }),
    );
    const issued = outcomes.filter(
      (outcome): outcome is VenueRainCheck => outcome !== null && outcome !== 'already',
    );
    return { issued, alreadyIssued: outcomes.filter((outcome) => outcome === 'already').length };
  }

  /*
   * ----------------------------------------------------------- redeeming
   */

  /** Spend some of a check on a later booking of the same organizer here. */
  async redeem(
    businessId: string,
    rainCheckId: string,
    redeem: VenueRainCheckRedeem,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueRainCheck> {
    await this.assertOpen();
    await this.dataSource.transaction(async (manager) => {
      const check = await this.store.findForUpdate(rainCheckId, manager);
      if (check === null || check.businessId !== businessId) {
        throw new VenueBookingRejectedError('not_found', 'No such rain check.');
      }
      const target = await this.store.bookingFacts(redeem.bookingId, now, manager);
      if (target === null) {
        throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
      }
      const facts = await this.events.factsFor(target.eventId);
      const used = await this.store.redemptionsOf([check.id], manager);
      const refusal = venueRainCheckRefusal({
        check: {
          businessId: check.businessId,
          bookingId: check.bookingId,
          holderUserId: check.holderUserId,
          remaining: venueRainCheckRemaining(check.amount, used),
          expiresAt: check.expiresAt,
          void: check.refunded,
        },
        target: {
          id: target.id,
          businessId: target.businessId,
          organizerUserId: facts?.organizerUserId ?? null,
          standing: target.standing,
        },
        amount: redeem.amount,
        now,
      });
      if (refusal !== null) {
        throw new VenueBookingRejectedError(
          refusal === 'other_venue' ? 'not_found' : 'illegal_transition',
          VENUE_RAIN_CHECK_REFUSAL_TEXT[refusal],
          { refusal },
        );
      }
      await this.store.addRedemption(
        {
          rainCheckId: check.id,
          bookingId: target.id,
          amount: redeem.amount,
          redeemedBy: actorId,
          redeemedAt: now,
        },
        manager,
      );
    });
    return this.viewById(rainCheckId, now);
  }

  /*
   * --------------------------------------------------------------- reads
   */

  /**
   * The venue's checks. For one booking: those issued for it or spent on it,
   * and every check its organizer holds here — what the staff may redeem on it.
   * Without one: the latest hundred.
   */
  async forBusiness(
    businessId: string,
    bookingId: string | undefined,
    now: Date = new Date(),
  ): Promise<VenueRainCheck[]> {
    const rows = await this.store.forBusiness(businessId, bookingId);
    if (bookingId === undefined) return this.views(rows, now);
    const booking = await this.store.bookingFacts(bookingId, now);
    if (booking === null || booking.businessId !== businessId) {
      throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    }
    const organizer = (await this.events.factsFor(booking.eventId))?.organizerUserId ?? null;
    const held = organizer === null ? [] : await this.store.forHolder(organizer, businessId);
    const seen = new Set(rows.map((row) => row.id));
    return this.views([...rows, ...held.filter((row) => !seen.has(row.id))], now);
  }

  /** The checks this event's organizer holds at the event's venue. */
  async forOrganizer(
    userId: string,
    eventId: string,
    now: Date = new Date(),
  ): Promise<VenueRainCheck[]> {
    const facts = await this.events.factsFor(eventId);
    if (facts?.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
    if (facts.venueBusinessId === null || !(await this.flags.isOn('venue_rain_checks'))) return [];
    return this.views(await this.store.forHolder(userId, facts.venueBusinessId), now);
  }

  /*
   * ------------------------------------------------------------- private
   */

  private async views(rows: readonly VenueRainCheckRow[], now: Date): Promise<VenueRainCheck[]> {
    const used = await this.store.redemptionsOf(rows.map((row) => row.id));
    return rows.map((row) =>
      viewOf(
        row,
        used.filter((redemption) => redemption.rainCheckId === row.id),
        now,
      ),
    );
  }

  private async viewById(id: string, now: Date): Promise<VenueRainCheck> {
    const row = await this.store.findById(id);
    /* c8 ignore next -- written just before. */
    if (row === null) throw new VenueBookingRejectedError('not_found', 'No such rain check.');
    return viewOf(row, await this.store.redemptionsOf([id]), now);
  }

  /** The organizer of the booking's event holds the check. */
  private async holderOf(booking: VenueRainCheckBookingFacts): Promise<string> {
    const facts = await this.events.factsFor(booking.eventId);
    if (facts?.organizerUserId == null) {
      throw new VenueBookingRejectedError(
        'illegal_transition',
        'This booking has no organizer to hold a rain check.',
      );
    }
    return facts.organizerUserId;
  }

  private assertFuture(expiresAt: string, now: Date): void {
    if (Date.parse(expiresAt) <= now.getTime()) {
      throw new VenueBookingRejectedError('invalid', 'A rain check must expire after now.');
    }
  }

  private async assertOpen(): Promise<void> {
    if (!(await this.flags.isOn('venue_rain_checks'))) {
      throw new VenueBookingRejectedError('invalid', 'Rain checks are not open yet.');
    }
  }

  /** The organizer hears of the credit; a failure to tell is logged, never the check's. */
  private async tellHolder(
    booking: VenueRainCheckBookingFacts,
    check: VenueRainCheck,
  ): Promise<void> {
    try {
      const facts = await this.events.factsFor(booking.eventId);
      if (facts?.organizerUserId == null) return;
      await this.notifications.trigger({
        templateKey: 'events.venue_booking_decision',
        recipients: [{ userId: facts.organizerUserId }],
        variables: {
          venueName: 'The venue',
          eventTitle: facts.title ?? 'your event',
          decision:
            check.kind === 'lost_time' ? 'gave you a lost-time credit' : 'gave you a rain check',
          detail: `Use it on a later booking there before ${check.expiresAt}. It is not a refund.`,
          eventUrl: `/events/${booking.eventId}`,
        },
        idempotencyKey: `venue-rain-check:${check.id}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not tell the organizer about rain check ${check.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

/** A closure's check for one booking: what it paid the venue, else its places. */
export function closureCheck(
  booking: VenueRainCheckBookingFacts,
  businessId: string,
  holderUserId: string,
  closure: VenueRainCheckClosure,
  actorId: string,
  now: Date,
): NewVenueRainCheck {
  const paid = booking.payment?.status === 'paid' ? booking.payment : null;
  return {
    businessId,
    bookingId: booking.id,
    holderUserId,
    kind: 'rain_check',
    reason: closure.reason,
    unit: paid === null ? 'places' : 'value',
    amount: paid === null ? Math.max(1, booking.places ?? booking.partySize) : paid.amountMinor,
    currency: paid?.currency ?? null,
    restrictions: closure.restrictions,
    expiresAt: new Date(closure.expiresAt),
    issuedBy: actorId,
    issuedAt: now,
  };
}

function viewOf(
  row: VenueRainCheckRow,
  used: readonly VenueRainCheckRedemptionRow[],
  now: Date,
): VenueRainCheck {
  const remaining = venueRainCheckRemaining(row.amount, used);
  return {
    id: row.id,
    businessId: row.businessId,
    bookingId: row.bookingId,
    kind: row.kind,
    reason: row.reason,
    unit: row.unit,
    amount: row.amount,
    currency: row.currency,
    remaining,
    restrictions: row.restrictions,
    expiresAt: row.expiresAt.toISOString(),
    issuedAt: row.issuedAt.toISOString(),
    status: venueRainCheckStatus({
      remaining,
      expiresAt: row.expiresAt,
      void: row.refunded,
      now,
    }),
    redemptions: used.map((redemption) => ({
      bookingId: redemption.bookingId,
      amount: redemption.amount,
      redeemedAt: redemption.redeemedAt.toISOString(),
    })),
  };
}
