/**
 * What `modules/restaurant` erases and exports for one person (`AUTH-6`).
 *
 * `venue_bookings` is about an event and a venue, not about a person: the
 * organizer is the event's (`modules/event` answers for them), and the
 * participants are only a count. The one personal datum is **who on the
 * venue's team decided** — `decided_by`. Erasure forgets it and keeps the
 * decision, because the booking is also the venue's and the organizer's record
 * of what was agreed; those rows are reported under `retained`. The venue's
 * note stays for the same reason: it is correspondence to the organizer, and
 * the thread it also appears in is `modules/social`'s to answer for.
 *
 * `venue_theme_notices` hold no person at all.
 *
 * ## Reservations and the waitlist (P81)
 *
 * A **reservation** is the guest's and also the restaurant's book — its counts
 * are what the host's no-show tracking and the pace of the line read. So
 * erasure cancels one still ahead (the table goes back to the room), then
 * **detaches** every one: account, name, number, address, requests, note and
 * card are nulled, and the time, party size and outcome stay (`retained`).
 * A **waitlist party** is a place in a line that lasts an evening; it is
 * deleted (`removed`). Staff attribution — who saved the settings, made a
 * link, set up a kiosk — is forgotten and the row kept. So is the Guest
 * Manager's (P97a): who seated, cleared or set a table aside, who last edited
 * a floor plan, and whose section it is. A seating names a reservation or a
 * waitlist party, never a person, and survives the party's deletion as a count
 * (`ON DELETE SET NULL`).
 *
 * ## The guest experience survey (P85d)
 *
 * A survey is **about the restaurant**, answered by a guest — so deleting the
 * row would silently revise a venue's published averages when somebody closes
 * their account. What is personal is the account link, the free text and the
 * label a model put on that text, so those go and the ratings stay, detached
 * (`retained`), exactly as a reservation does. The answers are exported with
 * what was asked, so `AUTH-6`'s copy says which survey each one answered.
 *
 * ## The Guest Manager's guestbook and texts (P97b)
 *
 * What a restaurant **wrote about** an account — its tags, its standing note,
 * the address it captured — is about the person and goes (`removed`), as do
 * the texts on the account's bookings and places in line (their words and the
 * host's). A host's note on one of their visits is nulled and the seating kept
 * as a count (`retained`). A guest known only by a number is not an account,
 * so an account's erasure cannot reach them; P81's bookings are in the same
 * position. Whoever on a team sent a text, wrote a profile, took a to-go order
 * or saved the Guest Manager's settings is forgotten and the row kept. The
 * erasure runs **before** the bookings are detached, because the account's
 * bookings are how its texts are found.
 *
 * ## Why this module has to be in `api-worker.module.ts`
 *
 * CLAUDE.md: "a module absent from `api-worker.module.ts` is a module whose rows
 * survive an erasure, silently".
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { GuestManagerStore } from './guest-manager/guest-manager.store.js';
import { GuestOperationsStore } from './guest-manager/guest-operations.store.js';
import { RestaurantStore } from './restaurant.store.js';
import { SurveyStore, sentimentScoreOf } from './surveys/survey.store.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { MenuStore } from './menus/menu.store.js';
import { OrderingStore } from './ordering/ordering.store.js';

/** One decision the person took on a venue's behalf. */
export interface VenueDecisionExport {
  readonly bookingId: string;
  /** TASK-247b (q1412): `null` for a tournament's booking. */
  readonly eventId: string | null;
  readonly businessId: string;
  readonly status: string;
  readonly decidedAt: string | null;
}

export interface ReservationExport {
  readonly reservationId: string;
  readonly businessId: string;
  readonly status: string;
  readonly startsAt: string;
  readonly partySize: number;
  readonly guestName: string | null;
  readonly specialRequests: string | null;
  readonly cardHeld: boolean;
  readonly feeDueMinor: number;
  readonly feeCurrency: string | null;
  readonly createdAt: string;
}

export interface WaitlistPartyExport {
  readonly partyId: string;
  readonly businessId: string;
  readonly status: string;
  readonly partySize: number;
  readonly guestName: string;
  readonly note: string | null;
  readonly joinedAt: string;
}

/** One survey the person answered, with what it asked. */
export interface GuestSurveyExport {
  readonly surveyId: string;
  readonly businessId: string;
  readonly reservationId: string;
  readonly status: string;
  readonly sentAt: string;
  readonly answeredAt: string | null;
  readonly ratings: Record<string, number>;
  readonly nps: number | null;
  readonly answers: readonly { readonly questionId: string; readonly value: string | number }[];
  readonly comment: string | null;
  /** The label a model gave the comment, and the confidence it gave the label. */
  readonly sentiment: string | null;
  readonly sentimentScore: number | null;
}

/** What a restaurant kept about the person in its guestbook (P97b). */
export interface GuestProfileExport {
  readonly businessId: string;
  readonly tags: readonly string[];
  readonly note: string | null;
  readonly emailCaptured: boolean;
  readonly emailConsentAt: string | null;
}

/** A text on one of the person's bookings or places in line (P97b). */
export interface GuestTextExport {
  readonly businessId: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly direction: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface RestaurantExportSection {
  readonly venueBookingDecisions: VenueDecisionExport[];
  readonly reservations: ReservationExport[];
  readonly waitlistParties: WaitlistPartyExport[];
  readonly guestSurveys: GuestSurveyExport[];
  readonly guestProfiles: GuestProfileExport[];
  readonly guestTexts: GuestTextExport[];
  /** TASK-243m: the leagues this account ran as an organizer. */
  readonly venueLeagues?: {
    readonly leagueId: string;
    readonly seriesId: string;
    readonly businessId: string;
    readonly status: string;
    readonly weeks: number;
    readonly createdAt: string;
    readonly cancelledAt: string | null;
  }[];
  /** TASK-241d: the courts this account prepaid as an organizer. */
  readonly venueCourtPayments?: {
    readonly paymentId: string;
    readonly eventId: string;
    readonly businessId: string;
    readonly status: string;
    readonly amountMinor: number;
    readonly currency: string;
    readonly paidAt: string | null;
  }[];
}

@Injectable()
export class RestaurantDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueBookingStore,
    private readonly restaurant: RestaurantStore,
    private readonly surveys: SurveyStore,
    private readonly floor: GuestManagerStore,
    private readonly guests: GuestOperationsStore,
    private readonly menus: MenuStore,
    private readonly ordering: OrderingStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'restaurant',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string, now = new Date()): Promise<ErasureOutcome> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const decisions = await this.store.forgetDecider(userId, manager);
      // Before the detach below: the account's bookings are how its texts are found.
      const guestbook = await this.guests.eraseUser(userId, manager);
      const reservations = await this.restaurant.detachUser(userId, now, manager);
      const staff =
        (await this.restaurant.forgetStaff(userId, manager)) +
        (await this.floor.forgetStaff(userId, manager)) +
        (await this.menus.forgetStaff(userId, manager)) +
        (await this.ordering.forgetStaff(userId, manager));
      const parties = await this.restaurant.deletePartiesOfUser(userId, manager);
      const surveys = await this.surveys.detachUser(userId, manager);
      // TASK-241d: a court payment is the venue's record of money too; it keeps
      // the amount and forgets who paid it.
      const courtPayments = await manager.query<{ id: string }[]>(
        `WITH forgotten AS (
           UPDATE venue_booking_payments SET payer_user_id = NULL
            WHERE payer_user_id = $1 RETURNING id
         ) SELECT id FROM forgotten`,
        [userId],
      );
      /*
       * TASK-243f: a rain check is a credit held by the account, so it goes with
       * it (its redemptions cascade); staff who issued or redeemed one are forgotten.
       */
      const rainChecks = await manager.query<{ id: string }[]>(
        `WITH gone AS (
           DELETE FROM venue_rain_checks WHERE holder_user_id = $1 RETURNING id
         ) SELECT id FROM gone`,
        [userId],
      );
      const rainCheckStaff = await manager.query<{ id: string }[]>(
        `WITH issued AS (
           UPDATE venue_rain_checks SET issued_by = NULL WHERE issued_by = $1 RETURNING id
         ), redeemed AS (
           UPDATE venue_rain_check_redemptions SET redeemed_by = NULL
            WHERE redeemed_by = $1 RETURNING id
         ) SELECT id FROM issued UNION ALL SELECT id FROM redeemed`,
        [userId],
      );
      /*
       * TASK-243m: a league stops with its organizer — nothing is charged to an
       * account that is gone — and keeps its weeks for the venue, forgetting who
       * ran it.
       */
      const leagues = await manager.query<{ id: string }[]>(
        `WITH forgotten AS (
           UPDATE venue_leagues
              SET organizer_user_id = NULL,
                  status = CASE WHEN status = 'active' THEN 'cancelled' ELSE status END,
                  cancelled_at = CASE WHEN status = 'active' THEN $2 ELSE cancelled_at END
            WHERE organizer_user_id = $1 RETURNING id
         ) SELECT id FROM forgotten`,
        [userId, now],
      );
      if (leagues.length > 0) {
        await manager.query(
          `UPDATE venue_league_weeks SET next_attempt_at = NULL WHERE league_id = ANY($1::uuid[])`,
          [leagues.map((row) => row.id)],
        );
      }
      // TASK-247c (q1417): a tournament's request stays the venue's record and forgets who asked.
      const tournamentRequests = await manager.query<{ booking_id: string }[]>(
        `WITH forgotten AS (
           UPDATE venue_tournament_holds SET requested_by = NULL
            WHERE requested_by = $1 RETURNING booking_id
         ) SELECT booking_id FROM forgotten`,
        [userId],
      );
      return {
        retained:
          tournamentRequests.length +
          leagues.length +
          decisions +
          reservations +
          staff +
          surveys +
          guestbook.retained +
          courtPayments.length +
          rainCheckStaff.length,
        removed: parties + guestbook.removed + rainChecks.length,
      };
    });
    return { removed: { postgres: outcome.removed }, retained: { postgres: outcome.retained } };
  }

  async exportFor(userId: string): Promise<RestaurantExportSection> {
    const [rows, reservations, parties, surveys, guestbook, courts, leagues] = await Promise.all([
      this.store.decidedBy(userId),
      this.restaurant.reservationRowsOfUser(userId),
      this.restaurant.waitlistRowsOfUser(userId),
      this.surveys.surveysOfUser(userId),
      this.guests.ofUser(userId),
      this.dataSource.query<
        {
          id: string;
          event_id: string;
          business_id: string;
          status: string;
          amount_minor: string;
          currency: string;
          paid_at: Date | null;
        }[]
      >(
        `SELECT id, event_id, business_id, status, amount_minor, currency, paid_at
           FROM venue_booking_payments WHERE payer_user_id = $1 ORDER BY created_at`,
        [userId],
      ),
      this.dataSource.query<
        {
          id: string;
          series_id: string;
          business_id: string;
          status: string;
          weeks: number;
          created_at: Date;
          cancelled_at: Date | null;
        }[]
      >(
        `SELECT id, series_id, business_id, status, weeks, created_at, cancelled_at
           FROM venue_leagues WHERE organizer_user_id = $1 ORDER BY created_at`,
        [userId],
      ),
    ]);
    return {
      venueLeagues: leagues.map((row) => ({
        leagueId: row.id,
        seriesId: row.series_id,
        businessId: row.business_id,
        status: row.status,
        weeks: Number(row.weeks),
        createdAt: new Date(row.created_at).toISOString(),
        cancelledAt: row.cancelled_at === null ? null : new Date(row.cancelled_at).toISOString(),
      })),
      venueCourtPayments: courts.map((row) => ({
        paymentId: row.id,
        eventId: row.event_id,
        businessId: row.business_id,
        status: row.status,
        amountMinor: Number(row.amount_minor),
        currency: row.currency,
        paidAt: row.paid_at === null ? null : new Date(row.paid_at).toISOString(),
      })),
      venueBookingDecisions: rows.map((row) => ({
        bookingId: row.id,
        eventId: row.eventId,
        businessId: row.businessId,
        status: row.status,
        decidedAt: row.decidedAt?.toISOString() ?? null,
      })),
      reservations: reservations.map((row) => ({
        reservationId: row.id,
        businessId: row.businessId,
        status: row.status,
        startsAt: row.startsAt.toISOString(),
        partySize: row.partySize,
        guestName: row.guestName,
        specialRequests: row.specialRequests,
        cardHeld: row.cardMethodId !== null,
        feeDueMinor: row.feeDueMinor,
        feeCurrency: row.feeCurrency,
        createdAt: row.createdAt.toISOString(),
      })),
      waitlistParties: parties.map((row) => ({
        partyId: row.id,
        businessId: row.businessId,
        status: row.status,
        partySize: row.partySize,
        guestName: row.guestName,
        note: row.note,
        joinedAt: row.joinedAt.toISOString(),
      })),
      guestSurveys: surveys.map((row) => ({
        surveyId: row.id,
        businessId: row.businessId,
        reservationId: row.reservationId,
        status: row.status,
        sentAt: row.sentAt.toISOString(),
        answeredAt: row.answeredAt?.toISOString() ?? null,
        ratings: row.ratings as Record<string, number>,
        nps: row.nps,
        answers: row.answers,
        comment: row.comment,
        sentiment: row.sentiment,
        sentimentScore: sentimentScoreOf(row),
      })),
      guestProfiles: guestbook.profiles.map((row) => ({
        businessId: row.businessId,
        tags: [...row.tags],
        note: row.note,
        emailCaptured: row.emailEncrypted !== null,
        emailConsentAt: row.emailConsentAt?.toISOString() ?? null,
      })),
      guestTexts: guestbook.texts.map((row) => ({
        businessId: row.businessId,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        direction: row.direction,
        body: row.body,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
