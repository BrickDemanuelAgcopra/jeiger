import 'server-only';

/**
 * Everything the listing, hours, venue and verification screens read.
 *
 * One module because they are one resource — `/businesses/:id` and its
 * sub-paths — and splitting it per screen would mean four files whose only
 * difference is the suffix on a URL.
 *
 * Every read goes through `readApi`, which turns a 401, a 403, a 404 and an
 * unreachable API into four distinguishable reasons rather than a throw. A
 * panel that could not be read says which; it does not render an empty table
 * that reads as "there is nothing here".
 */

import {
  HighlightOptionsSchema,
  PageAdvertisingSchema,
  VenueLayoutSchema,
  VenueModeSchema,
  VenueOffersViewSchema,
  VenueExtrasViewSchema,
  VenueOfferPricingSchema,
  VenueTeeSheetViewSchema,
  type BusinessSchedule,
  type CustomCta,
  type HighlightOptions,
  type PageUpgrades,
  type ServiceArea,
  type SubmissionStatus,
  type Verification,
  type VenueLayout,
  type VenueMode,
  type VenueOffersView,
  type VenueExtrasView,
  type VenueOfferPricing,
  type VenueTeeSheetView,
  VenueBookingPaymentForVenueSchema,
  VenuePaymentProfileSchema,
  VenueBlockListSchema,
  VenuePromoListSchema,
  type VenueBlockList,
  type VenuePromoList,
  type VenueBookingPaymentForVenue,
  type VenuePaymentProfile,
} from '@jeiger/contracts';

import { z } from 'zod';

import { readApi, type ReadResult } from '@/lib/server/read';

/**
 * The listing as the editor sees it.
 *
 * `Partial<…>` on the wire deliberately: `GET /businesses/:id` on the
 * *authenticated* path returns the columns the caller may see, and a listing
 * mid-creation has most of them unset. The screen renders what is there.
 */
export interface BusinessDetail {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  readonly specialties: readonly string[];
  readonly history: string | null;
  readonly meetTheOwner: unknown;
  readonly address: unknown;
  readonly coordinates: unknown;
  readonly locationId: string | null;
  readonly phone: string | null;
  readonly website: string | null;
  readonly email: string | null;
  readonly priceLevel: number | null;
  readonly yearsInBusiness: number | null;
  readonly categoryIds: readonly string[];
  readonly primaryCategoryId: string | null;
  readonly attributes: readonly { attributeId: string; value: unknown }[];
  readonly highlights: readonly string[];
  readonly venueCapable: boolean;
  readonly venueCapacity: number | null;
  readonly venuePricing: unknown;
  readonly venueAvailability: unknown;
  readonly status: string;
  readonly timezone: string | null;
  readonly openState: { state: string } | null;
  /**
   * P82b · §25 row 1. `upgrades` is what the page carries today, resolved on
   * the owner's plan; the three columns beside it are present only while
   * `upgrades.branding` holds, so a lapsed plan reads them back as empty even
   * though the row still has them. That is the API's rendering decision and
   * the editor says so rather than looking like the values were lost.
   */
  readonly upgrades?: PageUpgrades;
  readonly logoMediaId?: string | null;
  readonly cta?: CustomCta | null;
  readonly slideshowMediaIds?: readonly string[];
}

export async function businessDetail(businessId: string): Promise<ReadResult<BusinessDetail>> {
  return readApi<BusinessDetail>(`/businesses/${encodeURIComponent(businessId)}`);
}

/** TASK-325 · the highlights this listing may choose from, and the ones it holds. */
export async function highlightOptions(businessId: string): Promise<ReadResult<HighlightOptions>> {
  const read = await readApi<unknown>(
    `/businesses/${encodeURIComponent(businessId)}/highlights/options`,
  );
  if (!read.ok) return read;
  const parsed = HighlightOptionsSchema.safeParse(read.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/**
 * TASK-326 · whether this listing's public page is kept clear of other
 * businesses' advertising — the ad server's own answer, read for one line on
 * the listing screen. `false` whenever it cannot be read: the line is a
 * statement of fact, and it is not made on a failed lookup.
 */
export async function competitorAdsRemoved(businessId: string): Promise<boolean> {
  const read = await readApi(
    `/businesses/${encodeURIComponent(businessId)}/page/advertising`,
    PageAdvertisingSchema,
  );
  return read.ok && read.data.competitorAdsRemoved;
}

/**
 * The venue types this listing offers and the ones it may add (TASK-240),
 * parsed with the contracts schema so a drifted field reads as unavailable.
 */
/** TASK-241f (`BIZ-10`): bookable venue or location-only place. */
export async function venueMode(
  businessId: string,
): Promise<ReadResult<{ readonly mode: VenueMode }>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-mode`,
    z.object({ mode: VenueModeSchema }).strict(),
  );
}

/** TASK-241a/b (`RST-5`): the venue's spaces and units. */
export async function venueLayout(businessId: string): Promise<ReadResult<VenueLayout>> {
  return readApi(`/businesses/${encodeURIComponent(businessId)}/venue-spaces`, VenueLayoutSchema);
}

/** TASK-243c (`RST-7`): a golf offer's tee sheet and blocks ahead. */
export async function teeSheet(
  businessId: string,
  venueTypeId: string,
): Promise<ReadResult<VenueTeeSheetView>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/tee-sheets/${encodeURIComponent(venueTypeId)}`,
    VenueTeeSheetViewSchema,
  );
}

export async function venueOffers(businessId: string): Promise<ReadResult<VenueOffersView>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-types`,
    VenueOffersViewSchema,
  );
}

/** The weekly grid, the dated overrides, the adopted template and the closures. */
export interface ScheduleView extends BusinessSchedule {
  readonly timezone: string | null;
  readonly openState: { state: string } | null;
}

export async function schedule(businessId: string): Promise<ReadResult<ScheduleView>> {
  return readApi<ScheduleView>(`/businesses/${encodeURIComponent(businessId)}/hours`);
}

/** One closure request and where it got to. */
export interface ClosureView {
  readonly id: string;
  readonly businessId: string;
  readonly kind: string;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly reason: string | null;
  readonly status: string;
  readonly requestedBy: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  /** `TASK-033`: when the business asked for it to be lifted. */
  readonly reopenRequestedAt?: string | null;
  readonly createdAt: string;
}

export async function closures(businessId: string): Promise<ReadResult<ClosureView[]>> {
  return readApi<ClosureView[]>(`/businesses/${encodeURIComponent(businessId)}/closures`);
}

/**
 * Where this listing will travel (`TASK-033`).
 *
 * `null` inside a successful read means "nothing set", which is not the same as
 * "the read failed" and not the same as "nowhere" — three states the screen
 * renders differently.
 */
export async function serviceArea(businessId: string): Promise<ReadResult<ServiceArea | null>> {
  const result = await readApi<ServiceArea | null | undefined>(
    `/businesses/${encodeURIComponent(businessId)}/service-area`,
  );
  /*
   * Normalised, because Nest answers a handler that returns `null` with an
   * **empty body** and `readJson` turns that into `undefined`. One `null` here
   * is better than every caller having to know that.
   */
  return result.ok ? { ok: true, data: result.data ?? null } : result;
}

export async function verifications(businessId: string): Promise<ReadResult<Verification[]>> {
  return readApi<Verification[]>(`/businesses/${encodeURIComponent(businessId)}/verifications`);
}

/** One row of the `BIZ-2` submission queue as the submitter sees it. */
export interface SubmissionView {
  readonly id: string;
  readonly kind: string;
  readonly status: SubmissionStatus;
  readonly businessId: string | null;
  readonly payload: unknown;
  readonly decisionNote?: string | null;
  /** When the contact address was confirmed; `null` while the emailed link is unopened. */
  readonly emailVerifiedAt?: string | null;
  /** An administrator already approved it; it goes live once the address is confirmed (TASK-254). */
  readonly approvalHeldAt?: string | null;
  readonly createdAt: string;
}

/** Everything this account has submitted — `/start`'s "My submissions". */
export async function mySubmissions(): Promise<ReadResult<{ items: SubmissionView[] }>> {
  return readApi<{ items: SubmissionView[] }>('/businesses/submissions/mine');
}

/** TASK-243p: an offer's day-and-time rates and demand tiers. */
export async function venuePricing(
  businessId: string,
  venueTypeId: string,
): Promise<ReadResult<VenueOfferPricing>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-pricing/${encodeURIComponent(venueTypeId)}`,
    VenueOfferPricingSchema,
  );
}

/** TASK-243d: an offer's priced extras. */
export async function venueExtras(
  businessId: string,
  venueTypeId: string,
): Promise<ReadResult<VenueExtrasView>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-extras/${encodeURIComponent(venueTypeId)}`,
    VenueExtrasViewSchema,
  );
}

/** TASK-282 (`EVT-26`): how organizers pay this venue by QR. */
export async function venuePaymentProfile(
  businessId: string,
): Promise<ReadResult<VenuePaymentProfile>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-payment-profile`,
    VenuePaymentProfileSchema,
  );
}

/** TASK-284: the hours the venue keeps on its courts, not over yet. */
export async function venueBlocks(businessId: string): Promise<ReadResult<VenueBlockList>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-blocks`,
    VenueBlockListSchema,
  );
}

/** TASK-287: the venue's promo codes and the bookings standing on each. */
export async function venuePromos(businessId: string): Promise<ReadResult<VenuePromoList>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-promos`,
    VenuePromoListSchema,
  );
}

/**
 * TASK-282: a booking's payment as the venue sees it, with any QR proof; `null`
 * when it owes nothing (the API answers an empty body).
 */
export async function venueBookingPayment(
  businessId: string,
  bookingId: string,
): Promise<ReadResult<VenueBookingPaymentForVenue | null>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}/payment`,
    z
      .union([VenueBookingPaymentForVenueSchema, z.null(), z.undefined(), z.literal('')])
      .transform((value) => (value === undefined || value === null || value === '' ? null : value)),
  );
}
