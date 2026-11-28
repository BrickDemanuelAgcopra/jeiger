/**
 * The lane waitlist — TASK-243n (`RST-6`; PRD §12 q1460–q1464, ADR-181 §5).
 *
 * When an event's instant hold is refused because no lanes are free for its
 * slot (`unit_taken`), its organizer may join the venue's line for that slot.
 * When lanes free — a booking cancelled, declined or withdrawn, a hold given
 * back or lapsed — the head of the line is **offered** them: the platform holds
 * the lanes for that event for `venue.waitlist_claim_minutes` (an ordinary
 * `held` booking, so every reader of the venue's book already counts it), and
 * tells the organizer once. **Claiming** turns the offer into the event's
 * ordinary hold for `venue.hold_minutes` (Send, or the facility payment, then
 * confirms it as any hold); an unclaimed offer lapses and its lanes go to the
 * next in line in the same pass.
 *
 * ## One lock, a pure order, the head told once (P77)
 *
 * Every write — join, leave, claim and the pass — takes the venue's advisory
 * lock (the one holds and acceptances take). The pass, under it, deletes the
 * venue's lapsed cell holds, settles the line's offers, closes entries whose
 * event no longer asks for the slot, then reads the venue's **live** cell holds
 * and lets the pure `venueWaitlistOffers` pick free units down the line — so a
 * lane another hold still has is never offered, and the exclusion constraint
 * refuses one anyway. The facts it needs from the event module and the venue's
 * units are read **before** the lock (nothing needing another module runs under
 * it). The organizer is told after commit, keyed on the entry: once.
 *
 * ## What runs the pass
 *
 * `venue.booking.updated` (`VenueWaitlistListener`): a booking that stopped
 * holding lanes enqueues a pass, and a hold enqueues one delayed to its
 * deadline. An offer enqueues its own expiry job carrying its deadline. The
 * restaurant sweep passes every venue with a line, so a lost job costs minutes.
 * Leaving the line runs a pass at once.
 *
 * Organizer only: anybody else gets the 404 a missing event gets. The flag
 * `venue_waitlist` is asked at the acts that begin something (join, and making
 * offers); leaving and claiming finish work already begun.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  pickVenueUnits,
  venueHoldSlot,
  venueUnitsNeeded,
  venueWaitlistLine,
  venueWaitlistOfferOutcome,
  venueWaitlistOffers,
  type VenueWaitlistCandidate,
  type VenueWaitlistClaimRefusal,
  type VenueWaitlistEntry,
  type VenueWaitlistJoinRefusal,
  type VenueWaitlistView,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import type { VenuePricingTerms } from '../business/venue/venue-pricing.service.js';
import { VenueService } from '../business/venue/venue.service.js';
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
import { QueueService } from '../../infra/queue/queue.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import type { VenueBookingRow } from './entities/venue-booking.entity.js';
import {
  RESTAURANT_QUEUE,
  VENUE_WAITLIST_OFFER_JOB,
  venueWaitlistOfferKey,
  type VenueWaitlistOfferJob,
} from './restaurant.jobs.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingEvents } from './venue-booking.events.js';
import { VenueBookingPaymentService } from './venue-booking-payment.service.js';
import { VenueBookingPriceService } from './venue-booking-price.service.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { VenueHoldService } from './venue-hold.service.js';
import {
  VenueWaitlistStore,
  type VenueWaitlistEnd,
  type VenueWaitlistRow,
} from './venue-waitlist.store.js';

const MS_PER_MINUTE = 60_000;
const UNIQUE_VIOLATION = '23505';

/** A join or a claim refused for a reason both clients word. */
export class VenueWaitlistRefusedError extends Error {
  constructor(readonly refusal: VenueWaitlistJoinRefusal | VenueWaitlistClaimRefusal) {
    super(`The waitlist refused: ${refusal}.`);
    this.name = 'VenueWaitlistRefusedError';
  }
}

/** What waiting for this event's slot asks of the venue. */
interface WaitPlan {
  readonly venueId: string;
  readonly typeId: string;
  readonly slot: { readonly start: Date; readonly end: Date };
  readonly cellSlot: { readonly start: Date; readonly end: Date };
  readonly rules: VenueLaneRules;
  readonly units: VenueUnitFacts[];
  readonly count: number;
}

/** An offer the pass made, to tell and time after commit. */
interface MadeOffer {
  readonly entry: VenueWaitlistRow;
  readonly booking: VenueBookingRow;
  readonly expiresAt: Date;
  readonly facts: EventBookingFacts;
}

/** What one pass did, for the caller and the tests. */
export interface VenueWaitlistPassOutcome {
  readonly offered: readonly string[];
  readonly ended: readonly { readonly entryId: string; readonly status: VenueWaitlistEnd }[];
}

const NOTHING: VenueWaitlistPassOutcome = { offered: [], ended: [] };

@Injectable()
export class VenueWaitlistService {
  private readonly logger = new Logger(VenueWaitlistService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: VenueWaitlistStore,
    private readonly bookings: VenueBookingStore,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly units: VenueUnitsService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly bookingEvents: VenueBookingEvents,
    private readonly notifications: NotificationsService,
    /** The instant hold's own answer decides who may wait. Absent in hand-built services: nobody. */
    @Optional() private readonly holds?: VenueHoldService,
    /** The offer's expiry job. Absent in hand-built services: the sweep settles offers. */
    @Optional() private readonly queues?: QueueService,
    /** A claimed priced offer owes its court, as any hold does. */
    @Optional() private readonly payments?: VenueBookingPaymentService,
    /** The venue's name for the notice. */
    @Optional() private readonly venues?: VenueService,
    /** TASK-243p: an offer's price is copied onto its hold, as any hold's is. */
    @Optional() private readonly prices?: VenueBookingPriceService,
  ) {}

  /* ================================================================ reads */

  /** The event's place in the line, and whether it may join now. */
  async view(userId: string, eventId: string, now: Date = new Date()): Promise<VenueWaitlistView> {
    const facts = await this.organizerFacts(userId, eventId);
    const [entry, claimMinutes] = await Promise.all([
      this.store.latestForEvent(eventId),
      this.config.get('venue.waitlist_claim_minutes'),
    ]);
    const live = entry !== null && (entry.status === 'waiting' || entry.status === 'offered');
    const refusal = live ? null : await this.joinRefusal(userId, eventId, facts, now);
    return {
      entry: entry === null ? null : await this.entryView(entry, now),
      joinable: !live && refusal === null,
      refusal,
      claimMinutes,
    };
  }

  /* ================================================================ writes */

  /** Join the line for the event's slot, when no lanes are free for it. */
  async join(userId: string, eventId: string, now: Date = new Date()): Promise<VenueWaitlistView> {
    const facts = await this.organizerFacts(userId, eventId);
    const refusal = await this.joinRefusal(userId, eventId, facts, now);
    if (refusal !== null) throw new VenueWaitlistRefusedError(refusal);
    const plan = await this.planFor(facts);
    /* c8 ignore next -- `joinRefusal` answered `not_waitable` for this. */
    if (plan === null) throw new VenueWaitlistRefusedError('not_waitable');

    try {
      await this.dataSource.transaction(async (manager) => {
        await this.bookings.lockVenue(plan.venueId, manager);
        if ((await this.store.liveForEvent(eventId, manager)) !== null) {
          throw new VenueWaitlistRefusedError('already_waiting');
        }
        // Under the lock: a lane that freed since the hold was refused is held, not waited for.
        const holds = await this.bookings.cellHolds(
          plan.venueId,
          plan.cellSlot.start,
          plan.cellSlot.end,
          now,
          manager,
        );
        const fits = pickVenueUnits(plan.units, holds, plan.cellSlot, plan.count, undefined, {
          adjacency: plan.rules.adjacency,
        });
        if (fits !== null) throw new VenueWaitlistRefusedError('available');
        await this.store.insert(
          {
            eventId,
            businessId: plan.venueId,
            venueTypeId: plan.typeId,
            slotStart: plan.slot.start,
            slotEnd: plan.slot.end,
            unitsRequested: plan.count,
          },
          now,
          manager,
        );
      });
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new VenueWaitlistRefusedError('already_waiting');
      }
      throw error;
    }
    return this.view(userId, eventId, now);
  }

  /**
   * Leave the line. An offer standing for the event is given back, and the
   * lanes go on down the line at once. Nothing to leave is not an error.
   */
  async leave(userId: string, eventId: string, now: Date = new Date()): Promise<VenueWaitlistView> {
    await this.organizerFacts(userId, eventId);
    const entry = await this.store.liveForEvent(eventId);
    if (entry !== null) {
      const released = await this.dataSource.transaction(async (manager) => {
        await this.bookings.lockVenue(entry.businessId, manager);
        const current = await this.store.liveForEvent(eventId, manager);
        if (current === null) return null;
        let given: VenueBookingRow | null = null;
        if (current.status === 'offered' && current.offeredBookingId !== null) {
          const booking = await this.bookings.findForUpdate(current.offeredBookingId, manager);
          if (booking?.status === 'held') {
            const status =
              venueWaitlistOfferOutcome(booking, now) === 'offered'
                ? ('cancelled' as const)
                : ('expired' as const);
            await this.bookings.update(booking.id, { status, holdExpiresAt: null }, manager);
            await this.bookings.releaseCells(booking.id, manager);
            given = Object.assign(booking, { status, holdExpiresAt: null });
          }
        }
        await this.store.end(current.id, 'left', now, manager);
        return given;
      });
      if (released !== null) {
        await this.bookingEvents.updated(released, userId);
        await this.pass(entry.businessId, now);
      }
    }
    return this.view(userId, eventId, now);
  }

  /**
   * Claim the lanes offered: the offer becomes the event's ordinary hold for
   * `venue.hold_minutes` (never shorter than what was left of the offer), and a
   * priced court's payment opens as it does for any hold.
   */
  async claim(userId: string, eventId: string, now: Date = new Date()): Promise<VenueWaitlistView> {
    const facts = await this.organizerFacts(userId, eventId);
    const entry = await this.store.liveForEvent(eventId);
    if (entry?.status !== 'offered') throw new VenueWaitlistRefusedError('no_offer');
    const holdMinutes = await this.config.get('venue.hold_minutes');

    const claimed = await this.dataSource.transaction(async (manager) => {
      await this.bookings.lockVenue(entry.businessId, manager);
      const current = await this.store.liveForEvent(eventId, manager);
      if (current?.status !== 'offered' || current.offeredBookingId === null) return null;
      const booking = await this.bookings.findForUpdate(current.offeredBookingId, manager);
      const outcome = venueWaitlistOfferOutcome(booking, now);
      if (outcome !== 'offered' || booking === null) {
        // Settled here rather than left for the pass: the organizer is told the truth now.
        const settled: VenueWaitlistEnd = outcome === 'offered' ? 'left' : outcome;
        await this.store.end(current.id, settled, now, manager);
        return settled === 'claimed' ? ('kept' as const) : null;
      }
      const deadline = Math.max(
        booking.holdExpiresAt?.getTime() ?? 0,
        now.getTime() + holdMinutes * MS_PER_MINUTE,
      );
      const expiresAt = new Date(deadline);
      await this.store.extendOfferedHold(booking.id, expiresAt, manager);
      await this.store.end(current.id, 'claimed', now, manager);
      return Object.assign(booking, { holdExpiresAt: expiresAt });
    });
    if (claimed === null) throw new VenueWaitlistRefusedError('no_offer');
    if (claimed !== 'kept') {
      await this.bookingEvents.updated(claimed, userId);
      if (claimed.holdExpiresAt !== null) {
        await this.payments?.openFor(claimed, facts, claimed.holdExpiresAt);
      }
    }
    return this.view(userId, eventId, now);
  }

  /* ================================================================= pass */

  /**
   * Settle the venue's line and offer what is free: offers that were claimed,
   * given back or lapsed leave the line (a lapsed one's hold is written
   * `expired`), entries whose event no longer asks for the slot are closed, and
   * free lanes are offered down the line. Safe to run at any time and twice.
   */
  async pass(businessId: string, now: Date = new Date()): Promise<VenueWaitlistPassOutcome> {
    const live = await this.store.liveAt(businessId);
    if (live.length === 0) return NOTHING;
    const offering = await this.flags.isOn('venue_waitlist');

    // Before the lock: the event facts and the venue's units, per waiting entry.
    const facts = new Map<string, EventBookingFacts | undefined>();
    const plans = new Map<string, WaitPlan | null>();
    const terms = new Map<string, VenuePricingTerms | undefined>();
    for (const entry of live) {
      if (entry.status !== 'waiting') continue;
      // oxlint-disable-next-line no-await-in-loop -- one venue's line, read before the lock.
      const eventFacts = await this.events.factsFor(entry.eventId);
      facts.set(entry.id, eventFacts);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const plan = eventFacts === undefined ? null : await this.planFor(eventFacts);
      plans.set(entry.id, plan);
      if (plan !== null && this.prices !== undefined && !terms.has(plan.typeId)) {
        // oxlint-disable-next-line no-await-in-loop -- one read per venue type in the line.
        terms.set(plan.typeId, await this.prices.termsFor(plan.venueId, plan.typeId));
      }
    }
    const claimMinutes = offering ? await this.config.get('venue.waitlist_claim_minutes') : 0;
    const expiresAt = new Date(now.getTime() + claimMinutes * MS_PER_MINUTE);

    const ended: { entryId: string; status: VenueWaitlistEnd }[] = [];
    const lapsed: VenueBookingRow[] = [];
    const made: MadeOffer[] = [];
    await this.dataSource.transaction(async (manager) => {
      await this.bookings.lockVenue(businessId, manager);
      await this.bookings.deleteLapsedHolds(businessId, now, manager);
      const line = await this.store.liveAt(businessId, manager);

      // 1. Offers: still standing, or settled from the booking that holds their lanes.
      for (const entry of line) {
        if (entry.status !== 'offered') continue;
        const booking =
          entry.offeredBookingId === null
            ? null
            : // oxlint-disable-next-line no-await-in-loop -- a line's offers, under the lock.
              await this.bookings.findForUpdate(entry.offeredBookingId, manager);
        const outcome = venueWaitlistOfferOutcome(booking, now);
        if (outcome === 'offered') continue;
        if (outcome === 'lapsed' && booking?.status === 'held' && booking.eventId !== null) {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await this.bookings.expireLapsedHolds(booking.eventId, now, manager);
          lapsed.push(Object.assign(booking, { status: 'expired' as const }));
        }
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.store.end(entry.id, outcome, now, manager);
        ended.push({ entryId: entry.id, status: outcome });
      }

      // 2. The waiting: closed when the event no longer asks for this slot.
      const candidates: VenueWaitlistCandidate<VenueUnitFacts>[] = [];
      const waiting = venueWaitlistLine(line);
      for (const entry of waiting) {
        // Joined after the facts were read: left for the next pass, never closed unread.
        if (!plans.has(entry.id)) continue;
        const plan = plans.get(entry.id) ?? null;
        const eventFacts = facts.get(entry.id);
        // oxlint-disable-next-line no-await-in-loop -- a line's entries, under the lock.
        const booked = await this.bookings.findActiveForEvent(entry.eventId, manager);
        if (
          plan === null ||
          eventFacts === undefined ||
          !stillAsks(entry, plan, eventFacts, now) ||
          booked !== null
        ) {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await this.store.end(entry.id, 'closed', now, manager);
          ended.push({ entryId: entry.id, status: 'closed' });
          continue;
        }
        candidates.push({
          id: entry.id,
          cellSlot: plan.cellSlot,
          count: entry.unitsRequested,
          units: plan.units,
          adjacency: plan.rules.adjacency,
        });
      }
      if (!offering || candidates.length === 0) return;

      // 3. Offers down the line, against every cell hold still live at `now`.
      const from = Math.min(...candidates.map((candidate) => candidate.cellSlot.start.getTime()));
      const to = Math.max(...candidates.map((candidate) => candidate.cellSlot.end.getTime()));
      const holds = await this.bookings.cellHolds(
        businessId,
        new Date(from),
        new Date(to),
        now,
        manager,
      );
      for (const offer of venueWaitlistOffers(candidates, holds)) {
        const entry = waiting.find((candidate) => candidate.id === offer.entryId);
        const plan = plans.get(offer.entryId) ?? null;
        const eventFacts = facts.get(offer.entryId);
        /* c8 ignore next -- every candidate came from these maps. */
        if (entry === undefined || plan === null || eventFacts === undefined) continue;
        // oxlint-disable-next-line no-await-in-loop -- each offer is its own hold, under the lock.
        const booking = await this.bookings.insertHold(
          {
            eventId: entry.eventId,
            businessId,
            slotStart: plan.slot.start,
            slotEnd: plan.slot.end,
            partySize: eventFacts.partySize,
            preorder: [],
          },
          expiresAt,
          manager,
        );
        // TASK-243p: priced as the hold prices — by the occupancy read under the lock,
        // before these units are taken — and copied onto the offer: what it is charged.
        const priceTerms = terms.get(plan.typeId);
        if (priceTerms !== undefined && this.prices !== undefined) {
          const { quote, occupancyBp } = this.prices.price(
            priceTerms,
            {
              slot: plan.slot,
              cellSlot: plan.cellSlot,
              units: plan.units,
              chosenIds: offer.units.map((unit) => unit.id),
              holds,
            },
            true,
          );
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await this.prices.copy(booking, priceTerms, quote, occupancyBp, manager);
        }
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.bookings.holdUnits(booking, offer.units, plan.cellSlot, expiresAt, manager);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.store.markOffered(entry.id, booking.id, now, expiresAt, manager);
        made.push({ entry, booking, expiresAt, facts: eventFacts });
      }
    });

    for (const booking of lapsed) {
      // oxlint-disable-next-line no-await-in-loop -- a lapsed offer or two, published in order.
      await this.bookingEvents.updated(booking, null);
    }
    for (const offer of made) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of offers, told one by one.
      await this.afterOffer(offer, claimMinutes);
    }
    return { offered: made.map((offer) => offer.entry.id), ended };
  }

  /** The restaurant sweep: pass every venue with a line. Answers the offers made. */
  async sweep(now: Date, limit: number): Promise<number> {
    let offered = 0;
    for (const businessId of await this.store.venuesWithLine(limit)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one venue's lock at a time.
        offered += (await this.pass(businessId, now)).offered.length;
      } catch (error) {
        this.logger.error(`waitlist pass for venue ${businessId} failed: ${messageOf(error)}`);
      }
    }
    return offered;
  }

  /** The offer-expiry job: pass the venue (it settles the offer if it is still due). */
  async expireOffer(job: VenueWaitlistOfferJob, now: Date = new Date()): Promise<string> {
    const outcome = await this.pass(job.businessId, now);
    const ended = outcome.ended.find((end) => end.entryId === job.entryId);
    return ended === undefined ? 'stale' : ended.status;
  }

  /* ============================================================== private */

  /**
   * After commit: tell the organizer (once per entry, by its key) and time the
   * claim window. Neither may fail the pass — the sweep settles an untimed offer.
   */
  private async afterOffer(offer: MadeOffer, claimMinutes: number): Promise<void> {
    await this.bookingEvents.updated(offer.booking, null);
    const organizer = offer.facts.organizerUserId;
    if (organizer !== null) {
      try {
        const venue = await this.venues?.bookingProfile(offer.booking.businessId);
        await this.notifications.trigger({
          templateKey: 'events.venue_waitlist_offer',
          recipients: [{ userId: organizer }],
          variables: {
            eventId: offer.entry.eventId,
            eventTitle: offer.facts.title ?? 'your event',
            venueName: venue?.name ?? 'The venue',
            slotStart: offer.entry.slotStart.toISOString(),
            claimMinutes: String(claimMinutes),
            offerExpiresAt: offer.expiresAt.toISOString(),
          },
          idempotencyKey: `venue-waitlist-offer:${offer.entry.id}`,
        });
      } catch (error) {
        this.logger.warn(
          `could not tell the organizer of waitlist offer ${offer.entry.id}: ${messageOf(error)}`,
        );
      }
    }
    if (this.queues === undefined) return;
    const job: VenueWaitlistOfferJob = {
      businessId: offer.booking.businessId,
      entryId: offer.entry.id,
      offerExpiresAt: offer.expiresAt.toISOString(),
    };
    try {
      await this.queues.add(RESTAURANT_QUEUE, VENUE_WAITLIST_OFFER_JOB, job, {
        delay: Math.max(0, offer.expiresAt.getTime() - Date.now()),
        idempotencyKey: venueWaitlistOfferKey(job),
      });
    } catch (error) {
      this.logger.error(
        `could not time waitlist offer ${offer.entry.id}; the sweep settles it: ${messageOf(error)}`,
      );
    }
  }

  /** Why the organizer may not join now, or null. */
  private async joinRefusal(
    userId: string,
    eventId: string,
    facts: EventBookingFacts,
    now: Date,
  ): Promise<VenueWaitlistJoinRefusal | null> {
    if (!(await this.flags.isOn('venue_waitlist'))) return 'off';
    if ((await this.store.liveForEvent(eventId)) !== null) return 'already_waiting';
    if (this.holds === undefined) return 'not_waitable';
    // The instant hold's own answer: only a slot whose lanes are all taken is waited for.
    const options = await this.holds.options(userId, eventId, now);
    if (options.refusal === null) return 'available';
    if (options.refusal !== 'unit_taken' || options.tee !== undefined) return 'not_waitable';
    const plan = await this.planFor(facts);
    // A venue with fewer lanes of the type than the event needs would keep it waiting for ever.
    if (plan === null || plan.units.length < plan.count) return 'not_waitable';
    if (plan.slot.start.getTime() <= now.getTime()) return 'not_waitable';
    return null;
  }

  /** The venue, slot, type and units waiting asks for — or null when it cannot be a lane hold. */
  private async planFor(facts: EventBookingFacts): Promise<WaitPlan | null> {
    const venueId = facts.venueBusinessId;
    const typeId = facts.venueSetupTypeId ?? null;
    if (venueId === null || typeId === null) return null;
    if (facts.startsAt === null || facts.durationMin === null) return null;
    const rules = await this.units.laneRules(venueId, typeId);
    if (rules.bookingModel !== 'exclusive') return null;
    const units = (await this.units.unitsOf(venueId, typeId)).filter(
      (unit) => unit.status === 'active',
    );
    const slot = {
      start: facts.startsAt,
      end: new Date(facts.startsAt.getTime() + facts.durationMin * MS_PER_MINUTE),
    };
    return {
      venueId,
      typeId,
      slot,
      cellSlot: venueHoldSlot(slot, rules.turnaroundMinutes),
      rules,
      units,
      count: venueUnitsNeeded({
        requested: facts.unitsRequested ?? 1,
        partySize: facts.partySize,
        maxPerUnit: rules.maxPerUnit,
      }),
    };
  }

  private async entryView(row: VenueWaitlistRow, now: Date): Promise<VenueWaitlistEntry> {
    let position: number | null = null;
    if (row.status === 'waiting') {
      const line = venueWaitlistLine(await this.store.liveAt(row.businessId));
      const index = line.findIndex((entry) => entry.id === row.id);
      position = index === -1 ? null : index + 1;
    }
    // An offer past its deadline reads as lapsed before the pass writes it.
    const lapsed =
      row.status === 'offered' &&
      row.offerExpiresAt !== null &&
      row.offerExpiresAt.getTime() <= now.getTime();
    return {
      id: row.id,
      status: lapsed ? 'lapsed' : row.status,
      joinedAt: row.joinedAt.toISOString(),
      slotStart: row.slotStart.toISOString(),
      slotEnd: row.slotEnd.toISOString(),
      unitsRequested: row.unitsRequested,
      position,
      offerExpiresAt:
        lapsed || row.offerExpiresAt === null ? null : row.offerExpiresAt.toISOString(),
    };
  }

  private async organizerFacts(userId: string, eventId: string): Promise<EventBookingFacts> {
    const facts = await this.events.factsFor(eventId);
    if (facts?.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
    return facts;
  }
}

/** Does the event still ask for the slot it joined the line for, and is the slot ahead? */
function stillAsks(
  entry: VenueWaitlistRow,
  plan: WaitPlan,
  facts: EventBookingFacts,
  now: Date,
): boolean {
  if (facts.status === 'cancelled' || facts.status === 'archived') return false;
  return (
    plan.venueId === entry.businessId &&
    plan.typeId === entry.venueTypeId &&
    plan.slot.start.getTime() === entry.slotStart.getTime() &&
    plan.slot.end.getTime() === entry.slotEnd.getTime() &&
    entry.slotStart.getTime() > now.getTime()
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
