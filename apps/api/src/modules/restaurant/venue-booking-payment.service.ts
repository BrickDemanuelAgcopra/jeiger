/**
 * The organizer's prepayment for courts — TASK-241d (`EVT-22`; PRD §12 q1348,
 * ADR-180 §5; the owner's ruling 2026-11-22: "the organizer prepays the court").
 *
 * Where the venue prices the event's venue type per unit-hour
 * (`business_venue_types.unit_price_minor`) and `venue_facility_payment` is on,
 * the organizer pays units × hours × price before players are invited, and the
 * settlement (`CS-8`) then pays the organizer rather than the venue, so the
 * venue is paid once.
 *
 * - **It opens** when an instant hold is made (due when the hold lapses) or a
 *   priced request is accepted (due `venue.payment_due_hours` later), its terms
 *   fixed on the row then (`UNIQUE (booking_id)`).
 * - **It is paid** on-session through `VENUE_BOOKING_BILLING` (TASK-086b's
 *   arrangement: ledger row first, the intent, the outcome back as
 *   `venue.booking.payment.updated`), and `settle` re-reads the ledger row — the
 *   listener, the sweep and the organizer's own read all call it. A paid hold is
 *   confirmed at once.
 * - **It ends** void when its booking stops standing unpaid; refunded when a
 *   paid booking is withdrawn — in full when the venue cannot host it or the
 *   cancellation is before the offer's cut-off, otherwise not at all; and money
 *   that arrives for a booking no longer standing is refunded, never kept.
 * - **The venue is paid** after the slot ends, net of `commission_venue_booking`,
 *   through `PAYOUT_ACCOUNTS` (`business`), one transfer keyed on the payment.
 *
 * Send is refused while a payment is due (`EventPublishGuardRegistry`).
 *
 * TASK-243m: a league week's payment opens due at the week's charge instant and
 * is charged off-session (`chargeSaved`) by the league; it is never withdrawn
 * for being unpaid — a failed charge leaves that week unpaid, the week stands.
 */

import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  venueExtensionAmount,
  venueFacilityAmount,
  venuePricedUnits,
  venueFacilityRefundable,
  venueBookingReference,
  venuePromoDiscount,
  venueQuoteDue,
  venueQuoteRefundAmount,
  venueQuoteRefundPercent,
  type CurrencyCode,
  type VenueBookingPaymentStatus,
  type VenueCancellationPolicy,
  type VenueExtensionPayment,
  type VenueFacilityPayment,
  type VenuePaymentLine,
  type VenueSlotQuote,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { VenueOffersService } from '../business/venue/venue-offers.service.js';
import { VenueUnitsService } from '../business/venue/venue-units.service.js';
import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../commerce/connect/payout-accounts.port.js';
import { LEDGER, type LedgerPort } from '../commerce/ledger/ledger.port.js';
import {
  PAYEE_RECOVERIES,
  type PayeeRecoveriesPort,
} from '../commerce/recoveries/payee-recoveries.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../commerce/stripe/stripe.gateway.js';
import {
  VENUE_BOOKING_BILLING,
  VenueBookingBillingRejectedError,
  type VenueBookingBillingPort,
} from '../commerce/venue-billing/venue-booking-billing.port.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  EVENT_BOOKINGS,
  type EventBookingFacts,
  type EventBookingsPort,
} from '../event/bookings/event-bookings.port.js';
import { EventPublishGuardRegistry } from '../event/lifecycle/event-publish-guard.registry.js';
import { FlagsService } from '../flags/flags.service.js';
import { FEE_ENGINE, type FeeEnginePort } from '../monetization/fees/fee.port.js';
import type { VenueBookingRow } from './entities/venue-booking.entity.js';
import { VenueBookingPaymentRow } from './entities/venue-booking-payment.entity.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingExtrasService } from './venue-booking-extras.service.js';
import { VenueBookingPriceService, venuePriceIsDynamic } from './venue-booking-price.service.js';
import { VenueLeagueStore } from './venue-league.store.js';
import { VenuePromosService } from './venue-promos.service.js';
import { VenueQuoteStore } from './venue-quote.store.js';
import { VenueBookingService } from './venue-booking.service.js';
import { VenueBookingStore } from './venue-booking.store.js';
import { VenueManualPaymentService } from './venue-manual-payment.service.js';
import { VenueTeeService } from './venue-tee.service.js';

const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;

/** The organizer's card step failed for a reason the form words. */
export class VenuePaymentRejectedError extends Error {
  constructor(
    readonly reason: 'not_due' | 'payments_frozen' | 'not_configured' | 'manual_rail',
    message: string,
  ) {
    super(message);
    this.name = 'VenuePaymentRejectedError';
  }
}

@Injectable()
export class VenueBookingPaymentService implements OnModuleInit {
  private readonly logger = new Logger(VenueBookingPaymentService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly bookingsStore: VenueBookingStore,
    private readonly bookings: VenueBookingService,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    private readonly offers: VenueOffersService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    @Inject(VENUE_BOOKING_BILLING) private readonly billing: VenueBookingBillingPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Optional() private readonly publishGuards?: EventPublishGuardRegistry,
    @Optional() private readonly venueUnits?: VenueUnitsService,
    /** TASK-243c: a golf booking is priced per player. Absent in hand-built services. */
    @Optional() private readonly tee?: VenueTeeService,
    /** TASK-243d: extras taken with the booking are lines of its payment. */
    @Optional() private readonly extras?: VenueBookingExtrasService,
    /** TASK-243e: an accepted quote sets what is owed (its deposit) and what a cancellation refunds. */
    @Optional() private readonly quotes?: VenueQuoteStore,
    /** TASK-243m: a league week is due at its charge instant. */
    @Optional() private readonly leagues?: VenueLeagueStore,
    /**
     * TASK-243p: the price copied onto the booking when it was held, or copied
     * now by the same rule. Absent in hand-built services: units × hours × price.
     */
    @Optional() private readonly prices?: VenueBookingPriceService,
    /**
     * TASK-282 (`EVT-26`): a venue paid by QR and confirmed by the venue. Absent
     * in hand-built services: every payment is by card.
     */
    @Optional() private readonly manual?: VenueManualPaymentService,
    /** TASK-287: promo codes. Absent in hand-built services: nothing is discounted. */
    @Optional() private readonly promos?: VenuePromosService,
    /** TASK-340: a venue's debt for a lost charge. Absent in hand-built services: nothing is held back. */
    @Optional() @Inject(PAYEE_RECOVERIES) private readonly recoveries?: PayeeRecoveriesPort,
  ) {}

  /** Send waits for the court to be paid. */
  onModuleInit(): void {
    this.publishGuards?.register({
      name: 'venue_facility_payment',
      refusal: async (eventId) => {
        const due = await this.dueFor(eventId, new Date());
        return due === null
          ? null
          : {
              reason: 'facility_payment_due',
              field: 'venuePayment',
              message: 'Pay the venue for the courts before sending the invitations.',
            };
      },
    });
  }

  /*
   * ---------------------------------------------------------------- opening
   */

  /**
   * Open the payment a booking owes, when its offer is priced and the flag is
   * on. Idempotent on the booking. `dueAt`: the hold's deadline, or the request
   * path's `venue.payment_due_hours` after acceptance.
   */
  async openFor(
    booking: VenueBookingRow,
    facts: EventBookingFacts,
    dueAt: Date,
  ): Promise<VenueBookingPaymentRow | null> {
    if (!(await this.flags.isOn('venue_facility_payment'))) return null;
    // TASK-247b (q1412): a tournament's booking prices no court through an event.
    if (booking.eventId === null) return null;
    const typeId = facts.venueSetupTypeId ?? null;
    if (typeId === null || facts.organizerUserId === null) return null;
    // TASK-243m: a league's week is charged by the league, at its own instant.
    const leagueChargeAt = await this.leagues?.chargeAtFor(booking.eventId);
    if (leagueChargeAt != null) dueAt = leagueChargeAt;
    // TASK-243e: an accepted quote is the price — its deposit (or the whole) falls due.
    const quote = await this.quotes?.acceptedFor(booking.id);
    if (quote != null) {
      const due = venueQuoteDue(quote);
      const depositDue =
        quote.depositDueAt !== null && quote.depositDueAt.getTime() > Date.now()
          ? quote.depositDueAt
          : dueAt;
      return this.insertDue(booking, facts.organizerUserId, depositDue, {
        units: 1,
        durationMin: minutesOf(booking),
        unitPriceMinor: due,
        amount: due,
        currency: quote.currency,
        cancelCutoffHours: null,
      });
    }
    const base = await this.basePrice(booking, facts, typeId);
    // TASK-243d: extras taken with the booking add their lines to what is owed.
    const lines = (await this.extras?.linesFor(booking.id)) ?? [];
    const extrasAmount = lines.reduce((sum, line) => sum + line.amountMinor, 0);
    if (base === null) {
      // Extras sold beside an unpriced court are still paid for, in the venue's currency.
      const currency =
        extrasAmount === 0 ? null : await this.extras?.currencyFor(booking.businessId, typeId);
      if (currency == null) return null;
      return this.insertDue(booking, facts.organizerUserId, dueAt, {
        units: 1,
        durationMin: minutesOf(booking),
        unitPriceMinor: 0,
        amount: extrasAmount,
        currency,
        cancelCutoffHours: null,
      });
    }
    // TASK-287: a code copied onto the booking takes money off the courts (never the extras).
    const promo = (await this.promos?.forBooking(booking.id)) ?? null;
    const discount =
      promo === null ? 0 : (promo.discountMinor ?? venuePromoDiscount(base.amount, promo));
    if (promo !== null && promo.discountMinor === null) {
      await this.promos?.recordDiscount(booking.id, discount);
    }
    return this.insertDue(booking, facts.organizerUserId, dueAt, {
      ...base,
      amount: Math.max(0, base.amount - discount) + extrasAmount,
    });
  }

  /** What the courts or places alone cost, or `null` when the offer is not priced. */
  private async basePrice(
    booking: VenueBookingRow,
    facts: EventBookingFacts,
    typeId: string,
  ): Promise<{
    readonly units: number;
    readonly durationMin: number;
    readonly unitPriceMinor: number;
    readonly amount: number;
    readonly currency: string;
    readonly cancelCutoffHours: number | null;
    /** TASK-279 (q1497): copied onto the payment with the cut-off. */
    readonly cancellationPolicy?: VenueCancellationPolicy;
  } | null> {
    // TASK-243c: places at a tee time cost places × the round's price per player.
    const tee = await this.tee?.priceFor(booking, typeId);
    if (tee === null) return null;
    if (tee !== undefined) {
      return {
        units: tee.places,
        durationMin: minutesOf(booking),
        unitPriceMinor: tee.pricePerPlayerMinor,
        amount: tee.pricePerPlayerMinor * tee.places,
        currency: tee.currency,
        cancelCutoffHours: tee.cancelCutoffHours,
      };
    }
    const price = await this.offers.courtPrice(booking.businessId, typeId);
    if (price === undefined) return null;

    const unitIds = (await this.bookingsStore.unitIdsFor([booking.id])).get(booking.id) ?? [];
    /*
     * Priced by how much of the space the held units take: a half court over
     * two pickleball courts costs two courts (`venuePricedUnits`; prod walk,
     * 2026-11-22, it cost one).
     */
    const layout =
      unitIds.length === 0 || this.venueUnits === undefined
        ? []
        : await this.venueUnits.unitsOf(booking.businessId, typeId);
    const units = Math.max(
      1,
      unitIds.length === 0
        ? (facts.unitsRequested ?? 1)
        : layout.length === 0
          ? unitIds.length
          : venuePricedUnits(unitIds, layout),
    );
    const durationMin = minutesOf(booking);
    // TASK-243p: the booking's copied price is what it costs — never priced again.
    const dynamic = await this.dynamicPrice(booking, typeId, units);
    if (dynamic !== undefined) {
      return {
        ...dynamic,
        cancelCutoffHours: price.cancelCutoffHours,
        cancellationPolicy: price.cancellationPolicy,
      };
    }
    const amount = venueFacilityAmount({
      unitPriceMinor: price.unitPriceMinor,
      units,
      durationMin,
    });
    return {
      units,
      durationMin,
      unitPriceMinor: price.unitPriceMinor,
      amount,
      currency: price.currency,
      cancelCutoffHours: price.cancelCutoffHours,
      cancellationPolicy: price.cancellationPolicy,
    };
  }

  /**
   * TASK-243p: the booking's price by the one rule — its copy when it has one
   * (made at the hold or the acceptance), else copied now with no demand (a
   * booking taken before the flag, or by a venue without units). `undefined`
   * while `venue_dynamic_pricing` is off and nothing was copied.
   */
  private async dynamicPrice(
    booking: VenueBookingRow,
    typeId: string,
    units: number,
  ): Promise<
    | {
        readonly units: number;
        readonly durationMin: number;
        readonly unitPriceMinor: number;
        readonly amount: number;
        readonly currency: string;
      }
    | undefined
  > {
    if (this.prices === undefined) return undefined;
    let copied = await this.prices.copyOf(booking.id);
    if (copied === null) {
      const terms = await this.prices.termsFor(booking.businessId, typeId);
      if (terms === undefined) return undefined;
      const quote = this.prices.quote(
        terms,
        { start: booking.slotStart, end: booking.slotEnd },
        units,
        null,
        true,
      );
      await this.prices.copy(booking, terms, quote, null);
      copied = (await this.prices.copyOf(booking.id)) ?? {
        quote,
        baseMinor: terms.baseMinor,
        cancelCutoffHours: terms.cancelCutoffHours,
      };
    }
    const { quote } = copied;
    return {
      units: quote.units,
      durationMin: quote.durationMin,
      // The average per unit-hour where the price moved (an extension is priced at it, q1468).
      unitPriceMinor: venuePriceIsDynamic(copied)
        ? Math.round((quote.amountMinor * 60) / (quote.units * quote.durationMin))
        : copied.baseMinor,
      amount: quote.amountMinor,
      currency: quote.currency,
    };
  }

  /** TASK-243p: the copied price a payment's view explains, when it moved with time or demand. */
  private async dynamicOf(bookingId: string): Promise<VenueSlotQuote | null> {
    const copied = await this.prices?.copyOf(bookingId);
    return copied != null && venuePriceIsDynamic(copied) ? copied.quote : null;
  }

  /** Write the booking's due payment once (a redelivery finds the row it wrote). */
  private async insertDue(
    booking: VenueBookingRow,
    payerUserId: string,
    dueAt: Date,
    priced: {
      readonly units: number;
      readonly durationMin: number;
      readonly unitPriceMinor: number;
      readonly amount: number;
      readonly currency: string;
      readonly cancelCutoffHours: number | null;
      readonly cancellationPolicy?: VenueCancellationPolicy;
    },
  ): Promise<VenueBookingPaymentRow | null> {
    const { amount } = priced;
    if (amount <= 0 || booking.eventId === null) return null;
    // TASK-282 (q1495, q1496): the venue's rail; a QR payment carries no fee.
    const rail = (await this.manual?.railFor(booking.businessId)) ?? 'card';
    const fee =
      rail === 'manual_qr'
        ? { amount: 0, scheduleId: null }
        : await this.feeOf(amount, priced.currency);

    const repository = this.dataSource.getRepository(VenueBookingPaymentRow);
    await repository
      .createQueryBuilder()
      .insert()
      .values({
        bookingId: booking.id,
        eventId: booking.eventId,
        businessId: booking.businessId,
        payerUserId,
        status: 'due',
        units: priced.units,
        durationMin: priced.durationMin,
        unitPriceMinor: priced.unitPriceMinor,
        amountMinor: amount,
        feeMinor: Math.min(fee.amount, amount),
        feeScheduleId: fee.scheduleId,
        currency: priced.currency,
        cancelCutoffHours: priced.cancelCutoffHours,
        cancellationPolicy: priced.cancellationPolicy ?? 'cutoff',
        slotStart: booking.slotStart,
        slotEnd: booking.slotEnd,
        dueAt,
        rail,
      })
      .orIgnore()
      .execute();
    const row = await repository.findOne({ where: { bookingId: booking.id } });
    // TASK-282: the hold lasts long enough to pay the venue's QR and send the proof.
    if (row?.rail === 'manual_qr' && row.status === 'due' && row.proofSubmittedAt === null) {
      await this.manual?.stretchForPaying(booking, row, new Date());
    }
    return row;
  }

  /**
   * TASK-243o (`RST-6`; PRD §12 q1431): the booking was extended from
   * `fromMinutes` to `toMinutes`, now ending `newEnd` — inside the extension's
   * transaction, under the venue lock and the booking's row lock. The payment's
   * slot follows (so the venue is paid out after the real end); the extra time
   * is priced at the payment's fixed terms, added to a payment still due with no
   * card step in flight, and otherwise answered as owed beside it. A quote set
   * its own price, so an extension adds nothing to one.
   */
  async extendIn(
    booking: VenueBookingRow,
    fromMinutes: number,
    toMinutes: number,
    newEnd: Date,
    manager: EntityManager,
  ): Promise<{
    readonly payment: VenueExtensionPayment;
    readonly amountMinor: number | null;
    readonly currency: string | null;
  }> {
    const none = { payment: 'none' as const, amountMinor: null, currency: null };
    const repository = manager.getRepository(VenueBookingPaymentRow);
    const row = await repository
      .createQueryBuilder('payment')
      .setLock('pessimistic_write')
      .where('payment.booking_id = :bookingId', { bookingId: booking.id })
      .getOne();
    if (row === null) return none;
    if (row.paidOutAt === null) await repository.update({ id: row.id }, { slotEnd: newEnd });
    if (row.status !== 'due' && row.status !== 'paid') return none;
    if ((await this.quotes?.acceptedFor(booking.id)) != null) return none;
    const amount = venueExtensionAmount({
      unitPriceMinor: Number(row.unitPriceMinor),
      units: row.units,
      fromMinutes,
      toMinutes,
    });
    if (amount <= 0) return none;
    if (row.status === 'due' && row.transactionId === null) {
      const total = Number(row.amountMinor) + amount;
      const fee = await this.feeOf(total, row.currency);
      await repository.update(
        { id: row.id },
        {
          amountMinor: total,
          durationMin: toMinutes,
          feeMinor: Math.min(fee.amount, total),
          feeScheduleId: fee.scheduleId,
        },
      );
      return { payment: 'added', amountMinor: amount, currency: row.currency };
    }
    return { payment: 'owed', amountMinor: amount, currency: row.currency };
  }

  /** The request path: a priced booking the venue accepted owes its court within the window. */
  async onAccepted(booking: VenueBookingRow, now: Date = new Date()): Promise<void> {
    // TASK-247b (q1412): a tournament's booking owes no court payment through an event.
    if (booking.instant || booking.eventId === null) return;
    const facts = await this.events.factsFor(booking.eventId);
    if (facts === undefined) return;
    const hours = await this.config.get('venue.payment_due_hours');
    await this.openFor(booking, facts, new Date(now.getTime() + hours * MS_PER_HOUR));
  }

  /*
   * ------------------------------------------------- the organizer's card step
   */

  /** What the organizer owes for this event's courts, or `null`. */
  async forOrganizer(userId: string, eventId: string): Promise<VenueFacilityPayment | null> {
    await this.organizerFacts(userId, eventId);
    const row = await this.latestFor(eventId);
    if (row === null) return null;
    if (row.status === 'due' && row.transactionId !== null) {
      // Stripe first: a card it took is paid now, not when the webhook lands.
      try {
        await this.billing.reconcile(row.transactionId);
      } catch (error) {
        this.logger.warn(
          `court payment ${row.id}: Stripe could not be asked (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    }
    const settled =
      row.status === 'due' && row.transactionId !== null
        ? await this.settle(row.transactionId)
        : row;
    return this.withManual(
      settled ?? row,
      view(
        settled ?? row,
        null,
        await this.perPlayer(row.bookingId),
        await this.linesOf(row.bookingId),
        await this.quoteTotalOf(row.bookingId),
        await this.dynamicOf(row.bookingId),
      ),
    );
  }

  /** TASK-282: a QR payment's view carries the venue's QR and the proof sent. */
  private async withManual(
    row: VenueBookingPaymentRow,
    payment: VenueFacilityPayment,
  ): Promise<VenueFacilityPayment> {
    // TASK-287/288: the code that took money off, and the reference both sides quote.
    const promo = (await this.promos?.forBooking(row.bookingId)) ?? null;
    const desk: VenueFacilityPayment = {
      ...payment,
      reference: venueBookingReference(row.bookingId),
      ...(promo === null
        ? {}
        : { promo: { code: promo.code, discountMinor: promo.discountMinor ?? 0 } }),
    };
    if (row.rail !== 'manual_qr' || this.manual === undefined) return desk;
    return { ...desk, manual: await this.manual.organizerView(row) };
  }

  /** TASK-243e: what the accepted quote comes to, when the payment is one's deposit. */
  private async quoteTotalOf(bookingId: string): Promise<number | null> {
    return (await this.quotes?.acceptedFor(bookingId))?.totalMinor ?? null;
  }

  /** TASK-243d: the extras' lines of a booking's payment. */
  private async linesOf(bookingId: string): Promise<VenuePaymentLine[]> {
    return (await this.extras?.linesFor(bookingId)) ?? [];
  }

  /** TASK-243c: a booking holding tee-time places was priced per player. */
  private async perPlayer(bookingId: string): Promise<boolean> {
    return (await this.tee?.holdsPlaces(bookingId)) ?? false;
  }

  /** Start (or resume) the card step for a due payment. */
  async checkout(
    userId: string,
    eventId: string,
    now: Date = new Date(),
  ): Promise<VenueFacilityPayment> {
    const facts = await this.organizerFacts(userId, eventId);
    const row = await this.latestFor(eventId);
    if (row === null || row.status !== 'due' || row.dueAt.getTime() <= now.getTime()) {
      throw new VenuePaymentRejectedError(
        'not_due',
        'Nothing is owed to the venue for this event.',
      );
    }
    // TASK-282: a venue paid by QR takes no card; the organizer sends the proof instead.
    if (row.rail === 'manual_qr') {
      throw new VenuePaymentRejectedError(
        'manual_rail',
        'This venue is paid by scanning its QR code, then sending the proof.',
      );
    }
    try {
      const result = await this.billing.checkout({
        payerUserId: userId,
        amount: Number(row.amountMinor),
        feeAmount: Number(row.feeMinor),
        feeScheduleId: row.feeScheduleId,
        currency: row.currency as CurrencyCode,
        region: null,
        reference: row.id,
        eventId: facts.eventId,
        idempotencyKey: `venue-booking-payment:${row.id}`,
      });
      await this.dataSource
        .getRepository(VenueBookingPaymentRow)
        .update({ id: row.id, status: 'due' }, { transactionId: result.transactionId });
      row.transactionId = result.transactionId;
      const settled = result.status === 'succeeded' ? await this.settle(result.transactionId) : row;
      return view(
        settled ?? row,
        result.clientSecret,
        await this.perPlayer(row.bookingId),
        await this.linesOf(row.bookingId),
        await this.quoteTotalOf(row.bookingId),
        await this.dynamicOf(row.bookingId),
      );
    } catch (error) {
      if (error instanceof VenueBookingBillingRejectedError) {
        throw new VenuePaymentRejectedError(
          error.reason === 'payments_frozen' ? 'payments_frozen' : 'not_configured',
          error.message,
        );
      }
      throw error;
    }
  }

  /*
   * ------------------------------------------------------------- settlement
   */

  /**
   * Re-read the charge and apply it: a succeeded charge pays a due payment (and
   * confirms its hold); one that arrives for a payment no longer due is
   * refunded. Idempotent; the listener, the sweep and every read call it.
   */
  async settle(
    transactionId: string,
    now: Date = new Date(),
  ): Promise<VenueBookingPaymentRow | null> {
    const transaction = await this.ledger.findById(transactionId);
    if (transaction === null) return null;
    const outcome = await this.dataSource.transaction(async (manager) => {
      const row = await this.lockByTransaction(transactionId, manager);
      if (row === null) return null;
      if (transaction.status !== 'succeeded') return { row, paidNow: false, orphan: false };
      if (row.status === 'due') {
        const booking = await this.bookingsStore.findById(row.bookingId, manager);
        const standing =
          booking !== null && (booking.status === 'accepted' || booking.status === 'held');
        if (!standing) return { row, paidNow: false, orphan: true };
        await manager
          .getRepository(VenueBookingPaymentRow)
          .update({ id: row.id }, { status: 'paid', paidAt: now });
        return {
          row: Object.assign(row, { status: 'paid' as const, paidAt: now }),
          paidNow: true,
          orphan: false,
        };
      }
      return { row, paidNow: false, orphan: row.status === 'void' };
    });
    if (outcome === null) return null;

    if (outcome.orphan) {
      // Money for a booking that no longer stands: given back, never kept.
      await this.refund(outcome.row, 'the booking no longer stands');
      return outcome.row;
    }
    if (outcome.paidNow) {
      const booking = await this.bookingsStore.findById(outcome.row.bookingId);
      if (booking?.status === 'held' && booking.eventId !== null) {
        const facts = await this.events.factsFor(booking.eventId);
        if (facts !== undefined) {
          const confirmed = await this.bookings.confirmHold(booking, facts, now);
          if (confirmed === null) {
            // The hold lapsed between the card and the commit: refund it.
            await this.refund(outcome.row, 'the hold lapsed before the payment settled');
          }
        }
      }
    }
    return outcome.row;
  }

  /**
   * A booking stopped standing (`venue.booking.updated`): a due payment is void;
   * a paid one is refunded when the venue cannot host it, or when the organizer
   * withdrew before the offer's cut-off.
   */
  async onBookingEnded(bookingId: string, status: string, now: Date = new Date()): Promise<void> {
    const row = await this.dataSource
      .getRepository(VenueBookingPaymentRow)
      .findOne({ where: { bookingId } });
    if (row === null) return;
    if (row.status === 'due') {
      await this.dataSource
        .getRepository(VenueBookingPaymentRow)
        .update({ id: row.id, status: 'due' }, { status: 'void' });
      return;
    }
    if (row.status !== 'paid') return;
    const venueSide = status === 'declined';
    // TASK-243e: a quoted booking the organizer withdraws gets its schedule's share back.
    const quote = venueSide ? null : await this.quotes?.acceptedFor(bookingId);
    if (quote != null) {
      const percent = venueQuoteRefundPercent(quote.cancellation, row.slotStart, now);
      const amount = venueQuoteRefundAmount(Number(row.amountMinor), percent);
      if (amount > 0) {
        await this.refund(
          row,
          `withdrawn: ${String(percent)}% back by the quote's schedule`,
          amount,
        );
      }
      return;
    }
    if (
      venueSide ||
      venueFacilityRefundable(
        row.cancelCutoffHours,
        row.slotStart,
        now,
        row.cancellationPolicy ?? 'cutoff',
      )
    ) {
      await this.refund(
        row,
        venueSide ? 'the venue could not host it' : 'withdrawn before the cut-off',
      );
    }
  }

  /*
   * ------------------------------------------------------------------ sweep
   */

  /**
   * Bookkeeping: settle charges whose envelope was lost, withdraw accepted
   * bookings left unpaid past their due instant, void lapsed holds' payments,
   * and pay venues whose slots have ended. Returns how many rows it moved.
   */
  async sweep(now: Date, limit: number): Promise<number> {
    let moved = 0;
    const repository = this.dataSource.getRepository(VenueBookingPaymentRow);
    const pending = await repository
      .createQueryBuilder('p')
      .where(`p.status = 'due' AND p.transaction_id IS NOT NULL`)
      .limit(limit)
      .getMany();
    for (const row of pending) {
      /*
       * Stripe first, before the overdue pass below voids anything: a card it
       * took whose webhook never arrived must be paid (or refunded, when the
       * booking has gone), never voided with the money kept.
       */
      try {
        // oxlint-disable-next-line no-await-in-loop -- one Stripe read per open charge
        await this.billing.reconcile(row.transactionId ?? '');
      } catch (error) {
        this.logger.warn(
          `court payment ${row.id}: Stripe could not be asked (${error instanceof Error ? error.message : String(error)})`,
        );
      }
      // oxlint-disable-next-line no-await-in-loop -- one ledger read per open charge
      await this.settle(row.transactionId ?? '', now);
      moved += 1;
    }

    const overdue = await repository
      .createQueryBuilder('p')
      .where(`p.status = 'due' AND p.due_at <= :now`, { now })
      // TASK-243m: a league week left unpaid stands; it is never withdrawn for it.
      .andWhere(`NOT EXISTS (SELECT 1 FROM venue_league_weeks w WHERE w.booking_id = p.booking_id)`)
      .limit(limit)
      .getMany();
    for (const row of overdue) {
      // oxlint-disable-next-line no-await-in-loop -- one booking per overdue payment
      const booking = await this.bookingsStore.findById(row.bookingId);
      if (booking?.status === 'accepted' && booking.eventId !== null) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await this.bookings.cancelForEvent(booking.eventId, 'the courts were not paid for', null);
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      const voided = await repository.update({ id: row.id, status: 'due' }, { status: 'void' });
      // TASK-282: a QR proof the venue never answered lapsed with it; the organizer is told.
      // oxlint-disable-next-line no-await-in-loop -- one notice per lapsed proof
      if ((voided.affected ?? 0) > 0) await this.manual?.lapsed(row);
      moved += 1;
    }

    const payable = await repository
      .createQueryBuilder('p')
      .where(`p.status = 'paid' AND p.paid_out_at IS NULL AND p.slot_end <= :now`, { now })
      // TASK-282: a QR payment went to the venue directly; JEIGER pays nothing out.
      .andWhere(`p.rail = 'card'`)
      .limit(limit)
      .getMany();
    for (const row of payable) {
      // oxlint-disable-next-line no-await-in-loop -- one transfer per venue payment
      if (await this.payout(row, now)) moved += 1;
    }
    return moved;
  }

  /**
   * TASK-243m: one off-session attempt at a booking's due payment on the payer's
   * saved card (a league week). `idempotencyKey` is unique per attempt. Answers
   * what happened: `nothing_due` when the payment is not (or no longer) due,
   * otherwise the charge's outcome — a success is settled at once.
   */
  async chargeSaved(
    bookingId: string,
    idempotencyKey: string,
    now: Date = new Date(),
  ): Promise<
    | { readonly status: 'nothing_due' }
    | {
        readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
        readonly transactionId: string | null;
        readonly code: string | null;
      }
  > {
    const repository = this.dataSource.getRepository(VenueBookingPaymentRow);
    const row = await repository.findOne({ where: { bookingId } });
    if (row?.status !== 'due' || row.payerUserId === null) return { status: 'nothing_due' };
    const outcome = await this.billing.chargeSaved({
      payerUserId: row.payerUserId,
      amount: Number(row.amountMinor),
      feeAmount: Number(row.feeMinor),
      feeScheduleId: row.feeScheduleId,
      currency: row.currency as CurrencyCode,
      region: null,
      reference: row.id,
      eventId: row.eventId,
      idempotencyKey,
    });
    if (outcome.transactionId !== null) {
      await repository.update(
        { id: row.id, status: 'due' },
        { transactionId: outcome.transactionId },
      );
      if (outcome.status === 'succeeded') await this.settle(outcome.transactionId, now);
    }
    return {
      status: outcome.status,
      transactionId: outcome.transactionId,
      code: outcome.code ?? null,
    };
  }

  /** Is a court payment still owed for this event's standing booking? */
  async dueFor(eventId: string, now: Date): Promise<VenueBookingPaymentRow | null> {
    const row = await this.latestFor(eventId);
    if (row?.status !== 'due' || row.dueAt.getTime() <= now.getTime()) return null;
    const booking = await this.bookingsStore.findById(row.bookingId);
    return booking?.status === 'held' || booking?.status === 'accepted' ? row : null;
  }

  /** `VENUE_BOOKING_FACTS.prepaid`: the court was paid, so the settlement pays the organizer. */
  /** What the courts cost for this booking, owed or paid; `null` when nothing is. */
  async courtCharge(
    bookingId: string,
  ): Promise<{ readonly amountMinor: number; readonly currency: string } | null> {
    const row = await this.dataSource
      .getRepository(VenueBookingPaymentRow)
      .findOne({ where: { bookingId } });
    if (row === null || (row.status !== 'due' && row.status !== 'paid')) return null;
    return { amountMinor: Number(row.amountMinor), currency: row.currency };
  }

  async prepaid(bookingId: string): Promise<boolean> {
    const row = await this.dataSource
      .getRepository(VenueBookingPaymentRow)
      .findOne({ where: { bookingId } });
    return row?.status === 'paid';
  }

  /*
   * ---------------------------------------------------------------- private
   */

  private async payout(row: VenueBookingPaymentRow, now: Date): Promise<boolean> {
    const account = await this.payouts.payableAccount('business', row.businessId);
    if (account === null) return false;
    const net = Number(row.amountMinor) - Number(row.feeMinor);
    let transactionId = row.payoutTransactionId;
    if (transactionId === null) {
      const recorded = await this.ledger.record({
        type: 'payout',
        payerId: null,
        payeeId: row.businessId,
        eventId: row.eventId,
        amount: Number(row.amountMinor),
        feeAmount: Number(row.feeMinor),
        taxAmount: 0,
        currency: row.currency as CurrencyCode,
        stream: 'commission_venue_booking',
        surface: 'system',
        provider: 'stripe',
        status: 'pending',
        ...(row.feeScheduleId === null ? {} : { feeScheduleId: row.feeScheduleId }),
        metadata: { kind: 'venue_booking_payout', venue_booking_payment_id: row.id },
      });
      transactionId = recorded.id;
      await this.dataSource
        .getRepository(VenueBookingPaymentRow)
        .update({ id: row.id }, { payoutTransactionId: transactionId });
    }
    try {
      // TASK-340 · what this venue still owes for an earlier lost charge is held back
      // from what it is sent now. Decided once per payout, so a retry sends the same.
      const held = Math.min(
        net,
        (await this.recoveries?.deductFor(row.businessId, row.currency, net, transactionId)) ?? 0,
      );
      if (held > 0 && held >= net) {
        // The debt took all of it: nothing to transfer.
        await this.ledger.advance(transactionId, 'succeeded');
      } else {
        const transfer = await this.stripe.createTransfer({
          destination: account.stripeAccountId,
          amount: net - held,
          currency: row.currency,
          transferGroup: `venue-booking:${row.bookingId}`,
          idempotencyKey: `venue-booking-payout:${row.id}`,
          metadata: {
            jeiger_venue_booking_payment_id: row.id,
            jeiger_transaction_id: transactionId,
          },
        });
        await this.ledger.advance(transactionId, 'succeeded', transfer.id);
      }
    } catch (error) {
      this.logger.error(
        `venue payout for ${row.id} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
    await this.dataSource
      .getRepository(VenueBookingPaymentRow)
      .update({ id: row.id }, { paidOutAt: now });
    // TASK-340 · this payout paid one charge, all of it: said once, so a dispute lost on
    // that charge later can be taken back from this transfer. Never throws.
    if (row.transactionId !== null && net > 0) {
      await this.recoveries?.recordPaid(transactionId, [
        { chargeTransactionId: row.transactionId, paidMinor: net },
      ]);
    }
    return true;
  }

  private async refund(
    row: VenueBookingPaymentRow,
    why: string,
    amount: number = Number(row.amountMinor),
  ): Promise<void> {
    if (row.transactionId === null || row.refundTransactionId !== null) return;
    try {
      const outcome = await this.billing.refund(row.transactionId, amount, null);
      await this.dataSource.getRepository(VenueBookingPaymentRow).update(
        { id: row.id },
        {
          status: 'refunded',
          refundTransactionId: outcome.refundTransactionId,
          paidAt: row.paidAt ?? new Date(),
        },
      );
      this.logger.log(`venue payment ${row.id} refunded: ${why}`);
    } catch (error) {
      this.logger.error(
        `venue payment ${row.id} could not be refunded (${why}): ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  private async feeOf(
    amount: number,
    currency: string,
  ): Promise<{ readonly amount: number; readonly scheduleId: string | null }> {
    try {
      const resolved = await this.fees.resolveFee(
        { stream: 'commission_venue_booking' },
        amount,
        currency,
      );
      return { amount: resolved.feeAmount, scheduleId: resolved.row?.id ?? null };
    } catch {
      // A fee priced in another currency is recorded as none, never guessed.
      return { amount: 0, scheduleId: null };
    }
  }

  private async organizerFacts(userId: string, eventId: string): Promise<EventBookingFacts> {
    const facts = await this.events.factsFor(eventId);
    if (facts?.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
    return facts;
  }

  private latestFor(eventId: string): Promise<VenueBookingPaymentRow | null> {
    return this.dataSource
      .getRepository(VenueBookingPaymentRow)
      .findOne({ where: { eventId }, order: { createdAt: 'DESC' } });
  }

  private async lockByTransaction(
    transactionId: string,
    manager: EntityManager,
  ): Promise<VenueBookingPaymentRow | null> {
    return manager
      .getRepository(VenueBookingPaymentRow)
      .createQueryBuilder('p')
      .setLock('pessimistic_write')
      .where('p.transaction_id = :transactionId', { transactionId })
      .getOne();
  }
}

/** A booking's slot in whole minutes, at least one. */
function minutesOf(booking: VenueBookingRow): number {
  return Math.max(
    1,
    Math.round((booking.slotEnd.getTime() - booking.slotStart.getTime()) / MS_PER_MINUTE),
  );
}

function view(
  row: VenueBookingPaymentRow,
  clientSecret: string | null,
  perPlayer = false,
  lines: readonly VenuePaymentLine[] = [],
  quoteTotalMinor: number | null = null,
  dynamic: VenueSlotQuote | null = null,
): VenueFacilityPayment {
  return {
    ...(perPlayer ? { basis: 'player' as const } : {}),
    ...(dynamic === null || perPlayer || quoteTotalMinor !== null
      ? {}
      : { basis: 'dynamic' as const, price: dynamic }),
    ...(quoteTotalMinor === null ? {} : { basis: 'quote' as const, quoteTotalMinor }),
    ...(lines.length === 0 ? {} : { lines: [...lines] }),
    id: row.id,
    bookingId: row.bookingId,
    status: row.status as VenueBookingPaymentStatus,
    amountMinor: Number(row.amountMinor),
    currency: row.currency,
    units: row.units,
    durationMin: row.durationMin,
    unitPriceMinor: Number(row.unitPriceMinor),
    dueAt: row.dueAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    clientSecret,
    cancellationPolicy: row.cancellationPolicy ?? 'cutoff',
    cancelCutoffHours: row.cancelCutoffHours,
    rail: row.rail ?? 'card',
  };
}
