/**
 * Business listings — `BIZ-1`, `BIZ-2`, `BIZ-4`, `BIZ-7` and `VER-2`'s business
 * and licence halves (PDD §5.2 `businesses`, feature map §7, §8, §30).
 *
 * The hours engine is next door in `./business-hours.js`, because it is a
 * self-contained calculation with its own DST reasoning and putting it here
 * would bury it.
 *
 * Three things in this file are *rules* rather than shapes, and each is here
 * for the same reason `evaluateCategoryEligibility` and
 * `computeProfileCompletion` are in this package: they are decisions that must
 * read identically in the API, in the admin console previewing them and in a
 * unit test with no database.
 *
 *  - **`scoreBusinessDuplicate`** — feature map §8's "duplicate-detection
 *    engine". Name, distance and phone, weighed against thresholds that are
 *    configuration rather than constants, so an operator tunes precision
 *    without a deploy.
 *  - **`validateBusinessCoordinates`** — §8's "coordinate validation".
 *  - **`computeBusinessBadges`** — feature map §7's badge row.
 *
 * What is deliberately *not* here: the highlight vocabulary and the
 * Places-style API field set. Feature map §7 gives the Super Admin "highlight
 * definitions" and "API field config" and names not one of either, so both are
 * `config` keys with an **empty** default — nothing is selectable and nothing
 * is exposed until an administrator writes the list. Inventing "Free Wi-Fi" and
 * "Family friendly" here would be shipping an answer to a product question as
 * behaviour, which is the same trap `CONFIG_KEYS_WITHOUT_DEFAULT` exists for.
 */

import { z } from 'zod';
import { CoordinatesSchema } from './geo.js';
import { PhoneNumberSchema } from './identity.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';
import { CalendarDateSchema, WeeklyHoursSchema } from './business-hours.js';
import type { FieldError } from './errors.js';
import type { AttributeType, AttributeWithOptions } from './taxonomy.js';
import { VenueAvailabilityHintSchema } from './venue-booking.js';
import { VenueTypeSummarySchema } from './venue-types.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabularies
 * ---------------------------------------------------------------------------
 */

/**
 * The lifecycle of a listing.
 *
 * `draft` is a listing whose owner is still writing it; `pending` is one
 * awaiting the §8 submission decision; `published` is live. `rejected`,
 * `suspended` and `removed` are the three ways it stops being live, and they
 * are three values rather than one because they answer different questions:
 * a rejected submission can be resubmitted, a suspended listing is a Trust &
 * Safety action (P25), and a removed one was merged into a duplicate.
 *
 * **Closure is not a status.** A closed business is still a published listing —
 * people search for it, review it and find out that it closed — and feature map
 * §7 gives closure its own approve/reopen workflow. The engine reports it as an
 * `OpenState`, not as a lifecycle value.
 */
export const BUSINESS_STATUSES = [
  'draft',
  'pending',
  'published',
  'rejected',
  'suspended',
  'removed',
] as const;
export const BusinessStatusSchema = z.enum(BUSINESS_STATUSES);
export type BusinessStatus = z.infer<typeof BusinessStatusSchema>;

/** The statuses a listing is reachable by the public at. */
export const PUBLIC_BUSINESS_STATUSES: readonly BusinessStatus[] = ['published'];

/**
 * `BIZ-1`'s "price range", as one to four rather than a currency amount.
 *
 * Four levels because every source this platform mirrors renders them as one to
 * four symbols, and because a range in minor units would be a different range
 * in every market — which is the thing a `price_level` exists to avoid.
 */
export const PRICE_LEVELS = [1, 2, 3, 4] as const;
export const PriceLevelSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type PriceLevel = z.infer<typeof PriceLevelSchema>;

/**
 * Feature map §8's four listing-change flows plus the three ownership ones, as
 * one queue.
 *
 * All seven are *submit → an administrator decides → something happens to a
 * listing*, and `kind` is what says which something. Seven tables would be one
 * state machine copied seven times, and a queue an operator has to visit in
 * seven places.
 *
 * `rebrand` and `relocation` are separate from `name_change` and from an
 * ordinary edit because §8 puts a **decision** in the Super Admin column —
 * "new-listing vs existing" — that the other kinds do not have.
 */
export const BUSINESS_SUBMISSION_KINDS = [
  'add',
  'claim',
  'transfer',
  'relinquish',
  'name_change',
  'rebrand',
  'relocation',
] as const;
export const BusinessSubmissionKindSchema = z.enum(BUSINESS_SUBMISSION_KINDS);
export type BusinessSubmissionKind = z.infer<typeof BusinessSubmissionKindSchema>;

/**
 * Where a submission is.
 *
 * `needs_info` is a decision, not a limbo: an administrator has looked and
 * wants something from the submitter, and the submitter can see that they do.
 * Without it the only way to ask a question is to reject.
 */
export const SUBMISSION_STATUSES = [
  'pending',
  'needs_info',
  'approved',
  'rejected',
  'withdrawn',
] as const;
export const SubmissionStatusSchema = z.enum(SUBMISSION_STATUSES);
export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

/** A submission that no longer moves. */
export const TERMINAL_SUBMISSION_STATUSES: readonly SubmissionStatus[] = [
  'approved',
  'rejected',
  'withdrawn',
];

/** Feature map §8's three report flows (`BIZ-7`). */
export const BUSINESS_REPORT_KINDS = ['duplicate', 'fraud', 'suggested_edit'] as const;
export const BusinessReportKindSchema = z.enum(BUSINESS_REPORT_KINDS);
export type BusinessReportKind = z.infer<typeof BusinessReportKindSchema>;

/**
 * Which queue a report lands in — §8's "edit-review queue" and "investigation
 * queue".
 *
 * Derived from the kind rather than stored: a duplicate or fraud report is an
 * investigation and a suggested edit is a review, and letting a submitter
 * choose the queue would let a spammer choose the shorter one.
 */
export function reportQueueOf(kind: BusinessReportKind): 'edit_review' | 'investigation' {
  return kind === 'suggested_edit' ? 'edit_review' : 'investigation';
}

export const BUSINESS_REPORT_STATUSES = ['open', 'investigating', 'actioned', 'dismissed'] as const;
export const BusinessReportStatusSchema = z.enum(BUSINESS_REPORT_STATUSES);
export type BusinessReportStatus = z.infer<typeof BusinessReportStatusSchema>;

/**
 * `VER-2` — "business, licence and organizer verification workflows".
 *
 * All three are here, and the organizer one is claimed by P42 rather than
 * built now: the table and the state machine are the same, the *evidence*
 * differs, and a second table in P42 would be this one with a different name.
 * `VER-1`'s selfie and government-ID flows are **not** here — they are a
 * person's identity, they run through a third-party provider, and P70 owns
 * them.
 */
export const VERIFICATION_KINDS = ['business', 'license', 'organizer'] as const;
export const VerificationKindSchema = z.enum(VERIFICATION_KINDS);
export type VerificationKind = z.infer<typeof VerificationKindSchema>;

export const VERIFICATION_SUBJECT_TYPES = ['business', 'user'] as const;
export const VerificationSubjectTypeSchema = z.enum(VERIFICATION_SUBJECT_TYPES);
export type VerificationSubjectType = z.infer<typeof VerificationSubjectTypeSchema>;

/**
 * `expired` is reachable without a decision, and that is the point: a licence
 * has an expiry date, and a badge that outlived the document it stands for is
 * worse than no badge.
 */
export const VERIFICATION_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export const VerificationStatusSchema = z.enum(VERIFICATION_STATUSES);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

/** Feature map §7's closure workflow: "Manage; request closure/reopen" → "approve". */
export const CLOSURE_REQUEST_STATUSES = ['requested', 'approved', 'rejected', 'reopened'] as const;
export const ClosureRequestStatusSchema = z.enum(CLOSURE_REQUEST_STATUSES);
export type ClosureRequestStatus = z.infer<typeof ClosureRequestStatusSchema>;

/*
 * ---------------------------------------------------------------------------
 * The listing
 * ---------------------------------------------------------------------------
 */

/**
 * A postal address as typed, beside the pin.
 *
 * Free-form lines rather than a normalised model: JEIGER serves every market
 * and no address schema survives all of them. The *structured* half of "where
 * is this" is `locationId` (the P15 hierarchy) and `coordinates` (the pin);
 * this is what goes on an envelope.
 */
export const BusinessAddressSchema = z
  .object({
    line1: z.string().trim().min(1).max(200),
    line2: z.string().trim().min(1).max(200).nullish(),
    locality: z.string().trim().min(1).max(120).nullish(),
    region: z.string().trim().min(1).max(120).nullish(),
    postalCode: z.string().trim().min(1).max(24).nullish(),
    country: CountryCodeSchema,
  })
  .strict();
export type BusinessAddress = z.infer<typeof BusinessAddressSchema>;

/** Feature map §7's "meet-the-owner". */
export const MeetTheOwnerSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    role: z.string().trim().min(1).max(120).nullish(),
    bio: z.string().trim().min(1).max(2_000).nullish(),
    /** A `media` id (P17), never a URL — the gallery owns the variants. */
    photoMediaId: IdSchema.nullish(),
  })
  .strict();
export type MeetTheOwner = z.infer<typeof MeetTheOwnerSchema>;

/**
 * `BIZ-4` — what a venue charges.
 *
 * Minor units and an explicit currency, because CLAUDE.md forbids floating
 * money and because a venue's currency is its own rather than the organizer's.
 * `perPerson` and `flat` are both optional and both may be present: a room
 * hire plus a head charge is how venues actually price, and forcing one would
 * make every venue put the other in `notes`.
 */
export const VenuePricingSchema = z
  .object({
    currency: CurrencyCodeSchema,
    flat: MinorUnitsSchema.min(0).nullish(),
    perPerson: MinorUnitsSchema.min(0).nullish(),
    minimumSpend: MinorUnitsSchema.min(0).nullish(),
    depositPct: z.int().min(0).max(100).nullish(),
    notes: z.string().trim().min(1).max(1_000).nullish(),
  })
  .strict();
export type VenuePricing = z.infer<typeof VenuePricingSchema>;

/**
 * `BIZ-4`'s "booking availability" — when a venue will take an event.
 *
 * The same `WeeklyHours` shape the opening hours use, deliberately: a venue
 * that takes bookings on Friday evenings is saying the same kind of thing as a
 * shop that opens on Friday evenings, and two shapes would mean two editors and
 * two engines. `blackoutDates` is what an hours schedule calls a closure.
 */
export const VenueAvailabilitySchema = z
  .object({
    weekly: WeeklyHoursSchema,
    blackoutDates: z.array(CalendarDateSchema).max(400),
    /** How far ahead a booking may be made. Null means no ceiling. */
    maxAdvanceDays: z.int().min(1).max(1_095).nullish(),
    /** How much notice the venue needs. Null means none stated. */
    minNoticeHours: z.int().min(0).max(8_760).nullish(),
  })
  .strict();
export type VenueAvailability = z.infer<typeof VenueAvailabilitySchema>;

/** One attribute answer on a listing — `TAX-3`'s families, per business. */
export const BusinessAttributeValueSchema = z
  .object({
    attributeId: IdSchema,
    /**
     * Shaped by the attribute's `type`, which is why this is `unknown` here and
     * checked against the catalogue in `apps/api`: a boolean, a single option
     * id, a list of option ids, a number or a string. A union of five shapes
     * would still not know which one *this* attribute wants.
     */
    value: z.unknown(),
  })
  .strict();
export type BusinessAttributeValue = z.infer<typeof BusinessAttributeValueSchema>;

/** A category the listing is filed under; exactly one is primary. */
export const BusinessCategorySchema = z
  .object({ categoryId: IdSchema, isPrimary: z.boolean() })
  .strict();
export type BusinessCategoryLink = z.infer<typeof BusinessCategorySchema>;

/**
 * A listing as an API response renders it.
 *
 * `ownerUserId` is present because the dashboard needs it; the public
 * projection in `apps/api` drops it along with `email`, which is a contact
 * address rather than a published one.
 */
export const BusinessSchema = z
  .object({
    id: IdSchema,
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    /** Feature map §7's "specialties" — short phrases, not prose. */
    specialties: z.array(z.string()),
    /** §7's "history". */
    history: z.string().nullable(),
    meetTheOwner: MeetTheOwnerSchema.nullable(),

    address: BusinessAddressSchema.nullable(),
    coordinates: CoordinatesSchema.nullable(),
    locationId: IdSchema.nullable(),

    phone: PhoneNumberSchema.nullable(),
    website: z.url().nullable(),
    email: z.email().nullable(),

    priceLevel: PriceLevelSchema.nullable(),
    yearsInBusiness: z.int().min(0).max(500).nullable(),
    categories: z.array(BusinessCategorySchema),
    attributes: z.array(BusinessAttributeValueSchema),
    highlights: z.array(z.string()),

    venueCapable: z.boolean(),
    venueCapacity: z.int().min(1).nullable(),
    venuePricing: VenuePricingSchema.nullable(),
    venueAvailability: VenueAvailabilitySchema.nullable(),

    status: BusinessStatusSchema,
    ownerUserId: IdSchema.nullable(),
    claimedAt: IsoDateTimeSchema.nullable(),
    verifiedAt: IsoDateTimeSchema.nullable(),
    licenseVerifiedAt: IsoDateTimeSchema.nullable(),

    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Business = z.infer<typeof BusinessSchema>;

/**
 * What a caller may write.
 *
 * Not derived from `BusinessSchema` with `.omit()`, because the two differ in
 * more than which fields appear: lengths are configuration (`ConfigStore`
 * checks them, which a static schema cannot), and every field is optional here
 * because a listing is edited a section at a time.
 *
 * **Six columns are absent and none of them by oversight.** `slug`, `status`,
 * `ownerUserId`, `claimedAt`, `verifiedAt` and `licenseVerifiedAt` are decided
 * by a workflow — the name-change queue, the submission decision, the claim,
 * the verification — and a listing that could set `verifiedAt` in a `PATCH`
 * would make the badge worthless.
 */
export const BusinessWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(20_000).nullish(),
    specialties: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    history: z.string().trim().max(20_000).nullish(),
    meetTheOwner: MeetTheOwnerSchema.nullish(),
    address: BusinessAddressSchema.nullish(),
    coordinates: CoordinatesSchema.nullish(),
    locationId: IdSchema.nullish(),
    phone: PhoneNumberSchema.nullish(),
    website: z.url().max(500).nullish(),
    email: z.email().max(320).nullish(),
    priceLevel: PriceLevelSchema.nullish(),
    yearsInBusiness: z.int().min(0).max(500).nullish(),
  })
  .strict();
export type BusinessWrite = z.infer<typeof BusinessWriteSchema>;

/** `BIZ-4`'s venue block, written on its own route because it is gated on its own. */
export const VenueCapabilityWriteSchema = z
  .object({
    venueCapable: z.boolean(),
    venueCapacity: z.int().min(1).nullish(),
    venuePricing: VenuePricingSchema.nullish(),
    venueAvailability: VenueAvailabilitySchema.nullish(),
  })
  .strict()
  .refine((input) => !input.venueCapable || (input.venueCapacity ?? 0) > 0, {
    message: 'A venue-capable listing states a capacity',
    path: ['venueCapacity'],
  });
export type VenueCapabilityWrite = z.infer<typeof VenueCapabilityWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * Badges — feature map §7
 * ---------------------------------------------------------------------------
 */

/**
 * The badges a listing can carry.
 *
 * `hot_and_new`, `claimed`, `verified` and `verified_license` are **derived**:
 * they are facts about the row, and storing them would be storing a copy of
 * something the row already says, which is how a badge outlives the thing it
 * stood for. `response_quality` is feature map §7's fourth badge and is
 * declared here with nothing that awards it yet — see `computeBusinessBadges`.
 */
export const BUSINESS_BADGES = [
  'hot_and_new',
  'claimed',
  'verified',
  'verified_license',
  'response_quality',
  // TASK-106a · `MON-3`: a member of a Certified Partner Program in good
  // standing. Not derived from the row — `BusinessBadgeInput.certified` is
  // answered by `modules/monetization/partners` through `CERTIFIED_BUSINESSES`.
  'certified',
] as const;
export const BusinessBadgeSchema = z.enum(BUSINESS_BADGES);
export type BusinessBadge = z.infer<typeof BusinessBadgeSchema>;

/** What `computeBusinessBadges` is told. Every field is a fact about the row. */
export interface BusinessBadgeInput {
  readonly createdAt: Date;
  readonly claimedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly licenseVerifiedAt: Date | null;
  /** `business.hot_and_new_days` — how long a listing counts as new. */
  readonly hotAndNewDays: number;
  /**
   * Feature map §7's "response-quality badge".
   *
   * **Nothing supplies this yet and that is deliberate.** The inputs are the
   * business inbox's — how fast a business replies and how often — and P24
   * builds the inbox. Passing `undefined` means "not known", which produces no
   * badge; the alternative, defaulting it to a number, would award or withhold
   * a badge on the strength of data nobody has collected.
   */
  readonly responseRatePct?: number | undefined;
  readonly responseMedianMinutes?: number | undefined;
  /** The thresholds a response-quality badge must clear, once P24 supplies inputs. */
  readonly responseQuality?: { minRatePct: number; maxMedianMinutes: number } | undefined;
  /**
   * TASK-106a: certified in at least one Certified Partner Program right now.
   * `undefined` (nobody asked, or the answer was unavailable) is no badge.
   */
  readonly certified?: boolean | undefined;
}

/** The badges a listing carries right now, in display order. */
export function computeBusinessBadges(input: BusinessBadgeInput, at: Date): BusinessBadge[] {
  const badges: BusinessBadge[] = [];

  const ageDays = (at.getTime() - input.createdAt.getTime()) / 86_400_000;
  if (ageDays >= 0 && ageDays < input.hotAndNewDays) badges.push('hot_and_new');

  if (input.claimedAt !== null) badges.push('claimed');
  if (input.verifiedAt !== null) badges.push('verified');
  if (input.licenseVerifiedAt !== null) badges.push('verified_license');

  const { responseRatePct, responseMedianMinutes, responseQuality } = input;
  if (
    responseQuality !== undefined &&
    responseRatePct !== undefined &&
    responseMedianMinutes !== undefined &&
    responseRatePct >= responseQuality.minRatePct &&
    responseMedianMinutes <= responseQuality.maxMedianMinutes
  ) {
    badges.push('response_quality');
  }

  if (input.certified === true) badges.push('certified');

  return badges;
}

/*
 * ---------------------------------------------------------------------------
 * Duplicate detection — feature map §8
 * ---------------------------------------------------------------------------
 */

/**
 * Words that carry no identity, stripped before names are compared.
 *
 * "The Bakery Ltd." and "Bakery" are the same shop, and a comparison that did
 * not know so would let anybody create a second listing by adding "Limited".
 * The list is deliberately short and Latin-script: it removes noise it is
 * confident about rather than guessing at every market's company-form
 * vocabulary, and everything it does not know about simply stays in the name —
 * which costs a little similarity rather than producing a wrong match.
 */
const LEGAL_SUFFIXES = new Set([
  'the',
  'inc',
  'llc',
  'ltd',
  'limited',
  'plc',
  'co',
  'corp',
  'corporation',
  'company',
  'gmbh',
  'bv',
  'nv',
  'sa',
  'sarl',
  'srl',
  'spa',
  'ab',
  'as',
  'oy',
  'pty',
  'kk',
]);

/**
 * A name reduced to what identifies it: lower case, unaccented, unpunctuated,
 * with legal forms and collapsed whitespace removed.
 *
 * `NFD` then stripping combining marks is what turns `Café` into `cafe` without
 * a transliteration table; it leaves non-Latin scripts untouched, which is
 * correct — Japanese and Arabic names are compared as written.
 *
 * **Apostrophes are deleted and every other separator becomes a space**, which
 * is not a distinction without a difference: `Joe's` and `Joes` are one name,
 * so an apostrophe that became a space would leave a stray `s` and cost real
 * similarity, while a comma or a hyphen genuinely does separate two words.
 */
export function foldBusinessName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/['’ʼ]+/gu, '')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/u)
    .filter((word) => word.length > 0 && !LEGAL_SUFFIXES.has(word))
    .join(' ');
}

/** Levenshtein distance, two rows rather than a full matrix. */
function editDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;

  let previous = Array.from({ length: right.length + 1 }, (_unused, index) => index);
  let current = Array.from<number>({ length: right.length + 1 });

  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (left[i - 1] === right[j - 1] ? 0 : 1);
      const deletion = (previous[j] ?? 0) + 1;
      const insertion = (current[j - 1] ?? 0) + 1;
      current[j] = Math.min(substitution, deletion, insertion);
    }
    [previous, current] = [current, previous];
  }

  return previous[right.length] ?? 0;
}

/** How alike two names are, in `0..1`, after folding. Identical folds are `1`. */
export function nameSimilarity(left: string, right: string): number {
  const a = foldBusinessName(left);
  const b = foldBusinessName(right);
  if (a.length === 0 || b.length === 0) return 0;
  if (a === b) return 1;

  const longest = Math.max(a.length, b.length);
  return 1 - editDistance(a, b) / longest;
}

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversineMetres(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): number {
  const earthRadiusM = 6_371_008.8;

  const deltaLat = toRadians(to.latitude - from.latitude);
  const deltaLon = toRadians(to.longitude - from.longitude);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(from.latitude)) *
      Math.cos(toRadians(to.latitude)) *
      Math.sin(deltaLon / 2) ** 2;

  return 2 * earthRadiusM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** `business.duplicate_thresholds` — configuration, never constants. */
export const DuplicateThresholdsSchema = z
  .object({
    /** How alike two folded names must be before name is a signal at all. */
    nameSimilarity: z.number().min(0).max(1),
    /** How close two pins must be before proximity is a signal. */
    distanceM: z.int().min(1).max(100_000),
    /** At or above this score a submission is refused outright. */
    autoRejectScore: z.number().min(0).max(1),
    /** At or above this score it goes to a human instead of straight through. */
    reviewScore: z.number().min(0).max(1),
  })
  .strict()
  .refine((value) => value.autoRejectScore >= value.reviewScore, {
    message: 'autoRejectScore must be at least reviewScore',
    path: ['autoRejectScore'],
  });
export type DuplicateThresholds = z.infer<typeof DuplicateThresholdsSchema>;

/** The half of a listing duplicate detection compares. */
export interface DuplicateCandidate {
  readonly name: string;
  readonly coordinates?: { latitude: number; longitude: number } | null | undefined;
  readonly phone?: string | null | undefined;
}

export interface DuplicateSignals {
  readonly nameSimilarity: number;
  readonly distanceM: number | null;
  readonly phoneMatches: boolean;
}

export interface DuplicateScore {
  readonly score: number;
  readonly signals: DuplicateSignals;
  readonly verdict: 'distinct' | 'review' | 'duplicate';
}

/**
 * Feature map §8's duplicate-detection engine: "name + geo + phone similarity".
 *
 * The shape of the rule, stated once so it can be argued with:
 *
 *  - **A matching phone is decisive on its own.** Two listings reachable on one
 *    number are one business or a hijack attempt, and either is a human's
 *    problem rather than a new row. It scores `1`.
 *  - **Name and proximity are a conjunction, not a sum.** A common name in
 *    another city is not a duplicate and neither is an unrelated shop next
 *    door; only the two together are. So the score is the name similarity
 *    *attenuated* by distance rather than added to it.
 *  - **A candidate with no pin cannot be scored on proximity**, and falls back
 *    to name alone at a discount — enough to reach review, not enough to
 *    auto-reject. Refusing a listing because it shares a name with something
 *    somewhere would block every second café.
 */
export function scoreBusinessDuplicate(
  candidate: DuplicateCandidate,
  existing: DuplicateCandidate,
  thresholds: DuplicateThresholds,
): DuplicateScore {
  const similarity = nameSimilarity(candidate.name, existing.name);

  const phoneMatches =
    candidate.phone != null && existing.phone != null && candidate.phone === existing.phone;

  const distanceM =
    candidate.coordinates != null && existing.coordinates != null
      ? haversineMetres(candidate.coordinates, existing.coordinates)
      : null;

  const signals: DuplicateSignals = { nameSimilarity: similarity, distanceM, phoneMatches };

  if (phoneMatches) return { score: 1, signals, verdict: 'duplicate' };

  let score: number;
  if (similarity < thresholds.nameSimilarity) {
    // Different names. Proximity alone says nothing — a street has many shops.
    score = 0;
  } else if (distanceM === null) {
    // Name only. Two thirds of the similarity, which reaches a review at the
    // catalogued thresholds and never reaches an automatic refusal.
    score = similarity * (2 / 3);
  } else if (distanceM <= thresholds.distanceM) {
    // Close enough to be the same place. Full similarity, tapering with
    // distance so a match across the car park scores below one next door.
    score = similarity * (1 - (distanceM / thresholds.distanceM) * 0.15);
  } else {
    // Same name, another part of town: a branch, not a duplicate.
    score = 0;
  }

  const verdict: DuplicateScore['verdict'] =
    score >= thresholds.autoRejectScore
      ? 'duplicate'
      : score >= thresholds.reviewScore
        ? 'review'
        : 'distinct';

  return { score, signals, verdict };
}

/** The strongest match among a set of candidates, or `undefined` if none reaches review. */
export function strongestDuplicate<T extends DuplicateCandidate & { id: string }>(
  candidate: DuplicateCandidate,
  existing: readonly T[],
  thresholds: DuplicateThresholds,
): { match: T; score: DuplicateScore } | undefined {
  let best: { match: T; score: DuplicateScore } | undefined;

  for (const row of existing) {
    const score = scoreBusinessDuplicate(candidate, row, thresholds);
    if (score.verdict === 'distinct') continue;
    if (best === undefined || score.score > best.score.score) best = { match: row, score };
  }

  return best;
}

/**
 * One scored candidate, as the submission queue shows it (`BIZ-2`).
 *
 * `scoreBusinessDuplicate` answers a score, its three signals and a verdict;
 * this is that plus the listing it is about, so the console can say *why* two
 * rows were matched rather than showing an id and a number. The signals travel
 * deliberately: "the names are 0.91 alike and the pins are 40 m apart" is a
 * thing an operator can act on, and "0.87" on its own is not.
 *
 * A read shape, and only a read: nothing about a suggestion is stored. The
 * stored fields are `duplicate_of_id` and `duplicate_score` on the submission,
 * written once at intake; this is recomputed at the current thresholds, which
 * is the point — an operator who tightened `business.duplicate_thresholds` this
 * morning must see what the rule says now.
 */
export const DuplicateSuggestionSchema = z
  .object({
    businessId: IdSchema,
    name: z.string(),
    slug: z.string(),
    status: BusinessStatusSchema,
    score: z.number().min(0).max(1),
    verdict: z.enum(['distinct', 'review', 'duplicate']),
    nameSimilarity: z.number().min(0).max(1),
    /** Metres between the pins, or `null` when either side has none. */
    distanceM: z.number().min(0).nullable(),
    phoneMatches: z.boolean(),
    /** True for the candidate recorded on the submission row at intake. */
    recordedAtIntake: z.boolean(),
  })
  .strict();
export type DuplicateSuggestion = z.infer<typeof DuplicateSuggestionSchema>;

/*
 * ---------------------------------------------------------------------------
 * Attribute answers — TAX-3, per listing
 * ---------------------------------------------------------------------------
 */

/** Why an attribute answer was refused. */
export const ATTRIBUTE_VALUE_REJECTIONS = [
  'wrong_type',
  'unknown_option',
  'not_a_list',
  'too_long',
] as const;
export type AttributeValueRejection = (typeof ATTRIBUTE_VALUE_REJECTIONS)[number];

/** How long a free-text attribute answer may be. */
export const ATTRIBUTE_TEXT_MAX_LENGTH = 500;

/**
 * Is this a legal answer to that attribute?
 *
 * `TAX-3` gives an attribute one of five types and an administrator adds
 * attributes at runtime, so this cannot be a schema — the shape is only known
 * once the catalogue row is in hand. It is the same arrangement
 * `validateProfileFieldValue` has against `profile_fields`, and it is here
 * rather than in `taxonomy.ts` because *answering* an attribute is what a
 * listing does; defining one is P16's.
 *
 * A select answer names **option ids**, never labels: an administrator renaming
 * "Wheelchair accessible" must not silently unset it on every listing.
 */
export function validateAttributeValue(
  attribute: Pick<AttributeWithOptions, 'type' | 'options'>,
  value: unknown,
): AttributeValueRejection | null {
  const optionIds = new Set(attribute.options.map((option) => option.id));

  switch (attribute.type satisfies AttributeType) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'wrong_type';

    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'wrong_type';

    case 'text':
      if (typeof value !== 'string') return 'wrong_type';
      return value.length > ATTRIBUTE_TEXT_MAX_LENGTH ? 'too_long' : null;

    case 'single_select':
      if (typeof value !== 'string') return 'wrong_type';
      return optionIds.has(value) ? null : 'unknown_option';

    case 'multi_select': {
      if (!Array.isArray(value)) return 'not_a_list';
      if (value.length > optionIds.size) return 'too_long';
      for (const entry of value) {
        if (typeof entry !== 'string') return 'wrong_type';
        if (!optionIds.has(entry)) return 'unknown_option';
      }
      return null;
    }
  }
}

/*
 * ---------------------------------------------------------------------------
 * Coordinate validation — feature map §8
 * ---------------------------------------------------------------------------
 */

/** Why a pin was refused. `null` means it was accepted. */
export const COORDINATE_REJECTIONS = ['out_of_range', 'null_island', 'outside_location'] as const;
export type CoordinateRejection = (typeof COORDINATE_REJECTIONS)[number];

/**
 * §8's "coordinate validation" — the part that needs no database.
 *
 * Two of the three checks are here. `out_of_range` is the schema's, restated so
 * a caller that bypassed the schema still cannot store a pin at latitude 200.
 * `null_island` is `(0, 0)`, which is in the Gulf of Guinea and is what a form
 * submits when the map never loaded — the single most common bad pin, and the
 * one that would otherwise put a shop in the Atlantic and into every "near me"
 * search run from a browser with no location.
 *
 * The third, `outside_location`, needs PostGIS and is applied in `apps/api`:
 * `expectedLocationId` is passed here only so the caller can see all three
 * refusals as one vocabulary.
 */
export function validateBusinessCoordinates(coordinates: {
  latitude: number;
  longitude: number;
}): CoordinateRejection | null {
  const { latitude, longitude } = coordinates;

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return 'out_of_range';
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return 'out_of_range';
  if (Math.abs(latitude) < 1e-7 && Math.abs(longitude) < 1e-7) return 'null_island';

  return null;
}

/*
 * ---------------------------------------------------------------------------
 * Submissions, reports and verifications — the wire shapes
 * ---------------------------------------------------------------------------
 */

/**
 * What each submission kind carries.
 *
 * A discriminated union rather than an open bag, so the API can tell a claim
 * missing its evidence from a relocation missing its address at the boundary
 * rather than three services later.
 */
export const AddBusinessPayloadSchema = z
  .object({
    kind: z.literal('add'),
    name: z.string().trim().min(1).max(200),
    categoryIds: z.array(IdSchema).min(1).max(10),
    address: BusinessAddressSchema,
    coordinates: CoordinatesSchema,
    locationId: IdSchema.nullish(),
    phone: PhoneNumberSchema.nullish(),
    website: z.url().max(500).nullish(),
    /** Feature map §8's "email verify" — the address the token is sent to. */
    contactEmail: z.email().max(320),
  })
  .strict();

export const ClaimBusinessPayloadSchema = z
  .object({
    kind: z.literal('claim'),
    businessId: IdSchema,
    contactEmail: z.email().max(320),
    /** Why this person is the owner: media ids of documents, plus a statement. */
    evidenceMediaIds: z.array(IdSchema).max(10),
    statement: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const TransferOwnershipPayloadSchema = z
  .object({
    kind: z.literal('transfer'),
    businessId: IdSchema,
    /** The account the listing moves to. It must already exist. */
    toUserId: IdSchema,
    statement: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const RelinquishOwnershipPayloadSchema = z
  .object({
    kind: z.literal('relinquish'),
    businessId: IdSchema,
    statement: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const NameChangePayloadSchema = z
  .object({
    kind: z.literal('name_change'),
    businessId: IdSchema,
    name: z.string().trim().min(1).max(200),
    statement: z.string().trim().min(1).max(2_000).nullish(),
  })
  .strict();

/**
 * `BIZ-7`'s rebrand and relocation.
 *
 * `preferredOutcome` is what the business is asking for and `decision` on the
 * approval is what an administrator decided — feature map §8's "new-listing vs
 * existing decision". They are two fields because they are two opinions, and
 * collapsing them would lose the fact that the business asked for one thing and
 * got the other.
 */
export const REBRAND_OUTCOMES = ['update_existing', 'new_listing'] as const;
export const RebrandOutcomeSchema = z.enum(REBRAND_OUTCOMES);
export type RebrandOutcome = z.infer<typeof RebrandOutcomeSchema>;

export const RebrandPayloadSchema = z
  .object({
    kind: z.literal('rebrand'),
    businessId: IdSchema,
    name: z.string().trim().min(1).max(200),
    categoryIds: z.array(IdSchema).max(10).optional(),
    preferredOutcome: RebrandOutcomeSchema,
    statement: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const RelocationPayloadSchema = z
  .object({
    kind: z.literal('relocation'),
    businessId: IdSchema,
    address: BusinessAddressSchema,
    coordinates: CoordinatesSchema,
    locationId: IdSchema.nullish(),
    preferredOutcome: RebrandOutcomeSchema,
    statement: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const BusinessSubmissionPayloadSchema = z.discriminatedUnion('kind', [
  AddBusinessPayloadSchema,
  ClaimBusinessPayloadSchema,
  TransferOwnershipPayloadSchema,
  RelinquishOwnershipPayloadSchema,
  NameChangePayloadSchema,
  RebrandPayloadSchema,
  RelocationPayloadSchema,
]);
export type BusinessSubmissionPayload = z.infer<typeof BusinessSubmissionPayloadSchema>;

/** The kinds that require the submitter to prove an email address before review. */
export const EMAIL_VERIFIED_SUBMISSION_KINDS: readonly BusinessSubmissionKind[] = ['add', 'claim'];

/** A submission as the queue and the submitter's own list render it. */
export const BusinessSubmissionSchema = z
  .object({
    id: IdSchema,
    kind: BusinessSubmissionKindSchema,
    businessId: IdSchema.nullable(),
    submittedBy: IdSchema.nullable(),
    status: SubmissionStatusSchema,
    payload: z.unknown(),
    duplicateOfId: IdSchema.nullable(),
    duplicateScore: z.number().nullable(),
    decisionNote: z.string().nullable(),
    decidedBy: IdSchema.nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
    emailVerifiedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type BusinessSubmission = z.infer<typeof BusinessSubmissionSchema>;

/** An administrator's decision on one submission. */
export const SubmissionDecisionSchema = z
  .object({
    status: z.enum(['approved', 'rejected', 'needs_info']),
    note: z.string().trim().min(1).max(2_000).nullish(),
    /** Feature map §8's new-listing-vs-existing call, on a rebrand or relocation. */
    outcome: RebrandOutcomeSchema.nullish(),
    /** On a duplicate decision: which listing this one is a duplicate of. */
    duplicateOfId: IdSchema.nullish(),
  })
  .strict();
export type SubmissionDecision = z.infer<typeof SubmissionDecisionSchema>;

export const BusinessReportSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    kind: BusinessReportKindSchema,
    reporterUserId: IdSchema.nullable(),
    status: BusinessReportStatusSchema,
    payload: z.unknown(),
    resolution: z.string().nullable(),
    /** The Trust & Safety case P25 opens from this report. Null until it does. */
    caseId: IdSchema.nullable(),
    decidedBy: IdSchema.nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type BusinessReport = z.infer<typeof BusinessReportSchema>;

/**
 * What a report says.
 *
 * A suggested edit carries the fields it proposes — the same shape a `PATCH`
 * would take — so an administrator working the edit-review queue can apply it
 * rather than retype it.
 */
export const BusinessReportPayloadSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('duplicate'),
      duplicateOfId: IdSchema,
      note: z.string().trim().min(1).max(2_000).nullish(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('fraud'),
      reason: z.string().trim().min(1).max(2_000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('suggested_edit'),
      changes: BusinessWriteSchema,
      note: z.string().trim().min(1).max(2_000).nullish(),
    })
    .strict(),
]);
export type BusinessReportPayload = z.infer<typeof BusinessReportPayloadSchema>;

export const VerificationSchema = z
  .object({
    id: IdSchema,
    subjectType: VerificationSubjectTypeSchema,
    subjectId: IdSchema,
    kind: VerificationKindSchema,
    status: VerificationStatusSchema,
    documentMediaIds: z.array(IdSchema),
    reference: z.string().nullable(),
    submittedBy: IdSchema.nullable(),
    note: z.string().nullable(),
    decidedBy: IdSchema.nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
    expiresAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type Verification = z.infer<typeof VerificationSchema>;

/** The most documents one verification request carries (the API's DTO says the same). */
export const VERIFICATION_DOCUMENTS_MAX = 10;

/*
 * ---------------------------------------------------------------------------
 * A licence, as fields (TASK-327 · `PAGE-2`, `VER-2`)
 *
 * A Verified License badge stands for a real document: a trade, the body that
 * issued it, where it is valid, its number and the day it runs out. The number
 * is the request's `reference` and the day its `expiresAt`; the other three
 * are these fields. They are what a reviewer checks against the document and
 * what a reader sees behind the badge.
 * ---------------------------------------------------------------------------
 */

export const LicenceDetailsSchema = z
  .object({
    /** What the licence permits: "Electrician", "General contractor". */
    trade: z.string().trim().min(1).max(120),
    /** The body that issued it. */
    issuingAuthority: z.string().trim().min(1).max(160),
    /** Where it is valid: a state, a province, a country — as the document says. */
    region: z.string().trim().min(1).max(120),
  })
  .strict();
export type LicenceDetails = z.infer<typeof LicenceDetailsSchema>;

export const VerificationSubmitSchema = z
  .object({
    kind: VerificationKindSchema,
    documentMediaIds: z.array(IdSchema).min(1).max(VERIFICATION_DOCUMENTS_MAX),
    /** A licence number, a registration number — whatever the kind is proved by. */
    reference: z.string().trim().min(1).max(120).nullish(),
    /** When the document itself expires; the badge expires with it. */
    expiresAt: IsoDateTimeSchema.nullish(),
    /** TASK-327 · a licence's own fields. Only a `license` request carries them. */
    licence: LicenceDetailsSchema.nullish(),
  })
  .strict();
export type VerificationSubmit = z.infer<typeof VerificationSubmitSchema>;

/**
 * What the API refuses about a request's licence fields.
 *
 * Only what can never be right: licence fields on a request that is not for a
 * licence. The fields themselves stay optional on the wire — a reviewer may
 * read the expiry off the document and set it with the decision, as before —
 * and {@link licenceFormProblems} is what a form asks for.
 */
export function licenceSubmitProblems(
  input: Pick<VerificationSubmit, 'kind' | 'licence'>,
): FieldError[] {
  return input.kind === 'license' || input.licence == null
    ? []
    : [
        {
          path: 'licence',
          code: 'not_a_licence',
          message: 'Only a licence request carries licence details.',
        },
      ];
}

/**
 * What a licence form is missing, as field problems: the trade, the issuing
 * authority, the region, the number, and an expiry that has not passed. A
 * badge with none of them is one nobody can check and that never lapses, so
 * the dashboard asks for all five before it sends anything. Each problem's
 * `path` is the request field the box feeds (`expiresAt` for the day typed).
 */
export function licenceFormProblems(
  input: {
    readonly trade: string;
    readonly issuingAuthority: string;
    readonly region: string;
    readonly reference: string;
    /** A calendar day, `YYYY-MM-DD`, or empty. */
    readonly expiresOn: string;
  },
  today: string,
): FieldError[] {
  const problems: FieldError[] = [];
  const required = (path: string, value: string, message: string): void => {
    if (value.trim().length === 0) problems.push({ path, code: 'required', message });
  };
  required('trade', input.trade, 'Say what the licence is for.');
  required('issuingAuthority', input.issuingAuthority, 'Say who issued it.');
  required('region', input.region, 'Say where it is valid.');
  required('reference', input.reference, 'Enter the licence number.');
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.expiresOn)) {
    problems.push({
      path: 'expiresAt',
      code: 'required',
      message: 'Enter the day the licence expires.',
    });
  } else if (input.expiresOn <= today) {
    problems.push({
      path: 'expiresAt',
      code: 'expired',
      message: 'That licence has already expired.',
    });
  }
  return problems;
}

/** `GET /businesses/:id/licence` — what a reader sees behind the Verified License badge. */
export const PublicLicenceSchema = z
  .object({
    trade: z.string(),
    issuingAuthority: z.string(),
    region: z.string(),
    /** The licence number, a public record a customer can check with the issuer. */
    number: z.string().nullable(),
    /** The day it runs out. The badge goes with it unless a newer one is approved. */
    expiresAt: IsoDateTimeSchema.nullable(),
    verifiedAt: IsoDateTimeSchema,
  })
  .strict();
export type PublicLicence = z.infer<typeof PublicLicenceSchema>;

/** The route's whole answer: `licence` is `null` when there is no badge or nothing to show behind it. */
export const PublicLicenceReadSchema = z
  .object({ licence: PublicLicenceSchema.nullable() })
  .strict();
export type PublicLicenceRead = z.infer<typeof PublicLicenceReadSchema>;

/** `GET /admin/verifications/:id/licence` — what a reviewer checks the document against. */
export const LicenceDetailsReadSchema = z
  .object({ licence: LicenceDetailsSchema.nullable() })
  .strict();
export type LicenceDetailsRead = z.infer<typeof LicenceDetailsReadSchema>;

/**
 * The day a licence's owner is warned, `noticeDays` before it runs out, as a
 * UTC calendar day — or `null` when no warning is configured.
 */
export function licenceNoticeDay(today: string, noticeDays: number): string | null {
  if (!Number.isInteger(noticeDays) || noticeDays <= 0) return null;
  return new Date(Date.parse(`${today}T00:00:00Z`) + noticeDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/*
 * ---------------------------------------------------------------------------
 * Organizer verification — the account's own view (TASK-094b · `VER-2`)
 * ---------------------------------------------------------------------------
 */

/**
 * `GET` and `POST /me/verification/organizer` (P70). The row as its subject
 * sees it: who submitted it is the reader, and who decided it is the
 * moderator's name the queue keeps to itself, so neither is on the wire.
 */
export const OrganizerVerificationSchema = VerificationSchema.omit({
  submittedBy: true,
  decidedBy: true,
}).extend({ subjectType: z.literal('user'), kind: z.literal('organizer') });
export type OrganizerVerification = z.infer<typeof OrganizerVerificationSchema>;

/** `GET /me/verification/organizer` answers a bare array, newest first. */
export const OrganizerVerificationListSchema = z.array(OrganizerVerificationSchema);

/** `POST /me/verification/organizer` — the kind is the route's, so the body has none. */
export const OrganizerVerificationSubmitSchema = VerificationSubmitSchema.omit({ kind: true });
export type OrganizerVerificationSubmit = z.infer<typeof OrganizerVerificationSubmitSchema>;

/** Where an account stands, as a screen draws it. */
export type OrganizerVerificationStanding =
  | { readonly state: 'none'; readonly latest: null; readonly canSubmit: true }
  | {
      readonly state: 'pending' | 'approved' | 'rejected' | 'expired';
      readonly latest: OrganizerVerification;
      readonly canSubmit: boolean;
    };

/**
 * The account's organizer standing from its own requests.
 *
 * The **newest** request decides, whatever order the rows arrive in. An
 * approval whose `expiresAt` has passed reads as `expired` at `now` even
 * before the sweep has rewritten the row (P86c: a held thing is judged by the
 * instant, not the status). A new request may be filed unless one is pending
 * — the API's own refusal (`already_pending`, 409) — so a rejected, expired or
 * even approved account can file again (a new document for a lapsing badge).
 */
export function organizerVerificationStanding(
  rows: readonly OrganizerVerification[],
  now: Date,
): OrganizerVerificationStanding {
  const pending = rows.some((row) => row.status === 'pending');
  // `.sort()` on a copy, not `.toSorted()`: the phone calls this during render
  // (TASK-094i) and Hermes has none of the ES2023 change-by-copy methods — the
  // first device run crashed the screen with "undefined is not a function".
  const newestFirst = [...rows];
  newestFirst.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const latest = newestFirst[0];
  if (latest === undefined) return { state: 'none', latest: null, canSubmit: true };
  const lapsed =
    latest.status === 'approved' &&
    latest.expiresAt !== null &&
    Date.parse(latest.expiresAt) <= now.getTime();
  return { state: lapsed ? 'expired' : latest.status, latest, canSubmit: !pending };
}

export const VerificationDecisionSchema = z
  .object({
    status: z.enum(['approved', 'rejected']),
    note: z.string().trim().min(1).max(2_000).nullish(),
    expiresAt: IsoDateTimeSchema.nullish(),
  })
  .strict();
export type VerificationDecision = z.infer<typeof VerificationDecisionSchema>;

/*
 * ---------------------------------------------------------------------------
 * Venue search — BIZ-4
 * ---------------------------------------------------------------------------
 */

/**
 * `GET /businesses/venues?q=&near=` — the search an event form runs (`EVT-4`).
 *
 * Answered from `business_index` since P44, with PostgreSQL as the fallback
 * when the index is unreachable, and each result carries an availability hint
 * for the slot the organizer named. The query shape only grew, so neither move
 * changed an existing caller.
 */
export const VenueSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(200).optional(),
    /** `lat,lon`, as the geo module's radius search already spells it. */
    near: CoordinatesSchema.optional(),
    radiusKm: z.number().positive().max(500).optional(),
    /** Only venues that seat at least this many. */
    minCapacity: z.int().min(1).max(1_000_000).optional(),
    categoryId: IdSchema.optional(),
    /** TASK-240 (q1347): only venues that offer this venue type. */
    venueTypeId: IdSchema.optional(),
    limit: z.int().min(1).max(100).optional(),
    cursor: z.string().max(500).optional(),
    /**
     * P44 · `EVT-4`. The slot the organizer has in mind. With it, every result
     * carries an availability *hint* (`evaluateVenueAvailability`); without it,
     * `availability` is null. Never a filter: the venue decides each request.
     */
    startsAt: IsoDateTimeSchema.optional(),
    durationMin: z.int().min(1).max(10_080).optional(),
    partySize: z.int().min(1).max(1_000_000).optional(),
  })
  .strict();
export type VenueSearchQuery = z.infer<typeof VenueSearchQuerySchema>;

export const VenueResultSchema = z
  .object({
    id: IdSchema,
    slug: z.string(),
    name: z.string(),
    coordinates: CoordinatesSchema.nullable(),
    distanceM: z.number().nullable(),
    venueCapacity: z.int().min(1).nullable(),
    venuePricing: VenuePricingSchema.nullable(),
    priceLevel: PriceLevelSchema.nullable(),
    categoryIds: z.array(IdSchema),
    badges: z.array(BusinessBadgeSchema),
    /** P44. Present exactly when the query named a `startsAt`. */
    availability: VenueAvailabilityHintSchema.nullable(),
    /** TASK-240 (q1347): the venue types it offers. Defaulted for the release before. */
    venueTypes: z.array(VenueTypeSummarySchema).default([]),
    /** TASK-241e (`BIZ-9`): listed, claimed, verified or licensed — with `venue_tiers` on. */
    tier: z.enum(['listed', 'claimed', 'verified', 'licensed']).optional(),
    /**
     * TASK-241f (`BIZ-10`): false for a place an event is only held at (location
     * only, or unclaimed while tiers are on) — no request is ever made to it.
     * Absent: bookable, as before.
     */
    bookable: z.boolean().optional(),
  })
  .strict();
export type VenueResult = z.infer<typeof VenueResultSchema>;

/*
 * ---------------------------------------------------------------------------
 * The dashboard's own reads — `CFG-2`, feature map §7, §38
 * ---------------------------------------------------------------------------
 */

/**
 * One row of `GET /me/businesses` — a listing the caller works at.
 *
 * ## Why this could not be answered by anything that already existed
 *
 * `GET /me/roles` **flattens scope on purpose**: it answers "what may this
 * account do at all", and `permissionsForGrants` has already applied each
 * grant's own scope by the time it returns. That is the right answer for a
 * console whose every screen is platform-wide, and the wrong one for a
 * dashboard whose first question is *which* listing — a Manager at three
 * locations and a Billing Only member at a fourth get one undifferentiated
 * permission list, which cannot draw a location switcher.
 *
 * `BusinessStore.businessesOwnedBy` cannot either: it reads `owner_user_id`,
 * so it knows the owner and none of the seven other business roles.
 *
 * ## `permissions` is per business, and that is the point
 *
 * The dashboard renders a control by asking for a permission **at this
 * listing**, never by naming a role — the same rule `apps/admin` follows and
 * the same rule CLAUDE.md states for plans. `roles` is here for the header
 * badge and for a support screenshot, not for a branch.
 *
 * Scope is still re-asked at the API on every call: `RbacService.can(userId,
 * permission, scopeId)` is the authorisation, and a client's opinion about
 * scope is not one.
 */
export const MyBusinessSchema = z
  .object({
    id: IdSchema,
    slug: z.string(),
    name: z.string(),
    status: BusinessStatusSchema,
    /** Enough of the address to tell two locations of one chain apart. */
    locality: z.string().nullable(),
    region: z.string().nullable(),
    country: CountryCodeSchema.nullable(),
    venueCapable: z.boolean(),
    claimedAt: IsoDateTimeSchema.nullable(),
    verifiedAt: IsoDateTimeSchema.nullable(),
    licenseVerifiedAt: IsoDateTimeSchema.nullable(),
    /** Business-scoped role keys held **at this listing**. */
    roles: z.array(z.string()),
    /** What those roles confer **here**. The dashboard gates on these. */
    permissions: z.array(z.string()),
    /**
     * True when the caller is `businesses.owner_user_id`.
     *
     * Separate from holding `business.owner`, because the two can differ: a
     * claim grants the role and sets the column in one transaction, but an
     * ownership transfer moves the column while the outgoing owner's grant is
     * revoked afterwards, and a dashboard that conflated them would show the
     * wrong person as the owner for as long as that takes.
     */
    isOwner: z.boolean(),
  })
  .strict();
export type MyBusiness = z.infer<typeof MyBusinessSchema>;

export const MyBusinessesSchema = z.object({ items: z.array(MyBusinessSchema) }).strict();
export type MyBusinesses = z.infer<typeof MyBusinessesSchema>;
