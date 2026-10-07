/**
 * Email & newsletter advertising — sponsored units inside JEIGER's own emails
 * to free members (P106e · `MON-3` "syndicated and email ads"; feature map
 * §39 "Email & newsletter advertising": "email ad inventory, slot manager,
 * frequency caps, suppression for premium members, reporting"; ADR-166).
 *
 * ## The shape
 *
 * - A **slot** is one position (`top`, `bottom`) in one email template whose
 *   sender asks the ads module for its units (`EMAIL_AD_TEMPLATES`). The
 *   Super Admin opens and closes slots — the slot manager.
 * - A **booking** is a business's approved auction campaign running in one
 *   slot for a span of dates, up to a number of sends, at the `ad_email`
 *   per-thousand price fixed when it was requested. The campaign's reviewed
 *   creative is what the email shows, so no second creative is moderated;
 *   the booking itself is reviewed, because it reaches inboxes.
 * - A **fill** decides, for one page of one send, which recipient gets which
 *   booking in which slot: premium members (whose plan grants `ads.free`) get
 *   nothing, nobody gets more than `ads.email.frequency_cap` units in its
 *   window, no booking passes its sends, and one email never carries the same
 *   advertiser twice. That decision is {@link allocateEmailAds}, pure.
 *
 * ## What it never does
 *
 * A booking promotes a page **on JEIGER** (q503): the unit's link is the
 * campaign subject's own page with a click token, never an external URL. The
 * token names a send group (many recipients), never a person, so a click
 * cannot say who clicked.
 */

import { z } from 'zod';

import { AdCtaSchema } from './ad-tracking.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabulary
 * ---------------------------------------------------------------------------
 */

/**
 * The templates whose sender asks `EMAIL_ADS` for its units. Only a sender that
 * asks can carry an ad: the dispatcher renders in `notification-worker`,
 * which composes no ads module, so the decision is made where the send is
 * triggered. `marketing.campaign` is the newsletter — a platform campaign to
 * people who opted in to marketing.
 */
export const EMAIL_AD_TEMPLATES = ['marketing.campaign'] as const;
export const EmailAdTemplateSchema = z.enum(EMAIL_AD_TEMPLATES);
export type EmailAdTemplate = z.infer<typeof EmailAdTemplateSchema>;

export function isEmailAdTemplate(templateKey: string): templateKey is EmailAdTemplate {
  return (EMAIL_AD_TEMPLATES as readonly string[]).includes(templateKey);
}

/** Where in the email a slot sits; also the order a fill offers them in. */
export const EMAIL_AD_POSITIONS = ['top', 'bottom'] as const;
export const EmailAdPositionSchema = z.enum(EMAIL_AD_POSITIONS);
export type EmailAdPosition = z.infer<typeof EmailAdPositionSchema>;

/** `draft` is being set up, `open` is sold and filled, `closed` is neither. */
export const EMAIL_AD_SLOT_STATUSES = ['draft', 'open', 'closed'] as const;
export const EmailAdSlotStatusSchema = z.enum(EMAIL_AD_SLOT_STATUSES);
export type EmailAdSlotStatus = z.infer<typeof EmailAdSlotStatusSchema>;

export const EMAIL_AD_BOOKING_STATUSES = [
  'in_review',
  'approved',
  'rejected',
  'cancelled',
] as const;
export const EmailAdBookingStatusSchema = z.enum(EMAIL_AD_BOOKING_STATUSES);
export type EmailAdBookingStatus = z.infer<typeof EmailAdBookingStatusSchema>;

/** Who moves a booking: an administrator decides it, the business may cancel it. */
export const EMAIL_AD_BOOKING_TRANSITIONS: Readonly<
  Record<EmailAdBookingStatus, readonly EmailAdBookingStatus[]>
> = {
  in_review: ['approved', 'rejected', 'cancelled'],
  approved: ['cancelled'],
  rejected: [],
  cancelled: [],
};

export function canTransitionEmailBooking(
  from: EmailAdBookingStatus,
  to: EmailAdBookingStatus,
): boolean {
  return EMAIL_AD_BOOKING_TRANSITIONS[from].includes(to);
}

/** Bounds of a request — validation, not product rules: the price is `ad_email`'s. */
export const EMAIL_AD_BOOKING_MAX_DAYS = 90;
export const EMAIL_AD_MIN_SENDS = 1000;
export const EMAIL_AD_MAX_SENDS = 10_000_000;
export const EMAIL_AD_SLOT_NAME_MAX = 80;
export const EMAIL_AD_NOTE_MAX = 500;

/** The query parameter the unit's link carries its click token in. */
export const EMAIL_AD_CLICK_PARAM = 'eac';

/*
 * ---------------------------------------------------------------------------
 * Config — `ads.email.frequency_cap`
 * ---------------------------------------------------------------------------
 */

/**
 * At most `maxAds` units to one person in any `windowDays`. No document states
 * either number, so the key has **no default** and an unset cap fills nothing
 * (PRD §12 q1124).
 */
export const EmailAdFrequencyCapSchema = z
  .object({
    maxAds: z.int().min(1).max(50),
    windowDays: z.int().min(1).max(30),
  })
  .strict();
export type EmailAdFrequencyCap = z.infer<typeof EmailAdFrequencyCapSchema>;

/*
 * ---------------------------------------------------------------------------
 * Requests
 * ---------------------------------------------------------------------------
 */

const LocalDateSchema = z.iso.date();
const NoteSchema = z.string().trim().max(EMAIL_AD_NOTE_MAX);

export const EmailAdSlotWriteSchema = z
  .object({
    templateKey: EmailAdTemplateSchema,
    position: EmailAdPositionSchema,
    name: z.string().trim().min(1).max(EMAIL_AD_SLOT_NAME_MAX),
  })
  .strict();
export type EmailAdSlotWrite = z.infer<typeof EmailAdSlotWriteSchema>;

export const EmailAdSlotPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(EMAIL_AD_SLOT_NAME_MAX).optional(),
    status: EmailAdSlotStatusSchema.optional(),
  })
  .strict()
  .refine((patch) => patch.name !== undefined || patch.status !== undefined, {
    message: 'Change the name or the status.',
  });
export type EmailAdSlotPatch = z.infer<typeof EmailAdSlotPatchSchema>;

/** Whole days from `from` to `to`, both included. */
export function emailAdSpanDays(from: string, to: string): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

export const EmailAdBookingRequestSchema = z
  .object({
    slotId: IdSchema,
    campaignId: IdSchema,
    startsOn: LocalDateSchema,
    endsOn: LocalDateSchema,
    maxSends: z.int().min(EMAIL_AD_MIN_SENDS).max(EMAIL_AD_MAX_SENDS),
  })
  .strict()
  .superRefine((request, context) => {
    const days = emailAdSpanDays(request.startsOn, request.endsOn);
    if (days < 1) {
      context.addIssue({
        code: 'custom',
        path: ['endsOn'],
        message: 'A booking ends on or after the day it starts.',
      });
    } else if (days > EMAIL_AD_BOOKING_MAX_DAYS) {
      context.addIssue({
        code: 'custom',
        path: ['endsOn'],
        message: `A booking runs for at most ${EMAIL_AD_BOOKING_MAX_DAYS} days.`,
      });
    }
  });
export type EmailAdBookingRequest = z.infer<typeof EmailAdBookingRequestSchema>;

export const EmailAdDecisionSchema = z.object({ note: NoteSchema.optional() }).strict();
export type EmailAdDecision = z.infer<typeof EmailAdDecisionSchema>;

/** A rejection says why: the business reads it. */
export const EmailAdRejectionSchema = z.object({ note: NoteSchema.min(1) }).strict();
export type EmailAdRejection = z.infer<typeof EmailAdRejectionSchema>;

export const EmailAdClickSchema = z.object({ token: IdSchema }).strict();
export type EmailAdClick = z.infer<typeof EmailAdClickSchema>;

/*
 * ---------------------------------------------------------------------------
 * Money
 * ---------------------------------------------------------------------------
 */

/**
 * What `sends` cost at a per-thousand price, rounded down once — the ads
 * module's rule: an advertiser is never charged for a fraction (P79).
 */
export function emailAdChargeOf(pricePerThousandMinor: number, sends: number): number {
  if (!Number.isInteger(pricePerThousandMinor) || pricePerThousandMinor < 0) {
    throw new RangeError(`A price must be a non-negative integer, got ${pricePerThousandMinor}`);
  }
  if (!Number.isInteger(sends) || sends < 0) {
    throw new RangeError(`Sends must be a non-negative integer, got ${sends}`);
  }
  return Math.floor((pricePerThousandMinor * sends) / 1000);
}

/** Whether a booking may be filled on a UTC day. */
export function emailBookingLiveOn(
  booking: {
    readonly status: EmailAdBookingStatus;
    readonly startsOn: string;
    readonly endsOn: string;
    readonly sends: number;
    readonly maxSends: number;
  },
  day: string,
): boolean {
  return (
    booking.status === 'approved' &&
    booking.startsOn <= day &&
    day <= booking.endsOn &&
    booking.sends < booking.maxSends
  );
}

/*
 * ---------------------------------------------------------------------------
 * The fill — who gets which booking
 * ---------------------------------------------------------------------------
 */

export interface EmailAdAllocationBooking {
  readonly id: string;
  readonly position: EmailAdPosition;
  /** One advertiser per email: a business id, or any key that names the buyer. */
  readonly advertiserKey: string;
  /** Sends still sellable — `maxSends - sends`, at most. */
  readonly remaining: number;
  /** Sends so far and the most it may make, for the rotation. */
  readonly delivered: number;
  readonly maxSends: number;
}

export interface EmailAdAllocationRecipient {
  readonly key: string;
  /** Their plan grants `ads.free` (or it could not be asked: fail toward showing less). */
  readonly premium: boolean;
  /** Units they already received inside the cap's window. */
  readonly recent: number;
}

export interface EmailAdSlotCounts {
  readonly considered: number;
  readonly filled: number;
  readonly suppressedPremium: number;
  readonly capped: number;
  readonly unfilled: number;
}

export interface EmailAdAllocation {
  /** Recipient key → position → booking id. A recipient given nothing is absent. */
  readonly assignments: ReadonlyMap<string, Readonly<Partial<Record<EmailAdPosition, string>>>>;
  /** For every open position. */
  readonly counts: Readonly<Partial<Record<EmailAdPosition, EmailAdSlotCounts>>>;
}

/**
 * Decide one page of a send.
 *
 * For each recipient in order and each open position in `EMAIL_AD_POSITIONS`
 * order:
 *
 * 1. a premium member is suppressed in every slot;
 * 2. somebody already at `maxAds` units in the window is capped;
 * 3. otherwise the booking for that position with sends remaining, whose
 *    advertiser this email does not already carry, and which has delivered
 *    the smallest share of its sends so far (then the smaller id) is given —
 *    so concurrent bookings fill at the same pace and none starves;
 * 4. nothing left is `unfilled`.
 *
 * Total: every recipient is counted exactly once per open position.
 */
export function allocateEmailAds(input: {
  readonly positions: readonly EmailAdPosition[];
  readonly bookings: readonly EmailAdAllocationBooking[];
  readonly recipients: readonly EmailAdAllocationRecipient[];
  readonly cap: Pick<EmailAdFrequencyCap, 'maxAds'>;
}): EmailAdAllocation {
  const open = EMAIL_AD_POSITIONS.filter((position) => input.positions.includes(position));
  const counts = new Map<EmailAdPosition, { -readonly [K in keyof EmailAdSlotCounts]: number }>(
    open.map((position) => [
      position,
      { considered: 0, filled: 0, suppressedPremium: 0, capped: 0, unfilled: 0 },
    ]),
  );
  const state = input.bookings
    .filter((booking) => booking.remaining > 0 && booking.maxSends > 0)
    // A copy with a counter: the caller's bookings are not mutated.
    .map((booking) => Object.assign({}, booking, { given: 0 }));
  const assignments = new Map<string, Partial<Record<EmailAdPosition, string>>>();

  for (const recipient of input.recipients) {
    let room = Math.max(0, input.cap.maxAds - Math.max(0, recipient.recent));
    const carried = new Set<string>();
    const given: Partial<Record<EmailAdPosition, string>> = {};
    for (const position of open) {
      const tally = counts.get(position);
      if (tally === undefined) continue;
      tally.considered += 1;
      if (recipient.premium) {
        tally.suppressedPremium += 1;
        continue;
      }
      if (room <= 0) {
        tally.capped += 1;
        continue;
      }
      let best: (typeof state)[number] | undefined;
      for (const booking of state) {
        if (booking.position !== position) continue;
        if (booking.given >= booking.remaining) continue;
        if (carried.has(booking.advertiserKey)) continue;
        if (best === undefined || paceBefore(booking, best)) best = booking;
      }
      if (best === undefined) {
        tally.unfilled += 1;
        continue;
      }
      best.given += 1;
      room -= 1;
      carried.add(best.advertiserKey);
      given[position] = best.id;
      tally.filled += 1;
    }
    if (Object.keys(given).length > 0) assignments.set(recipient.key, given);
  }

  return { assignments, counts: Object.fromEntries(counts) };
}

/** The booking further behind on its sends goes first; the smaller id breaks a tie. */
function paceBefore(
  left: {
    readonly id: string;
    readonly delivered: number;
    readonly maxSends: number;
    readonly given: number;
  },
  right: {
    readonly id: string;
    readonly delivered: number;
    readonly maxSends: number;
    readonly given: number;
  },
): boolean {
  // Cross-multiplied so the comparison is exact in integers.
  const l = (left.delivered + left.given) * right.maxSends;
  const r = (right.delivered + right.given) * left.maxSends;
  if (l !== r) return l < r;
  return left.id < right.id;
}

/*
 * ---------------------------------------------------------------------------
 * What a template is handed — the `ads` variable
 * ---------------------------------------------------------------------------
 */

/** One unit as the email renders it. `url` is the subject's page on JEIGER with its click token. */
export const EmailAdUnitVariablesSchema = z.discriminatedUnion('shown', [
  z
    .object({
      shown: z.literal(true),
      headline: z.string(),
      body: z.string(),
      cta: AdCtaSchema,
      url: z.url(),
    })
    .strict(),
  z.object({ shown: z.literal(false) }).strict(),
]);
export type EmailAdUnitVariables = z.infer<typeof EmailAdUnitVariablesSchema>;

/**
 * The `ads` variable of an email-ad template: one entry per position, always
 * present — Handlebars runs strict, so copy guards each with
 * `{{#if ads.top.shown}}…{{/if}}` and never meets a missing field.
 */
export const EmailAdsVariablesSchema = z
  .object({ top: EmailAdUnitVariablesSchema, bottom: EmailAdUnitVariablesSchema })
  .strict();
export type EmailAdsVariables = z.infer<typeof EmailAdsVariablesSchema>;

export const NO_EMAIL_AD: EmailAdUnitVariables = { shown: false };
export const NO_EMAIL_ADS: EmailAdsVariables = { top: NO_EMAIL_AD, bottom: NO_EMAIL_AD };

/*
 * ---------------------------------------------------------------------------
 * Wire
 * ---------------------------------------------------------------------------
 */

export const EmailAdSlotSchema = z
  .object({
    id: IdSchema,
    templateKey: EmailAdTemplateSchema,
    position: EmailAdPositionSchema,
    name: z.string(),
    status: EmailAdSlotStatusSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type EmailAdSlot = z.infer<typeof EmailAdSlotSchema>;

export const EmailAdBookingSchema = z
  .object({
    id: IdSchema,
    slotId: IdSchema,
    campaignId: IdSchema,
    businessId: IdSchema,
    status: EmailAdBookingStatusSchema,
    startsOn: LocalDateSchema,
    endsOn: LocalDateSchema,
    maxSends: z.int().positive(),
    sends: z.int().nonnegative(),
    clicks: z.int().nonnegative(),
    currency: CurrencyCodeSchema,
    /** Fixed when it was requested; a later fee-schedule edit does not move it. */
    pricePerThousandMinor: MinorUnitsSchema.nonnegative(),
    /** What the sends so far cost, and what all of them would. */
    chargeSoFarMinor: MinorUnitsSchema.nonnegative(),
    maxChargeMinor: MinorUnitsSchema.nonnegative(),
    decisionNote: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    decidedAt: IsoDateTimeSchema.nullable(),
    cancelledAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type EmailAdBooking = z.infer<typeof EmailAdBookingSchema>;

/**
 * `GET /admin/ads/email/slots` — every slot, every status. Its own schema
 * since the console became its first reader (TASK-106n, the P101j rule).
 */
export const EmailAdSlotListSchema = z.object({ items: z.array(EmailAdSlotSchema) }).strict();
export type EmailAdSlotList = z.infer<typeof EmailAdSlotListSchema>;

/** `GET /admin/ads/email/bookings` — one offset page and the count it is a page of. */
export const EmailAdBookingPageSchema = z
  .object({ items: z.array(EmailAdBookingSchema), total: z.int().nonnegative() })
  .strict();
export type EmailAdBookingPage = z.infer<typeof EmailAdBookingPageSchema>;

export const EmailAdBookingDaySchema = z
  .object({ day: LocalDateSchema, sends: z.int().nonnegative(), clicks: z.int().nonnegative() })
  .strict();
export type EmailAdBookingDay = z.infer<typeof EmailAdBookingDaySchema>;

export const EmailAdBookingReportSchema = z
  .object({ booking: EmailAdBookingSchema, days: z.array(EmailAdBookingDaySchema) })
  .strict();
export type EmailAdBookingReport = z.infer<typeof EmailAdBookingReportSchema>;

export const EmailAdSlotDaySchema = z
  .object({
    slotId: IdSchema,
    day: LocalDateSchema,
    considered: z.int().nonnegative(),
    filled: z.int().nonnegative(),
    suppressedPremium: z.int().nonnegative(),
    capped: z.int().nonnegative(),
    unfilled: z.int().nonnegative(),
    clicks: z.int().nonnegative(),
  })
  .strict();
export type EmailAdSlotDay = z.infer<typeof EmailAdSlotDaySchema>;

export const EmailAdReportSchema = z
  .object({ from: LocalDateSchema, to: LocalDateSchema, days: z.array(EmailAdSlotDaySchema) })
  .strict();
export type EmailAdReport = z.infer<typeof EmailAdReportSchema>;
