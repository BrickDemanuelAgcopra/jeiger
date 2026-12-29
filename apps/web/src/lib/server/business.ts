import 'server-only';

/**
 * The business detail page's reads (`BIZ-5`, `BIZ-6`, `BIZ-7`, feature map §7,
 * §8, §9).
 *
 * Six endpoints, all `@Public()`, assembled here so the page is a layout rather
 * than a fetch orchestrator — and so the one piece of *logic* on the page has a
 * single home: turning a listing plus a taxonomy plus a set of flags plus a set
 * of `can()` outcomes into `BIZ-5`'s action row, which is
 * `resolveBusinessActions` in `@jeiger/contracts` and is called from exactly
 * one place below.
 *
 * ## `openState` comes from the API and is never recomputed here
 *
 * `GET /businesses/:idOrSlug` answers with `openState` and `timezone` already
 * resolved, against the listing's regular hours, its special dates, an adopted
 * holiday template and its approved closures. Recomputing that in this app
 * would mean shipping a second implementation of `evaluateOpenState` and
 * discovering the two disagree on a bank holiday.
 *
 * What this module *does* use `@jeiger/contracts` for is **formatting**: "Closes
 * 23:00" is a time in the *listing's* zone, not the viewer's, and `Intl` needs
 * to be told which. That is the only thing `timezone` is for.
 *
 * ## The attribute join, and why it is a join at all
 *
 * A listing carries `attributes: [{ attributeId, value }]` — opaque uuids. The
 * action row asks about *keys* (`reservations`, `raq`), because a key is stable
 * and a uuid differs per installation. `GET /taxonomy/attributes` is the only
 * thing that maps one to the other, it is `@Public()`, and it is identical for
 * every visitor — so it is cached for `hours` and the join costs nothing.
 *
 * ## The listing is parsed; the three sections beside it are not, yet
 *
 * `business()` had described its answer with a hand-written interface and a
 * cast since P20, which is the shape P51 kept finding: a type nothing checks
 * at runtime drifts silently, and the field that made it matter was `digest` —
 * `BusinessResponse` has carried a generated summary since P84b and this app
 * simply had nowhere to put it. So the listing read now parses, against
 * `@jeiger/contracts`' own value schemas wherever one exists.
 *
 * The object is deliberately **not** `.strict()`. A contracts schema is strict
 * because it is the wire's definition; this one is a *narrowing* read — thirty
 * of `BusinessResponse`'s fields out of rather more — and a strict parse would
 * turn every field the API adds into a listing page that 500s. Unknown keys
 * are stripped; the ones below are checked.
 *
 * `schedule`, `products` and `gallery` still cast. Each already answers a
 * missing section on any failure, so parsing them would change how drift
 * presents rather than whether anybody notices it — worth doing, and not this
 * task's.
 */

import { cacheLife, cacheTag } from 'next/cache';
import {
  BusinessDigestSchema,
  CertifiedProgramBadgeSchema,
  CustomCtaSchema,
  dietaryMarksOf,
  FairPriceEstimatesSchema,
  isSupportedTimezone,
  OpenStateNameSchema,
  PageUpgradesSchema,
  PriceLevelSchema,
  PublicLicenceReadSchema,
  resolveBusinessActions,
  type AttributeGroupWithAttributes,
  type BusinessAction,
  type BusinessActionContext,
  type BusinessActionOutcome,
  type DietaryMark,
  type FairPriceEstimates,
  type FeatureKey,
  type GateOutcome,
  type ProductServiceTerms,
  type ProductUnitPricing,
  type PublicLicence,
} from '@jeiger/contracts';
import { z } from 'zod';

import { forwardedFromHeaders } from '@/lib/server/bff';
import { ApiError, apiFetch } from '@/lib/server/api-client';

/* --------------------------------------------------------------- the shapes */

/** `OpenStateResponse` — the API's already-resolved answer. */
const ApiOpenStateSchema = z.object({
  state: OpenStateNameSchema,
  closesAt: z.string().nullish(),
  opensAt: z.string().nullish(),
  label: z.string().nullish(),
});
export type ApiOpenState = z.infer<typeof ApiOpenStateSchema>;

const ApiBusinessAddressSchema = z.object({
  line1: z.string().nullish(),
  line2: z.string().nullish(),
  city: z.string().nullish(),
  region: z.string().nullish(),
  postalCode: z.string().nullish(),
  country: z.string().nullish(),
});
export type ApiBusinessAddress = z.infer<typeof ApiBusinessAddressSchema>;

/** `BusinessResponse`. Narrowed to what the consumer pages actually render. */
const ApiBusinessSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  specialties: z.array(z.string()),
  history: z.string().nullable(),
  /**
   * TASK-325 · `PAGE-2`. "Meet the owner" is part of the Branded profile; the
   * page draws it only while `upgrades.branding` holds. Tolerant on purpose: a
   * note this page cannot read is no note, never a page that fails to load.
   */
  meetTheOwner: z
    .object({
      name: z.string(),
      role: z.string().nullish(),
      bio: z.string().nullish(),
      photoMediaId: z.string().nullish(),
    })
    .nullish()
    .catch(null),
  address: ApiBusinessAddressSchema.nullable(),
  coordinates: z.object({ latitude: z.number(), longitude: z.number() }).nullable(),
  locationId: z.string().nullable(),
  phone: z.string().nullable(),
  website: z.string().nullable(),
  priceLevel: PriceLevelSchema.nullable(),
  yearsInBusiness: z.number().nullable(),
  categoryIds: z.array(z.string()),
  primaryCategoryId: z.string().nullable(),
  attributes: z.array(z.object({ attributeId: z.string(), value: z.unknown() })),
  highlights: z.array(z.string()),
  venueCapable: z.boolean(),
  venueCapacity: z.number().nullable(),
  /**
   * P44. Venue-capable *and* venue-eligible for its categories right now — the
   * API's `VenueService.isEligibleVenue`. What "Create Event here" renders from.
   */
  venueBookable: z.boolean(),
  status: z.string(),
  claimedAt: z.string().nullable(),
  verifiedAt: z.string().nullable(),
  licenseVerifiedAt: z.string().nullable(),
  badges: z.array(z.string()),
  /**
   * TASK-106o · q1101. The Certified Partner programs behind a `certified`
   * badge, each with the label its administrator gave it — what the header
   * shows in place of the generic word, and the ids the fair-price ranges are
   * read by. Empty exactly when `badges` has no `certified`.
   */
  certifiedPrograms: z.array(CertifiedProgramBadgeSchema),
  /**
   * TASK-106o. The country the listing's rules resolve at — its location's,
   * never the free-text address. The fair-price ranges are read for it, the
   * country a referral commission is priced in.
   */
  region: z.string().nullable(),
  openState: ApiOpenStateSchema.nullable(),
  timezone: z.string().nullable(),
  /**
   * P82 · §25 row 1. Which upgrades this page carries, resolved on the
   * **owner's** plan — a stranger reading the page bought nothing. The three
   * fields below are present only while `upgrades.branding` holds; the columns
   * behind them are never cleared, so a plan bought again brings the logo back
   * (ADR-090 §2).
   */
  upgrades: PageUpgradesSchema,
  logoMediaId: z.string().nullable(),
  cta: CustomCtaSchema.nullable(),
  slideshowMediaIds: z.array(z.string()),
  /**
   * `AI-1`/P84b's generated digest — a summary, the review highlights it could
   * cite, and the listing's own products reviewers keep naming.
   *
   * `null` is the ordinary answer and means three different things the reader
   * cannot act on and therefore is never told apart: this listing has no
   * digest, `ai_business_digest` is off, or `ai.enabled` is off. The API
   * collapses all three deliberately (`business.dto.ts`), and the page simply
   * renders the sections it does have.
   */
  digest: BusinessDigestSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ApiBusiness = z.infer<typeof ApiBusinessSchema>;

/** `ScheduleResponse` — the whole calendar, for the hours table. */
export interface ApiSchedule {
  readonly weekly: Readonly<
    Record<string, readonly { readonly opens: string; readonly closes: string }[]>
  >;
  readonly special: readonly ApiDatedHours[];
  readonly holidays: readonly ApiDatedHours[];
  readonly closures: readonly ApiClosure[];
  readonly timezone: string | null;
  readonly openState: ApiOpenState | null;
}

export interface ApiDatedHours {
  readonly date: string;
  readonly intervals: readonly { readonly opens: string; readonly closes: string }[];
  readonly label?: string | null;
}

export interface ApiClosure {
  readonly kind: 'temporary' | 'permanent';
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly reason: string | null;
  readonly status: string;
}

/** `ProductSummaryResponse` — the masonry card and the products grid. */
export interface ApiProductSummary {
  readonly id: string;
  readonly businessId: string;
  readonly businessName: string;
  readonly slug: string;
  readonly name: string;
  readonly priceMinor: number | null;
  readonly currency: string;
  readonly imageId: string | null;
  readonly stockStatus: string;
  readonly featured: boolean;
  /** TASK-293: "Contains" and "Price per", when the product states them. */
  readonly unitPricing?: ProductUnitPricing;
  /** TASK-294: sold in variants; `priceMinor` is then the lowest one's ("from"). */
  readonly hasVariants?: boolean;
  /** TASK-296: a service's duration and price type ("from ₱250", "₱300–₱800"). */
  readonly serviceTerms?: ProductServiceTerms | null;
}

export interface ApiMedia {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  /**
   * The Private Detector's answer (`MED-1`, P85a). Required, so a gallery
   * cannot draw a covered photograph by forgetting to carry the field.
   */
  readonly sensitive: boolean;
  readonly caption: string | null;
  readonly label: string | null;
  readonly variants: Record<
    string,
    {
      readonly width: number;
      readonly height: number;
      readonly url?: string;
      readonly signedUrl?: string;
    }
  >;
}

/* ----------------------------------------------------------------- the reads */

export const BUSINESS_CACHE_TAG = 'business';
export const ATTRIBUTE_CACHE_TAG = 'taxonomy-attributes';

/**
 * A listing, or `null` when there is no published one under that identifier.
 *
 * A **400** is `null` as well as a 404, and that is not laziness: an identifier
 * the API refuses to parse — too long, the wrong shape — names no listing, and
 * the page a visitor should get for it is "not found" rather than an error
 * boundary. Letting it throw would turn a typed URL into a 500-shaped page.
 *
 * A shape this app does not recognise is neither of those and **throws**: a
 * listing rendered from half a response is a page that lies about a business,
 * and the error boundary is where somebody finds out.
 */
export async function business(idOrSlug: string): Promise<ApiBusiness | null> {
  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `/businesses/${encodeURIComponent(idOrSlug)}`,
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }

  const parsed = ApiBusinessSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error('The API answered GET /businesses/:idOrSlug with an unrecognised shape.');
  }
  return parsed.data;
}

/**
 * The schedule. `null` rather than a throw, because the hours table is one
 * section of a page and a listing without one is still a listing.
 */
export async function schedule(idOrSlug: string): Promise<ApiSchedule | null> {
  try {
    return await apiFetch<ApiSchedule>({
      forward: await forwardedFromHeaders(),
      path: `/businesses/${encodeURIComponent(idOrSlug)}/hours`,
    });
  } catch {
    return null;
  }
}

/**
 * TASK-106o · feature map §39 "fair-price estimate". An open program's typical
 * price ranges in one country — public, naming no member. `null` for a program
 * that is not open (the API's 404) and for any failure: the ranges are one
 * section of a page, and a listing without them is still a listing.
 */
export async function fairPriceEstimates(
  programId: string,
  region: string,
): Promise<FairPriceEstimates | null> {
  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `/certified-programs/${encodeURIComponent(programId)}/estimates?${new URLSearchParams({ region }).toString()}`,
    });
    const parsed = FairPriceEstimatesSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * TASK-327 · `PAGE-2`. What stands behind a listing's Verified License badge:
 * the trade, who issued it, where it is valid, its number and its expiry.
 * `null` when there is nothing to show (no badge, or one earned before
 * licences had fields) and for any failure — it is one section of a page, and
 * a listing without it is still a listing.
 */
export async function publicLicence(businessId: string): Promise<PublicLicence | null> {
  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `/businesses/${encodeURIComponent(businessId)}/licence`,
    });
    const parsed = PublicLicenceReadSchema.safeParse(payload);
    return parsed.success ? parsed.data.licence : null;
  } catch {
    return null;
  }
}

/** `BIZ-3`'s catalogue, for the products grid and "View products". */
export async function products(
  businessId: string,
  options: {
    readonly limit?: number;
    readonly offset?: number;
    readonly featuredOnly?: boolean;
  } = {},
): Promise<{ items: readonly ApiProductSummary[]; hasMore: boolean }> {
  const params = new URLSearchParams({ businessId });
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.offset !== undefined) params.set('offset', String(options.offset));
  if (options.featuredOnly === true) params.set('featuredOnly', 'true');

  try {
    return await apiFetch<{ items: ApiProductSummary[]; hasMore: boolean }>({
      forward: await forwardedFromHeaders(),
      path: `/products/search?${params.toString()}`,
    });
  } catch {
    return { items: [], hasMore: false };
  }
}

/** The photo gallery (`MED-1`, feature map §17). */
export async function gallery(
  ownerType: 'business' | 'product' | 'event',
  ownerId: string,
  options: { readonly order?: 'position' | 'popular' | 'recent'; readonly limit?: number } = {},
): Promise<readonly ApiMedia[]> {
  const params = new URLSearchParams();
  params.set('order', options.order ?? 'position');
  if (options.limit !== undefined) params.set('limit', String(options.limit));

  try {
    return await apiFetch<ApiMedia[]>({
      forward: await forwardedFromHeaders(),
      path: `/galleries/${ownerType}/${ownerId}?${params.toString()}`,
    });
  } catch {
    return [];
  }
}

/**
 * The attribute catalogue, whole — every family with its attributes and options.
 *
 * Cached for `hours`: an administrator adding an attribute is a deliberate act
 * and taking up to an hour to appear is the documented trade `cachedOauthProviders`
 * already makes. Anonymous by construction — no token is read, and a
 * `"use cache"` scope could not read one. A failed read is an empty catalogue:
 * no attribute-backed action and no "Amenities and more", never a broken page.
 */
export async function attributeCatalogue(): Promise<readonly AttributeGroupWithAttributes[]> {
  'use cache';
  cacheLife('hours');
  cacheTag(ATTRIBUTE_CACHE_TAG);

  try {
    return await apiFetch<AttributeGroupWithAttributes[]>({ path: '/taxonomy/attributes' });
  } catch {
    return [];
  }
}

/** The attribute catalogue, keyed by id — what `declaredAttributeKeys` reads. */
export function attributeKeysOf(
  catalogue: readonly AttributeGroupWithAttributes[],
): ReadonlyMap<string, string> {
  return new Map(
    catalogue.flatMap((group) =>
      group.attributes.map((attribute) => [attribute.id, attribute.key] as const),
    ),
  );
}

/** {@link attributeKeysOf} over the cached catalogue. */
export async function attributeKeysById(): Promise<ReadonlyMap<string, string>> {
  return attributeKeysOf(await attributeCatalogue());
}

/**
 * The catalogued dietary marks a dish may carry (P98c · `RST-3`, q885) — the
 * same read and the same `hours` cache as {@link attributeKeysById}, narrowed
 * by `@jeiger/contracts`' `dietaryMarksOf`, the reading the service and the
 * dashboard use. A failed read is no marks: a dish is drawn without its labels
 * rather than the menu failing.
 */
export async function dietaryMarks(): Promise<readonly DietaryMark[]> {
  'use cache';
  cacheLife('hours');
  cacheTag(ATTRIBUTE_CACHE_TAG);

  try {
    return dietaryMarksOf(
      await apiFetch<AttributeGroupWithAttributes[]>({ path: '/taxonomy/attributes' }),
    );
  } catch {
    return [];
  }
}

/* -------------------------------------------------------------- the decision */

/**
 * Which taxonomy attributes this listing actually declares — the rule is
 * `@jeiger/contracts`' since P94e, because the phone's listing asks it too.
 */
export { declaredAttributeKeys } from '@jeiger/contracts';

/** The feature keys `BIZ-5`'s action row asks `can()` about. */
export const BUSINESS_ACTION_FEATURE_KEYS: readonly FeatureKey[] = [
  'event.create.meetup',
  'event.create.date',
];

/**
 * `BIZ-5`'s row, resolved.
 *
 * Everything it needs arrives as an argument. The *policy* — which of the
 * fourteen depends on what — is `resolveBusinessActions` in `@jeiger/contracts`,
 * shared with `apps/mobile`; this is the one place in `apps/web` that gathers
 * its inputs, so a page cannot accidentally ask a different question.
 */
export function businessActions(
  input: BusinessActionInput,
): Readonly<Record<BusinessAction, BusinessActionOutcome>> {
  return resolveBusinessActions(businessActionContext(input));
}

export interface BusinessActionInput {
  readonly listing: ApiBusiness;
  readonly attributeKeys: readonly string[];
  readonly flags: Readonly<Record<string, boolean>>;
  readonly features: Partial<Record<FeatureKey, GateOutcome>>;
  readonly signedIn: boolean;
  /**
   * P98c: the restaurant offers at least one ordering link here
   * (`GET /restaurants/:id/ordering`) — what the Order button is keyed on (q887).
   */
  readonly orderable: boolean;
}

/**
 * The inputs, gathered once.
 *
 * Exported because P82b's custom CTA asks the **same** question through
 * `resolveCustomCta`: a CTA naming an action this listing cannot offer must not
 * render, and it must not render for exactly the reasons the row would hide the
 * button. Two callers building this object by hand is how those two answers
 * start to disagree.
 */
export function businessActionContext(input: BusinessActionInput): BusinessActionContext {
  const { listing } = input;

  return {
    listing: {
      phone: listing.phone !== null && listing.phone.length > 0,
      website: listing.website !== null && listing.website.length > 0,
      // Either is enough to send somebody somewhere: coordinates give a pin,
      // and an address gives a maps query when there is no pin.
      location: listing.coordinates !== null || listing.address !== null,
      // P44: "Create Event here" only on a listing that can actually be booked.
      venue: listing.venueBookable,
      // P98c (q887): an Order tap opens a provider's page, so there must be one.
      ordering: input.orderable,
    },
    attributeKeys: input.attributeKeys,
    flags: input.flags,
    features: input.features,
    signedIn: input.signedIn,
  };
}

/* ------------------------------------------------------------- presentation */

/**
 * "Closes 23:00", in the **listing's** timezone.
 *
 * The zone is the listing's because the hours are: a bar in Tokyo closes at
 * 23:00 Tokyo time whoever is reading. Rendering that instant in the viewer's
 * zone would print "15:00" to somebody in London and be wrong in a way that
 * looks right.
 *
 * `isSupportedTimezone` is `@jeiger/contracts`' own guard: an unknown zone
 * string makes `Intl.DateTimeFormat` throw, and it would throw during a server
 * render, on one listing, in production.
 */
export function openStateLabel(
  open: ApiOpenState | null,
  timezone: string | null,
  locale: string,
): string | undefined {
  if (open === null) return undefined;

  const instant = open.state === 'open' ? open.closesAt : open.opensAt;
  if (instant === null || instant === undefined) return undefined;

  const parsed = Date.parse(instant);
  if (Number.isNaN(parsed)) return undefined;

  const zone = timezone !== null && isSupportedTimezone(timezone) ? timezone : 'UTC';

  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: zone,
  }).format(new Date(parsed));
}

/** A one-line address, skipping the parts a listing does not carry. */
export function formatAddress(address: ApiBusinessAddress | null): string | undefined {
  if (address === null) return undefined;

  const parts = [address.line1, address.line2, address.city, address.region, address.postalCode]
    .map((part) => part?.trim())
    .filter((part): part is string => part !== undefined && part.length > 0);

  return parts.length === 0 ? undefined : parts.join(', ');
}

/**
 * Where "Directions" goes.
 *
 * A `geo:` URI when there is a pin and a maps query when there is only an
 * address. `geo:` is the platform-neutral scheme every mobile OS registers, so
 * this app names no map vendor — the same position `geo.geocoder_provider`
 * takes, and the reason the search map draws no tiles.
 */
export function directionsHref(listing: ApiBusiness): string | undefined {
  if (listing.coordinates !== null) {
    const { latitude, longitude } = listing.coordinates;
    return `geo:${latitude},${longitude}?q=${encodeURIComponent(listing.name)}`;
  }

  const address = formatAddress(listing.address);
  return address === undefined ? undefined : `geo:0,0?q=${encodeURIComponent(address)}`;
}
