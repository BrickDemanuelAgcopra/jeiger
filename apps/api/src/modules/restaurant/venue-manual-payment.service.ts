/**
 * Paying a venue by QR, confirmed by the venue — TASK-282 (`EVT-26`, `BIZ-11`;
 * PRD §12 q1494–q1496, PDD §8.5d).
 *
 * - **The rail follows the venue** (q1496): `manual_qr` when
 *   `venue_manual_payment` is on, the listing's country is in
 *   `venue.manual_payment_countries` and the venue keeps an active payment
 *   profile with a QR image; otherwise the card, as before. The organizer's IP
 *   never decides it.
 * - **While the organizer pays**, the hold is stretched to
 *   `venue.manual_payment_minutes`; once proof is sent, to `confirm_by` =
 *   `venue.manual_confirm_hours` later or the slot's start, whichever is first.
 * - **Proof** is the reference (unique across JEIGER, compared without case or
 *   spacing), the exact amount and a receipt photo the payer attached to the
 *   payment (`venue_payment` media). It is never proof alone: the venue's team
 *   is told to check its own wallet or bank history.
 * - **The venue answers once**: received → the payment is paid and the hold
 *   confirmed; not received → the booking is withdrawn and the payment void.
 *   Unanswered, the payment sweep voids it with the hold and the organizer is
 *   told it lapsed.
 *
 * JEIGER holds no money and charges no fee on this rail (owner, q1495): no
 * ledger row, no Stripe call, no payout.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  venueManualConfirmBy,
  venueProofReferenceKey,
  type FieldError,
  type VenueBookingPaymentForVenue,
  type VenueManualPaymentView,
  type VenuePaymentProfile,
  type VenuePaymentProfileWrite,
  type VenuePaymentProofWrite,
  type VenuePaymentRail,
  type VenueProofOutcome,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { VenueService } from '../business/venue/venue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { MEDIA_EVIDENCE, type MediaEvidencePort } from '../content/media/media-evidence.port.js';
import { EVENT_BOOKINGS, type EventBookingsPort } from '../event/bookings/event-bookings.port.js';
import { FlagsService } from '../flags/flags.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import {
  BUSINESS_THREADS,
  type BusinessThreadsPort,
} from '../social/inbox/business-threads.port.js';
import type { VenueBookingRow } from './entities/venue-booking.entity.js';
import { VenueBookingPaymentRow } from './entities/venue-booking-payment.entity.js';
import { VenuePaymentProfileRow } from './entities/venue-payment-profile.entity.js';
import { VenueBookingRejectedError } from './venue-booking-errors.js';
import { VenueBookingService } from './venue-booking.service.js';
import { VenueBookingStore } from './venue-booking.store.js';

const MS_PER_MINUTE = 60_000;
const UNIQUE_VIOLATION = '23505';

/** A proof or a decision refused for a reason the form words. */
export class VenueManualPaymentRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_due'
      | 'not_manual'
      | 'proof_sent'
      | 'no_proof'
      | 'decided'
      | 'reference_used'
      | 'amount_mismatch'
      | 'receipt_invalid'
      | 'qr_invalid',
    message: string,
    readonly fieldErrors: readonly FieldError[] = [],
  ) {
    super(message);
    this.name = 'VenueManualPaymentRejectedError';
  }
}

@Injectable()
export class VenueManualPaymentService {
  private readonly logger = new Logger(VenueManualPaymentService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly venues: VenueService,
    private readonly store: VenueBookingStore,
    private readonly bookings: VenueBookingService,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    @Inject(MEDIA_EVIDENCE) private readonly media: MediaEvidencePort,
    @Inject(BUSINESS_THREADS) private readonly threads: BusinessThreadsPort,
    private readonly notifications: NotificationsService,
  ) {}

  /*
   * ---------------------------------------------------------------- the rail
   */

  /** How a booking at this venue is paid now (q1496: the venue's country, never the organizer's IP). */
  async railFor(businessId: string): Promise<VenuePaymentRail> {
    if (!(await this.flags.isOn('venue_manual_payment'))) return 'card';
    const [country, countries, profile] = await Promise.all([
      this.venues.countryOf(businessId),
      this.config.get('venue.manual_payment_countries'),
      this.profileRow(businessId),
    ]);
    if (country === null || !countries.includes(country)) return 'card';
    return profile?.active === true && profile.qrMediaId !== null ? 'manual_qr' : 'card';
  }

  /**
   * A manual payment just opened: give a hold time to pay (never shorter than
   * it already had) and make the payment due with it. Answers the new deadline.
   */
  async stretchForPaying(
    booking: VenueBookingRow,
    row: VenueBookingPaymentRow,
    now: Date,
  ): Promise<void> {
    if (booking.status !== 'held' || booking.holdExpiresAt === null) return;
    const minutes = await this.config.get('venue.manual_payment_minutes');
    const until = new Date(
      Math.max(booking.holdExpiresAt.getTime(), now.getTime() + minutes * MS_PER_MINUTE),
    );
    if (!(await this.store.extendHold(booking.id, until))) return;
    await this.dataSource
      .getRepository(VenueBookingPaymentRow)
      .update({ id: row.id, status: 'due' }, { dueAt: until });
    row.dueAt = until;
  }

  /*
   * ------------------------------------------------------- the venue's profile
   */

  async profile(businessId: string): Promise<VenuePaymentProfile> {
    const row = await this.profileRow(businessId);
    const urls =
      row?.qrMediaId == null
        ? new Map<string, string>()
        : await this.media.reviewUrls([row.qrMediaId]);
    return {
      active: row?.active ?? false,
      qrMediaId: row?.qrMediaId ?? null,
      qrUrl: row?.qrMediaId == null ? null : (urls.get(row.qrMediaId) ?? null),
      accountName: row?.accountName ?? '',
      wallet: row?.wallet ?? 'gcash',
      instructions: row?.instructions ?? null,
      inUse: (await this.railFor(businessId)) === 'manual_qr',
    };
  }

  async putProfile(
    businessId: string,
    write: VenuePaymentProfileWrite,
    actorId: string,
  ): Promise<VenuePaymentProfile> {
    if (write.qrMediaId !== null) {
      const facts = await this.media.describe(write.qrMediaId);
      if (
        facts?.ownerType !== 'venue_payment' ||
        facts.ownerId !== businessId ||
        facts.kind !== 'image' ||
        facts.status === 'rejected'
      ) {
        throw new VenueManualPaymentRejectedError('qr_invalid', 'Upload the QR code again.', [
          { path: 'qrMediaId', code: 'invalid', message: 'Upload the QR code again.' },
        ]);
      }
    }
    await this.dataSource.getRepository(VenuePaymentProfileRow).upsert(
      {
        businessId,
        active: write.active,
        qrMediaId: write.qrMediaId,
        accountName: write.accountName,
        wallet: write.wallet,
        instructions: write.instructions === '' ? null : write.instructions,
        updatedBy: actorId,
      },
      ['businessId'],
    );
    return this.profile(businessId);
  }

  /*
   * ---------------------------------------------------- the organizer's proof
   */

  /** The manual rail's part of the organizer's view of a payment. */
  async organizerView(row: VenueBookingPaymentRow): Promise<VenueManualPaymentView> {
    const profile = await this.profileRow(row.businessId);
    const ids = [profile?.qrMediaId ?? null, row.proofMediaId].filter(
      (id): id is string => id !== null,
    );
    const urls = ids.length === 0 ? new Map<string, string>() : await this.media.reviewUrls(ids);
    return {
      qrUrl: profile?.qrMediaId == null ? null : (urls.get(profile.qrMediaId) ?? null),
      accountName: profile?.accountName ?? '',
      wallet: profile?.wallet ?? 'qrph',
      instructions: profile?.instructions ?? null,
      proof: proofOf(row, urls),
      confirmBy: row.confirmBy?.toISOString() ?? null,
      outcome: row.proofOutcome,
    };
  }

  /** The organizer sends what they paid. Once per payment. */
  async submitProof(
    userId: string,
    eventId: string,
    write: VenuePaymentProofWrite,
    now: Date = new Date(),
  ): Promise<void> {
    const facts = await this.events.factsFor(eventId);
    if (facts?.organizerUserId !== userId) {
      throw new VenueBookingRejectedError('not_found', 'No such event.');
    }
    const latest = await this.dataSource
      .getRepository(VenueBookingPaymentRow)
      .findOne({ where: { eventId }, order: { createdAt: 'DESC' } });
    if (latest === null || latest.status !== 'due' || latest.dueAt.getTime() <= now.getTime()) {
      throw new VenueManualPaymentRejectedError('not_due', 'Nothing is owed to the venue now.');
    }
    if (latest.rail !== 'manual_qr') {
      throw new VenueManualPaymentRejectedError('not_manual', 'This venue is paid by card.');
    }
    if (write.amountMinor !== Number(latest.amountMinor)) {
      throw new VenueManualPaymentRejectedError('amount_mismatch', 'Send the exact amount owed.', [
        { path: 'amountMinor', code: 'mismatch', message: 'Send the exact amount owed.' },
      ]);
    }
    const receipt = await this.media.describe(write.receiptMediaId);
    if (
      receipt?.ownerType !== 'venue_payment' ||
      receipt.ownerId !== latest.id ||
      receipt.kind !== 'image' ||
      receipt.status === 'rejected'
    ) {
      throw new VenueManualPaymentRejectedError('receipt_invalid', 'Attach the receipt again.', [
        { path: 'receiptMediaId', code: 'invalid', message: 'Attach the receipt again.' },
      ]);
    }
    const hours = await this.config.get('venue.manual_confirm_hours');
    const confirmBy = venueManualConfirmBy(now, hours, latest.slotStart);
    const key = venueProofReferenceKey(write.reference);

    try {
      await this.dataSource.transaction(async (manager) => {
        const row = await manager
          .getRepository(VenueBookingPaymentRow)
          .createQueryBuilder('p')
          .setLock('pessimistic_write')
          .where('p.id = :id', { id: latest.id })
          .getOne();
        if (row?.status !== 'due' || row.dueAt.getTime() <= now.getTime()) {
          throw new VenueManualPaymentRejectedError('not_due', 'Nothing is owed to the venue now.');
        }
        if (row.proofSubmittedAt !== null) {
          throw new VenueManualPaymentRejectedError('proof_sent', 'The proof was already sent.');
        }
        await manager.getRepository(VenueBookingPaymentRow).update(
          { id: row.id },
          {
            proofReference: write.reference.trim(),
            proofReferenceKey: key,
            proofAmountMinor: write.amountMinor,
            proofMediaId: write.receiptMediaId,
            proofSubmittedAt: now,
            confirmBy,
            dueAt: confirmBy,
          },
        );
        await this.store.extendHold(row.bookingId, confirmBy, manager);
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === UNIQUE_VIOLATION) {
        throw new VenueManualPaymentRejectedError(
          'reference_used',
          'That reference number was already sent for another booking.',
          [
            {
              path: 'reference',
              code: 'used',
              message: 'That reference number was already sent for another booking.',
            },
          ],
        );
      }
      throw error;
    }

    await this.tellVenue(latest, write, confirmBy, facts.title ?? 'an event');
  }

  /*
   * -------------------------------------------------------- the venue's answer
   */

  /** What the venue's booking page shows of a booking's payment; `null` when it has none. */
  async forVenue(
    businessId: string,
    bookingId: string,
  ): Promise<VenueBookingPaymentForVenue | null> {
    const row = await this.dataSource
      .getRepository(VenueBookingPaymentRow)
      .findOne({ where: { bookingId, businessId } });
    if (row === null) return null;
    const urls =
      row.proofMediaId === null
        ? new Map<string, string>()
        : await this.media.reviewUrls([row.proofMediaId]);
    return {
      rail: row.rail,
      status: row.status,
      amountMinor: Number(row.amountMinor),
      currency: row.currency,
      dueAt: row.dueAt.toISOString(),
      proof: proofOf(row, urls),
      confirmBy: row.confirmBy?.toISOString() ?? null,
      outcome: row.proofOutcome,
      decidedAt: row.proofDecidedAt?.toISOString() ?? null,
    };
  }

  /** The venue's one answer to a proof: received (paid, the hold confirmed) or not. */
  async decide(
    businessId: string,
    bookingId: string,
    outcome: VenueProofOutcome,
    actorId: string,
    now: Date = new Date(),
  ): Promise<VenueBookingPaymentForVenue> {
    const decided = await this.dataSource.transaction(async (manager) => {
      const row = await manager
        .getRepository(VenueBookingPaymentRow)
        .createQueryBuilder('p')
        .setLock('pessimistic_write')
        .where('p.booking_id = :bookingId AND p.business_id = :businessId', {
          bookingId,
          businessId,
        })
        .getOne();
      if (row === null) throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
      if (row.rail !== 'manual_qr') {
        throw new VenueManualPaymentRejectedError('not_manual', 'This booking is paid by card.');
      }
      if (row.proofSubmittedAt === null) {
        throw new VenueManualPaymentRejectedError('no_proof', 'No payment proof was sent yet.');
      }
      if (row.proofOutcome !== null || row.status !== 'due') {
        throw new VenueManualPaymentRejectedError('decided', 'This payment was already answered.');
      }
      const patch = {
        proofOutcome: outcome,
        proofDecidedAt: now,
        proofDecidedBy: actorId,
        status: outcome === 'received' ? ('paid' as const) : ('void' as const),
        paidAt: outcome === 'received' ? now : null,
      };
      await manager.getRepository(VenueBookingPaymentRow).update({ id: row.id }, patch);
      return Object.assign(row, patch);
    });

    const booking = await this.store.findById(bookingId);
    const facts =
      decided.eventId === null ? undefined : await this.events.factsFor(decided.eventId);
    if (outcome === 'received') {
      if (booking?.status === 'held' && facts !== undefined) {
        const confirmed = await this.bookings.confirmHold(booking, facts, now);
        if (confirmed === null) {
          this.logger.warn(
            `manual payment ${decided.id} was confirmed after its hold lapsed; the venue keeps the booking to arrange`,
          );
        }
      }
    } else if (decided.eventId !== null) {
      await this.bookings.cancelForEvent(
        decided.eventId,
        'the venue did not receive the payment',
        actorId,
      );
    }
    await this.tellOrganizer(decided, outcome === 'received' ? 'received' : 'not_received');
    const view = await this.forVenue(businessId, bookingId);
    if (view === null) throw new VenueBookingRejectedError('not_found', 'No such venue booking.');
    return view;
  }

  /** The payment sweep voided an unanswered proof: the organizer is told it lapsed. */
  async lapsed(row: VenueBookingPaymentRow): Promise<void> {
    if (row.rail !== 'manual_qr' || row.proofSubmittedAt === null || row.proofOutcome !== null) {
      return;
    }
    await this.tellOrganizer(row, 'lapsed');
  }

  /*
   * ---------------------------------------------------------------- private
   */

  private profileRow(businessId: string): Promise<VenuePaymentProfileRow | null> {
    return this.dataSource.getRepository(VenuePaymentProfileRow).findOne({ where: { businessId } });
  }

  private async tellVenue(
    row: VenueBookingPaymentRow,
    write: VenuePaymentProofWrite,
    confirmBy: Date,
    eventTitle: string,
  ): Promise<void> {
    try {
      const [team, venue] = await Promise.all([
        this.threads.businessTeam(row.businessId),
        this.venues.bookingProfile(row.businessId),
      ]);
      if (team.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.venue_payment_proof',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          businessId: row.businessId,
          bookingId: row.bookingId,
          businessName: venue?.name ?? 'your venue',
          eventTitle,
          slotStart: row.slotStart.toISOString(),
          amount: moneyText(write.amountMinor, row.currency, 'en'),
          reference: write.reference.trim(),
          confirmBy: confirmBy.toISOString(),
        },
        idempotencyKey: `venue-payment-proof:${row.id}`,
      });
    } catch (error) {
      this.logger.error(
        `could not tell the venue about manual payment ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async tellOrganizer(
    row: VenueBookingPaymentRow,
    outcome: 'received' | 'not_received' | 'lapsed',
  ): Promise<void> {
    if (row.payerUserId === null || row.eventId === null) return;
    try {
      const [facts, venue] = await Promise.all([
        this.events.factsFor(row.eventId),
        this.venues.bookingProfile(row.businessId),
      ]);
      await this.notifications.trigger({
        templateKey: 'events.venue_payment_decision',
        recipients: [{ userId: row.payerUserId }],
        variables: {
          eventId: row.eventId,
          eventTitle: facts?.title ?? 'your event',
          venueName: venue?.name ?? 'The venue',
          received: outcome === 'received' ? 'yes' : '',
          lapsed: outcome === 'lapsed' ? 'yes' : '',
          reference: row.proofReference ?? '',
          amount: moneyText(Number(row.proofAmountMinor ?? row.amountMinor), row.currency, 'en'),
        },
        idempotencyKey: `venue-payment-decision:${row.id}`,
      });
    } catch (error) {
      this.logger.error(
        `could not tell the organizer about manual payment ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

function proofOf(
  row: VenueBookingPaymentRow,
  urls: ReadonlyMap<string, string>,
): VenueManualPaymentView['proof'] {
  if (row.proofSubmittedAt === null || row.proofReference === null) return null;
  return {
    reference: row.proofReference,
    amountMinor: Number(row.proofAmountMinor ?? 0),
    submittedAt: row.proofSubmittedAt.toISOString(),
    receiptUrl: row.proofMediaId === null ? null : (urls.get(row.proofMediaId) ?? null),
  };
}

/** An amount in minor units as people read it ("₱1,500.00"), in the currency's own decimals. */
function moneyText(minor: number, currency: string, locale: string): string {
  try {
    const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
    return format.format(minor / 10 ** digits);
  } catch {
    return `${currency} ${String(minor)}`;
  }
}
