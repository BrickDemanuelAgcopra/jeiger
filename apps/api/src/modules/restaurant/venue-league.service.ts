/**
 * League billing — TASK-243m (`RST-6`, `RST-7`; PRD §12 q1351, ADR-181 §5).
 *
 * A league is a weekly, counted event series (`EVT-8`) at an instant-booking
 * venue that the organizer turned into a league with a saved card. Every week
 * is an occurrence, so every week is an event with its own booking and its own
 * facility payment (TASK-241d); this service only books the weeks and charges
 * their payments on schedule.
 *
 * - **Starting** checks the series is weekly and counted, the offer instant and
 *   priced, and the organizer has a saved card; it writes the league with its
 *   terms fixed (weeks, lead, retries) and one row per week whose date exists,
 *   then books each week through the instant hold and confirms it at once — the
 *   venue agreed in advance by offering instant booking. A week that cannot be
 *   booked (its lanes are taken) keeps the hold's refusal and is never charged.
 * - **The sweep** (the restaurant sweep's run) writes the weeks the series has
 *   materialised since, books them, charges every week whose attempt is due —
 *   off-session on the saved card (`VenueBookingPaymentService.chargeSaved`),
 *   first at `chargeAt`, then at each retry offset from it — and ends a league
 *   whose weeks have all started with nothing left to try. A failed charge
 *   schedules the next attempt or, the schedule spent, leaves the week unpaid:
 *   the week's booking stands (the payment sweep never withdraws a league
 *   week), and the league goes on.
 * - **Cancelling** stops every later attempt and withdraws the bookings of the
 *   weeks not yet started; the payment listener then voids what was owed and
 *   refunds what was paid only before the offer's cut-off — the owner's ruling
 *   (2026-11-25), the rule every booking already follows. A week nobody turns up
 *   for is still charged: nothing here looks at attendance.
 *
 * Every claim on a week is one conditional `UPDATE` (a lease in
 * `next_attempt_at`), so the start in `api-core` and the sweep in `api-worker`
 * never book or charge one week twice; an attempt's idempotency key is the week
 * and the number of attempts made, so a run that dies mid-attempt repeats the
 * same Stripe request rather than making a second one.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  venueLeagueChargeAt,
  venueLeagueNextAttemptAt,
  venueLeagueWeeksOf,
  venueLeagueWeekState,
  type VenueLeague,
  type VenueLeagueOffer,
  type VenueLeagueRefusal,
  type VenueLeagueView,
} from '@jeiger/contracts';

import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import { VenueUnitsService } from '../business/venue/venue-units.service.js';
import { LEDGER, type LedgerPort } from '../commerce/ledger/ledger.port.js';
import {
  VENUE_BOOKING_BILLING,
  type VenueBookingBillingPort,
} from '../commerce/venue-billing/venue-booking-billing.port.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  EVENT_BOOKINGS,
  type EventBookingFacts,
  type EventBookingsPort,
  type EventSeriesFacts,
} from '../event/bookings/event-bookings.port.js';
import { FlagsService } from '../flags/flags.service.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueBookingService } from './venue-booking.service.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { VenueHoldRefusedError, VenueHoldService } from './venue-hold.service.js';
import {
  VenueLeagueStore,
  type NewVenueLeagueWeek,
  type VenueLeagueRow,
  type VenueLeagueWeekRow,
} from './venue-league.store.js';

const MS_PER_MINUTE = 60_000;
/** How long a claim on a week holds before another run may take it. */
const LEASE_MINUTES = 15;
const UNIQUE_VIOLATION = '23505';

/** A start or a cancel refused for a reason the card words. */
export class VenueLeagueRejectedError extends Error {
  constructor(
    readonly reason: VenueLeagueRefusal | 'off' | 'not_found',
    message: string,
  ) {
    super(message);
    this.name = 'VenueLeagueRejectedError';
  }
}

const REFUSAL_MESSAGES: Readonly<Record<VenueLeagueRefusal, string>> = {
  not_weekly: 'A league is an event that repeats every week a set number of times.',
  not_published: 'Publish the repeating event before starting a league.',
  no_venue: 'Choose the venue and what you are booking there first.',
  not_instant: 'This venue does not offer instant booking for it, so it cannot run a league here.',
  not_priced: 'This venue has no price for it, so there is nothing to charge each week.',
  no_saved_card: 'Save a card first: each week is charged to it before the week starts.',
  already_league: 'This series is already a league.',
};

@Injectable()
export class VenueLeagueService {
  private readonly logger = new Logger(VenueLeagueService.name);

  constructor(
    private readonly store: VenueLeagueStore,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly holds: VenueHoldService,
    private readonly bookings: VenueBookingService,
    private readonly bookingStore: VenueBookingStore,
    private readonly payments: VenueBookingPaymentService,
    private readonly offers: VenueOffersService,
    private readonly units: VenueUnitsService,
    @Inject(VENUE_BOOKING_BILLING) private readonly billing: VenueBookingBillingPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
  ) {}

  /*
   * ------------------------------------------------------------- the organizer
   */

  /** The series' league, or whether one may be started and why not. */
  async view(userId: string, eventId: string, now: Date = new Date()): Promise<VenueLeagueView> {
    const facts = await this.organizerFacts(userId, eventId);
    const seriesId = facts.seriesId ?? null;
    const league = seriesId === null ? null : await this.store.forSeries(seriesId);
    if (league !== null && league.status !== 'cancelled') {
      return { league: await this.toView(league, now), offer: null };
    }
    if (!(await this.flags.isOn('venue_leagues'))) {
      return { league: league === null ? null : await this.toView(league, now), offer: null };
    }
    const offer = await this.offerFor(userId, facts);
    return { league: league === null ? null : await this.toView(league, now), offer };
  }

  /** Turn the event's series into a league, and book the weeks that exist. */
  async start(userId: string, eventId: string, now: Date = new Date()): Promise<VenueLeagueView> {
    if (!(await this.flags.isOn('venue_leagues'))) {
      throw new VenueLeagueRejectedError('off', 'Leagues are not available yet.');
    }
    const facts = await this.organizerFacts(userId, eventId);
    const offer = await this.offerFor(userId, facts);
    if (offer.refusal !== null || offer.weeks === null) {
      const reason = offer.refusal ?? 'not_weekly';
      throw new VenueLeagueRejectedError(reason, REFUSAL_MESSAGES[reason]);
    }
    const seriesId = facts.seriesId as string;
    const venueId = facts.venueBusinessId as string;
    const typeId = facts.venueSetupTypeId as string;
    const [lead, retries] = await Promise.all([
      this.config.get('venue.league_charge_lead_hours'),
      this.config.get('venue.league_retry_hours'),
    ]);

    let league: VenueLeagueRow;
    try {
      league = await this.store.transaction(async (manager) => {
        const row = await this.store.insertLeague(
          {
            seriesId,
            businessId: venueId,
            organizerUserId: userId,
            venueTypeId: typeId,
            weeks: offer.weeks as number,
            chargeLeadHours: lead,
            retryHours: retries,
          },
          manager,
        );
        const series = await this.series(seriesId);
        if (series !== undefined) {
          await this.store.insertWeeks(row.id, weeksOf(row, series), manager);
        }
        return row;
      });
    } catch (error) {
      if ((error as { code?: unknown }).code === UNIQUE_VIOLATION) {
        throw new VenueLeagueRejectedError('already_league', REFUSAL_MESSAGES.already_league);
      }
      throw error;
    }

    for (const week of await this.store.weeksOf(league.id)) {
      // oxlint-disable-next-line no-await-in-loop -- one hold per week, in order
      await this.bookWeek(league, week, now);
    }
    return { league: await this.toView(league, now), offer: null };
  }

  /**
   * Stop the league: no later week is charged, and the bookings of the weeks not
   * yet started are withdrawn — their payments then void, or refund before the
   * offer's cut-off (the listener's rule). Weeks already played stay as they were.
   */
  async cancel(userId: string, eventId: string, now: Date = new Date()): Promise<VenueLeagueView> {
    const facts = await this.organizerFacts(userId, eventId);
    const seriesId = facts.seriesId ?? null;
    const found = seriesId === null ? null : await this.store.forSeries(seriesId);
    if (found?.status !== 'active') {
      throw new VenueLeagueRejectedError('not_found', 'This series has no running league.');
    }
    await this.store.transaction(async (manager) => {
      const locked = await this.store.lockLeague(found.id, manager);
      if (locked?.status !== 'active') return;
      await this.store.cancelLeague(found.id, userId, now, manager);
    });
    for (const week of await this.store.weeksOf(found.id)) {
      if (week.bookingId === null || week.startsAt.getTime() <= now.getTime()) continue;
      // oxlint-disable-next-line no-await-in-loop -- one booking per week
      await this.bookings.cancelForEvent(week.eventId, 'the league was cancelled', userId);
    }
    const league = (await this.store.findLeague(found.id)) ?? found;
    return { league: await this.toView(league, now), offer: null };
  }

  /*
   * ------------------------------------------------------------------ sweep
   */

  /**
   * Write the weeks the series has made since, book them, charge the weeks
   * that are due, and end the leagues that are over. Returns how many weeks
   * it moved.
   */
  async sweep(now: Date, limit: number): Promise<number> {
    if (!(await this.flags.isOn('venue_leagues'))) return 0;
    let moved = 0;
    for (const league of await this.store.leaguesMissingWeeks(limit)) {
      // oxlint-disable-next-line no-await-in-loop -- one series read per league
      const series = await this.series(league.seriesId);
      // oxlint-disable-next-line no-await-in-loop -- as above
      if (series !== undefined) await this.store.insertWeeks(league.id, weeksOf(league, series));
    }
    for (const week of await this.store.weeksToBook(now, limit)) {
      // oxlint-disable-next-line no-await-in-loop -- one league per week
      const league = await this.store.findLeague(week.leagueId);
      if (league?.status !== 'active') continue;
      // oxlint-disable-next-line no-await-in-loop -- one hold per week
      if (await this.bookWeek(league, week, now)) moved += 1;
    }
    for (const week of await this.store.weeksToCharge(now, limit)) {
      // oxlint-disable-next-line no-await-in-loop -- one league per week
      const league = await this.store.findLeague(week.leagueId);
      if (league?.status !== 'active') continue;
      // oxlint-disable-next-line no-await-in-loop -- one charge per week
      if (await this.chargeWeek(league, week, now)) moved += 1;
    }
    for (const id of await this.store.leaguesToEnd(now, limit)) {
      // oxlint-disable-next-line no-await-in-loop -- one update per league
      await this.store.endLeague(id);
    }
    return moved;
  }

  /*
   * ---------------------------------------------------------------- private
   */

  /**
   * Book one week: its event's standing booking when it already has one (an
   * accepted booking is adopted, a hold confirmed), else an instant hold
   * confirmed at once. A refusal is kept on the week. True when it was booked.
   */
  private async bookWeek(
    league: VenueLeagueRow,
    week: VenueLeagueWeekRow,
    now: Date,
  ): Promise<boolean> {
    if (week.bookingId !== null || league.organizerUserId === null) return false;
    const leaseUntil = new Date(now.getTime() + LEASE_MINUTES * MS_PER_MINUTE);
    if (!(await this.store.claimToBook(week.id, leaseUntil, now))) return false;
    try {
      if (week.startsAt.getTime() <= now.getTime()) {
        await this.store.setRefused(week.id, 'notice', now);
        return false;
      }
      const facts = await this.events.factsFor(week.eventId);
      if (facts === undefined || facts.status === 'cancelled' || facts.status === 'archived') {
        await this.store.setRefused(week.id, 'no_slot', now);
        return false;
      }
      let standing = await this.bookingStore.findActiveForEvent(week.eventId);
      if (standing === null) {
        await this.holds.hold(league.organizerUserId, week.eventId, {}, now);
        standing = await this.bookingStore.findActiveForEvent(week.eventId);
      }
      if (standing?.status === 'held') {
        standing = await this.bookings.confirmHold(standing, facts, now);
      }
      if (standing?.status !== 'accepted') {
        await this.store.setRefused(week.id, standing === null ? 'other' : 'already_booked', now);
        return false;
      }
      await this.store.setBooked(week.id, standing.id, week.chargeAt, now);
      return true;
    } catch (error) {
      if (error instanceof VenueHoldRefusedError) {
        await this.store.setRefused(week.id, error.refusal, now);
        return false;
      }
      this.logger.error(
        `league ${league.id} week ${String(week.weekNo)} was not booked: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      await this.store.setRefused(week.id, 'other', now);
      return false;
    }
  }

  /**
   * Settle an attempt in flight, or make the week's due attempt. True when the
   * week moved (paid, failed, or put in flight).
   */
  private async chargeWeek(
    league: VenueLeagueRow,
    week: VenueLeagueWeekRow,
    now: Date,
  ): Promise<boolean> {
    if (week.bookingId === null) return false;
    if (week.attemptTransactionId !== null) return this.settleInFlight(league, week, now);

    const leaseUntil = new Date(now.getTime() + LEASE_MINUTES * MS_PER_MINUTE);
    if (!(await this.store.claimToCharge(week.id, leaseUntil, now))) return false;
    const outcome = await this.payments.chargeSaved(
      week.bookingId,
      `venue-league-week:${week.id}:${String(week.attempts)}`,
      now,
    );
    if (outcome.status === 'nothing_due') {
      // Paid already, withdrawn, or never priced: nothing is left to charge.
      await this.store.setSettled(week.id, now);
      return true;
    }
    if (outcome.status === 'succeeded') {
      if (outcome.transactionId !== null) {
        await this.store.setInFlight(week.id, outcome.transactionId, now);
      }
      await this.store.setSettled(week.id, now);
      return true;
    }
    if (outcome.status === 'pending' && outcome.transactionId !== null) {
      await this.store.setInFlight(week.id, outcome.transactionId, now);
      return true;
    }
    await this.recordFailure(league, week, week.attempts + 1, outcome.code ?? outcome.status, now);
    return true;
  }

  /** An attempt Stripe has not answered yet: paid, failed, or still waiting. */
  private async settleInFlight(
    league: VenueLeagueRow,
    week: VenueLeagueWeekRow,
    now: Date,
  ): Promise<boolean> {
    const transactionId = week.attemptTransactionId as string;
    try {
      await this.billing.reconcile(transactionId);
    } catch (error) {
      this.logger.warn(
        `league week ${week.id}: Stripe could not be asked (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    await this.payments.settle(transactionId, now);
    const transaction = await this.ledger.findById(transactionId);
    const status = transaction?.status ?? null;
    if (status === 'succeeded') {
      await this.store.setSettled(week.id, now);
      return true;
    }
    if (status === 'failed' || status === 'cancelled' || status === null) {
      // Counted when it went in flight.
      await this.recordFailure(league, week, week.attempts, 'declined', now);
      return true;
    }
    return false;
  }

  private async recordFailure(
    league: VenueLeagueRow,
    week: VenueLeagueWeekRow,
    attempts: number,
    failure: string,
    now: Date,
  ): Promise<void> {
    const next = venueLeagueNextAttemptAt(week.chargeAt, attempts, league.retryHours);
    await this.store.setFailed(week.id, failure, attempts, next, now);
    this.logger.warn(
      `league ${league.id} week ${String(week.weekNo)}: charge failed (${failure}); ` +
        (next === null ? 'the week is unpaid' : `next attempt ${next.toISOString()}`),
    );
  }

  /** May this series be a league? `weeks` when the rule is a league's shape. */
  private async offerFor(userId: string, facts: EventBookingFacts): Promise<VenueLeagueOffer> {
    const seriesId = facts.seriesId ?? null;
    const series = seriesId === null ? undefined : await this.series(seriesId);
    const weeks =
      series === undefined ? null : venueLeagueWeeksOf(series.rrule, series.maxOccurrences);
    const refuse = (refusal: VenueLeagueRefusal): VenueLeagueOffer => ({ weeks, refusal });
    if (series === undefined || weeks === null) return refuse('not_weekly');
    if (series.status !== 'active') return refuse('not_published');
    const venueId = facts.venueBusinessId;
    const typeId = facts.venueSetupTypeId ?? null;
    if (venueId === null || typeId === null) return refuse('no_venue');
    const instant = await this.offers.instantOffer(venueId, typeId);
    if (instant?.instantBook !== true) return refuse('not_instant');
    if (!(await this.priced(venueId, typeId))) return refuse('not_priced');
    const existing = await this.store.forSeries(series.seriesId);
    if (existing !== null && existing.status !== 'cancelled') return refuse('already_league');
    if (!(await this.billing.hasSavedMethod(userId))) return refuse('no_saved_card');
    return { weeks, refusal: null };
  }

  /** Is there anything to charge each week? Court offers need a price; a tee sheet has one. */
  private async priced(venueId: string, typeId: string): Promise<boolean> {
    if (!(await this.flags.isOn('venue_facility_payment'))) return false;
    const rules = await this.units.laneRules(venueId, typeId);
    if (rules.bookingModel !== 'exclusive') return true;
    return (await this.offers.courtPrice(venueId, typeId)) !== undefined;
  }

  private async series(seriesId: string): Promise<EventSeriesFacts | undefined> {
    return this.events.seriesFor === undefined ? undefined : this.events.seriesFor(seriesId);
  }

  private async organizerFacts(userId: string, eventId: string): Promise<EventBookingFacts> {
    const facts = await this.events.factsFor(eventId);
    if (facts?.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
    return facts;
  }

  private async toView(league: VenueLeagueRow, now: Date): Promise<VenueLeague> {
    const weeks = await this.store.weeksOf(league.id);
    let totalMinor = 0;
    let paidMinor = 0;
    let currency: string | null = null;
    for (const week of weeks) {
      if (week.amountMinor === null) continue;
      currency ??= week.currency;
      if (week.paymentStatus === 'paid') paidMinor += week.amountMinor;
      if (week.paymentStatus === 'paid' || week.paymentStatus === 'due') {
        totalMinor += week.amountMinor;
      }
    }
    return {
      id: league.id,
      seriesId: league.seriesId,
      businessId: league.businessId,
      status: league.status,
      weeks: league.weeks,
      currency,
      totalMinor,
      paidMinor,
      createdAt: league.createdAt.toISOString(),
      cancelledAt: league.cancelledAt?.toISOString() ?? null,
      schedule: weeks.map((week) => {
        const leased =
          week.bookingId === null && week.nextAttemptAt !== null && week.nextAttemptAt > now;
        return {
          week: week.weekNo,
          eventId: week.eventId,
          bookingId: week.bookingId,
          startsAt: week.startsAt.toISOString(),
          state: venueLeagueWeekState({
            bookingStatus: week.bookingStatus,
            paymentStatus: week.paymentStatus,
            attempts: week.attempts,
            nextAttemptAt: week.nextAttemptAt,
            inFlight: week.attemptTransactionId !== null,
          }),
          amountMinor: week.amountMinor,
          chargeAt: week.chargeAt.toISOString(),
          attempts: week.attempts,
          nextAttemptAt: leased ? null : (week.nextAttemptAt?.toISOString() ?? null),
          lastFailure: week.lastFailure,
          bookingRefusal: week.bookingRefusal,
        };
      }),
    };
  }
}

/**
 * The weeks a series has produced so far, numbered in rule order and cut at
 * the league's count: a league never has more weeks than it started with.
 */
export function weeksOf(league: VenueLeagueRow, series: EventSeriesFacts): NewVenueLeagueWeek[] {
  return [...series.occurrences]
    .toSorted((a, b) => a.occurrenceStartsAt.getTime() - b.occurrenceStartsAt.getTime())
    .slice(0, league.weeks)
    .map((occurrence, index) => ({
      weekNo: index + 1,
      eventId: occurrence.eventId,
      startsAt: occurrence.occurrenceStartsAt,
      chargeAt: venueLeagueChargeAt(occurrence.occurrenceStartsAt, league.chargeLeadHours),
    }));
}
