/**
 * Email ad inventory: the slot manager, bookings, reporting and clicks
 * (P106e · `MON-3`; feature map §39 "Email & newsletter advertising": the
 * advertiser "buy email placements", the admin "email ad inventory, slot
 * manager, … reporting"; ADR-166 §4–§5).
 *
 * - **Slots** are the Super Admin's: one per template and position, opened
 *   and closed at will, every write audited in its own transaction.
 * - **A booking** is requested by a business for one of its auction campaigns
 *   that can still run, into an open slot, from today onward. It needs a
 *   billable advertiser (a billing member with a saved card, not past due —
 *   the postpaid posture) and a `fixed` `ad_email` row for the campaign's
 *   country and currency, whose per-thousand price is fixed on the booking.
 *   No row, no booking: nothing is sold unpriced. It is reviewed by an
 *   administrator, because it reaches inboxes; the business may cancel it
 *   until it ends. Requesting asks `email_ads` (under `ads`); cancelling and
 *   reading never do.
 * - **A click** is a public beacon: the token in the link names a send group,
 *   counted once per viewer and day, and answered the same whatever happened.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  canTransitionEmailBooking,
  emailAdChargeOf,
  referralFeeTermsOf,
  type EmailAdBooking,
  type EmailAdBookingReport,
  type EmailAdBookingRequest,
  type EmailAdBookingStatus,
  type EmailAdReport,
  type EmailAdSlot,
  type EmailAdSlotPatch,
  type EmailAdSlotWrite,
  type FlagContext,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import { AdvertiserService } from '../campaigns/advertiser.service.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';
import { ViewerKeysService } from '../serving/viewer-keys.service.js';
import { CLOSED_CAMPAIGN_STATUSES, isUniqueViolation } from '../syndication/syndication.service.js';
import { EmailAdMemory } from './email-ad-memory.service.js';
import {
  EmailAdStore,
  SLOT_PLACE_UNIQUE,
  type BookingRow,
  type SlotRow,
} from './email-ad.store.js';

export const EMAIL_AD_AUDIT_ACTIONS = {
  createSlot: 'ads.email_slot.create',
  updateSlot: 'ads.email_slot.update',
  approve: 'ads.email_booking.approve',
  reject: 'ads.email_booking.reject',
} as const;

const OWN_BOOKINGS_LIMIT = 200;

@Injectable()
export class EmailAdBookingsService {
  constructor(
    private readonly store: EmailAdStore,
    private readonly memory: EmailAdMemory,
    private readonly ads: AdsStore,
    private readonly advertisers: AdvertiserService,
    private readonly viewers: ViewerKeysService,
    private readonly flags: FlagsService,
    private readonly audit: AuditService,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
  ) {}

  /* ------------------------------------------------------------------ slots */

  async slots(filter: { readonly openOnly: boolean }): Promise<EmailAdSlot[]> {
    return (await this.store.slots(filter.openOnly ? { status: 'open' } : {})).map(toSlot);
  }

  async createSlot(write: EmailAdSlotWrite, adminId: string): Promise<EmailAdSlot> {
    try {
      return toSlot(
        await this.store.transaction(async (manager) => {
          const slot = await this.store.insertSlot(manager, { ...write, createdBy: adminId });
          await this.audit.record(
            {
              actorId: adminId,
              action: EMAIL_AD_AUDIT_ACTIONS.createSlot,
              entityType: 'email_ad_slot',
              entityId: slot.id,
              before: null,
              after: { templateKey: slot.templateKey, position: slot.position, name: slot.name },
            },
            manager,
          );
          return slot;
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error, SLOT_PLACE_UNIQUE)) {
        throw new AdsRejectedError(
          'slot_taken',
          'That template already has a slot in that position.',
        );
      }
      throw error;
    }
  }

  /** Open, close or rename. Closing stops filling at once; bookings keep their terms. */
  async updateSlot(id: string, patch: EmailAdSlotPatch, adminId: string): Promise<EmailAdSlot> {
    return toSlot(
      await this.store.transaction(async (manager) => {
        const locked = await this.store.lockSlot(manager, id, 'update');
        if (locked === null) throw new AdsRejectedError('not_found', 'There is no such slot.');
        const slot = await this.store.patchSlot(manager, id, { ...patch, now: new Date() });
        await this.audit.record(
          {
            actorId: adminId,
            action: EMAIL_AD_AUDIT_ACTIONS.updateSlot,
            entityType: 'email_ad_slot',
            entityId: id,
            before: { name: locked.name, status: locked.status },
            after: { name: slot.name, status: slot.status },
          },
          manager,
        );
        return slot;
      }),
    );
  }

  /* --------------------------------------------------------------- bookings */

  async bookingsOf(businessId: string): Promise<EmailAdBooking[]> {
    return (await this.store.bookingsOf(businessId, OWN_BOOKINGS_LIMIT)).map(toBooking);
  }

  async reportOf(businessId: string, bookingId: string): Promise<EmailAdBookingReport> {
    const booking = await this.store.booking(bookingId);
    if (booking?.businessId !== businessId) {
      throw new AdsRejectedError('not_found', 'There is no such booking.');
    }
    return { booking: toBooking(booking), days: await this.store.bookingDays(bookingId) };
  }

  /**
   * @throws AdsRejectedError `email_ads_unavailable` (404), `not_found`,
   * `campaign_not_eligible`, `slot_closed`, `booking_out_of_range`,
   * `no_billing` (402), `not_priced`, `currency_mismatch`
   */
  async request(
    businessId: string,
    write: EmailAdBookingRequest,
    actorId: string,
    flags: FlagContext,
    now = new Date(),
  ): Promise<EmailAdBooking> {
    const campaign = await this.ownCampaign(businessId, write.campaignId);
    const context = { ...flags, country: campaign.region ?? flags.country };
    if (
      !(await this.flags.isOn('ads', context)) ||
      !(await this.flags.isOn('email_ads', context))
    ) {
      throw new AdsRejectedError(
        'email_ads_unavailable',
        'Email placements are not available here.',
      );
    }
    if (campaign.kind !== 'auction' || CLOSED_CAMPAIGN_STATUSES.has(campaign.status)) {
      throw new AdsRejectedError(
        'campaign_not_eligible',
        'Only an auction campaign that can still run may be placed in an email.',
      );
    }
    const slot = await this.store.slot(write.slotId);
    if (slot === null) throw new AdsRejectedError('not_found', 'There is no such slot.');
    if (slot.status !== 'open') {
      throw new AdsRejectedError('slot_closed', 'That email slot is not taking bookings.');
    }
    if (write.startsOn < now.toISOString().slice(0, 10)) {
      throw new AdsRejectedError('booking_out_of_range', 'A booking starts today or later.');
    }
    await this.advertisers.assertBillable(businessId);
    const { terms, pricePerThousandMinor } = await this.priceOf(campaign, now);

    const row = await this.store.transaction(async (manager) => {
      // A slot closed between the read and now takes no booking.
      const locked = await this.store.lockSlot(manager, write.slotId, 'share');
      if (locked?.status !== 'open') {
        throw new AdsRejectedError('slot_closed', 'That email slot is not taking bookings.');
      }
      return this.store.insertBooking(manager, {
        slotId: write.slotId,
        campaignId: campaign.id,
        businessId,
        startsOn: write.startsOn,
        endsOn: write.endsOn,
        maxSends: write.maxSends,
        currency: campaign.currency,
        feeTerms: terms,
        pricePerThousandMinor,
        requestedBy: actorId,
      });
    });
    return toBooking(row);
  }

  /** Never gated: a business can always stop a booking. */
  async cancel(businessId: string, bookingId: string, actorId: string): Promise<EmailAdBooking> {
    return toBooking(
      await this.store.transaction(async (manager) => {
        const locked = await this.store.lockBooking(manager, bookingId);
        if (locked?.businessId !== businessId) {
          throw new AdsRejectedError('not_found', 'There is no such booking.');
        }
        assertMove(locked.status, 'cancelled');
        return this.store.cancel(manager, bookingId, actorId, new Date());
      }),
    );
  }

  async list(filter: {
    readonly status: EmailAdBookingStatus | null;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: EmailAdBooking[]; total: number }> {
    const { items, total } = await this.store.listBookings(filter);
    return { items: items.map(toBooking), total };
  }

  async approve(bookingId: string, adminId: string, note: string | null): Promise<EmailAdBooking> {
    return this.decide(bookingId, 'approved', adminId, note);
  }

  async reject(bookingId: string, adminId: string, note: string): Promise<EmailAdBooking> {
    return this.decide(bookingId, 'rejected', adminId, note);
  }

  private async decide(
    bookingId: string,
    status: 'approved' | 'rejected',
    adminId: string,
    note: string | null,
  ): Promise<EmailAdBooking> {
    return toBooking(
      await this.store.transaction(async (manager) => {
        const locked = await this.store.lockBooking(manager, bookingId);
        if (locked === null) throw new AdsRejectedError('not_found', 'There is no such booking.');
        assertMove(locked.status, status);
        const decided = await this.store.decide(manager, bookingId, {
          status,
          by: adminId,
          note,
          now: new Date(),
        });
        await this.audit.record(
          {
            actorId: adminId,
            action:
              status === 'approved'
                ? EMAIL_AD_AUDIT_ACTIONS.approve
                : EMAIL_AD_AUDIT_ACTIONS.reject,
            entityType: 'email_ad_booking',
            entityId: bookingId,
            before: { status: locked.status },
            after: { status, note },
          },
          manager,
        );
        return decided;
      }),
    );
  }

  async report(from: string, to: string): Promise<EmailAdReport> {
    return { from, to, days: await this.store.slotDays(from, to) };
  }

  /* ------------------------------------------------------------------ click */

  /** Counted once per viewer and day; nothing about the answer says whether it was. */
  async click(
    token: string,
    client: { readonly ip?: string; readonly userAgent?: string },
    now = new Date(),
  ): Promise<void> {
    const viewer = await this.viewers.viewerKey(undefined, client.ip, client.userAgent, now);
    if (await this.memory.firstClick(token, viewer)) await this.store.click(token);
  }

  /* ---------------------------------------------------------------- helpers */

  /** The `fixed` `ad_email` row for the campaign's country and currency, as frozen terms. */
  private async priceOf(campaign: AdCampaignRow, at: Date) {
    let resolved;
    try {
      resolved = await this.fees.resolveFee(
        { stream: 'ad_email', region: campaign.region ?? undefined, at },
        1000,
        campaign.currency,
      );
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        throw new AdsRejectedError(
          'currency_mismatch',
          `Email placements are priced in ${error.rowCurrency} here, and the campaign is in ${campaign.currency}.`,
        );
      }
      throw error;
    }
    const row = resolved.row;
    const price = row?.value ?? null;
    if (row?.feeType !== 'fixed' || price === null || !Number.isInteger(price) || price < 0) {
      throw new AdsRejectedError('not_priced', 'Email placements are not priced here yet.');
    }
    return { terms: referralFeeTermsOf(row), pricePerThousandMinor: price };
  }

  private async ownCampaign(businessId: string, campaignId: string): Promise<AdCampaignRow> {
    const campaign = await this.ads.findCampaign(campaignId);
    if (campaign?.businessId !== businessId) {
      throw new AdsRejectedError('not_found', 'There is no such campaign.');
    }
    return campaign;
  }
}

function assertMove(from: EmailAdBookingStatus, to: EmailAdBookingStatus): void {
  if (!canTransitionEmailBooking(from, to)) {
    throw new AdsRejectedError('invalid_transition', `A ${from} booking cannot become ${to}.`, {
      from,
      to,
    });
  }
}

export function toSlot(row: SlotRow): EmailAdSlot {
  return {
    id: row.id,
    templateKey: row.templateKey,
    position: row.position,
    name: row.name,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toBooking(row: BookingRow): EmailAdBooking {
  return {
    id: row.id,
    slotId: row.slotId,
    campaignId: row.campaignId,
    businessId: row.businessId,
    status: row.status,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    maxSends: row.maxSends,
    sends: row.sends,
    clicks: row.clicks,
    currency: row.currency,
    pricePerThousandMinor: row.pricePerThousandMinor,
    chargeSoFarMinor: emailAdChargeOf(row.pricePerThousandMinor, row.sends),
    maxChargeMinor: emailAdChargeOf(row.pricePerThousandMinor, row.maxSends),
    decisionNote: row.decisionNote,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
  };
}
