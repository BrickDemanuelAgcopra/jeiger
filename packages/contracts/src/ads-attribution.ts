/**
 * Offline attribution — the Conversion API, Store Visits and call tracking
 * (P101d · `ADS-3`; feature map §26 row 4 "Conversion API, Store Visits, call
 * tracking", Super Admin "offline attribution, tracking numbers"; ADR-144).
 *
 * ## The shape, in one paragraph
 *
 * Every attribution is credited to **a served unit**, never to a person. A
 * valid click on an organization's `enterprise` unit is remembered under the
 * unit's id for `ads.attribution_window_hours` plus a reporting lag. The
 * organization's own server may then report a conversion keyed to that id
 * (the **Conversion API**, HMAC-signed with a key only it holds); a signed-in
 * clicker's check-in at the location the unit was drawn as is a **Store
 * Visit**; and a call to the **tracking number** a unit showed is counted
 * against the campaign that bought the number. A unit converts at most once,
 * whatever the source, and nothing stored names who converted, where they
 * were, or who called.
 */

import { z } from 'zod';

import { AdImpressionIdSchema } from './ad-tracking.js';
import { PhoneNumberSchema } from './identity.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Sources and rules
 * ---------------------------------------------------------------------------
 */

/**
 * Where an offline conversion came from. A call is not one: it is counted
 * against the number's campaign, not credited to a unit (nobody's click is
 * known when a phone rings).
 */
export const AD_CONVERSION_SOURCES = ['api', 'store_visit'] as const;
export const AdConversionSourceSchema = z.enum(AD_CONVERSION_SOURCES);
export type AdConversionSource = z.infer<typeof AdConversionSourceSchema>;

/**
 * `ads.offline_attribution` (PRD §12 q983). The window itself is
 * `ads.attribution_window_hours`, the one every lead and conversion already
 * uses; these are what offline reporting adds to it.
 */
export const AdsOfflineAttributionRulesSchema = z
  .object({
    /**
     * How long after the window closes a conversion that happened inside it
     * may still be reported — a store's nightly upload. Past it the unit's
     * memory is gone and the report is refused.
     */
    reportLagHours: z
      .int()
      .min(0)
      .max(24 * 30),
    /** Active conversion keys per organization: two, so a rotation can overlap. */
    maxConversionKeys: z.int().min(1).max(10),
    /** How long a tracked call rings the location before it gives up. */
    dialTimeoutSeconds: z.int().min(5).max(120),
  })
  .strict();
export type AdsOfflineAttributionRules = z.infer<typeof AdsOfflineAttributionRulesSchema>;

export const DEFAULT_OFFLINE_ATTRIBUTION_RULES: AdsOfflineAttributionRules = {
  reportLagHours: 72,
  maxConversionKeys: 2,
  dialTimeoutSeconds: 30,
};

/*
 * ---------------------------------------------------------------------------
 * The Conversion API
 * ---------------------------------------------------------------------------
 */

/**
 * The signature header is the outbound webhooks' scheme pointed the other way
 * (`t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`), verified with
 * `@jeiger/contracts/webhook-crypto` — one recipe for every signed body the
 * platform sends or receives.
 */
export const AD_CONVERSION_SIGNATURE_HEADER = 'x-jeiger-signature';
/** Which of the organization's keys signed the body: the key's id. */
export const AD_CONVERSION_KEY_HEADER = 'x-jeiger-conversion-key';
/** A signature older or newer than this is a replay, whatever its HMAC. */
export const AD_CONVERSION_SIGNATURE_TOLERANCE_SECONDS = 300;
/** A conversion key's secret is minted with this prefix, so a leaked one is recognisable. */
export const AD_CONVERSION_SECRET_PREFIX = 'acsec_';
/** A report may be this far ahead of the server's clock (two machines' clocks). */
export const AD_CONVERSION_CLOCK_SKEW_SECONDS = 300;

/** One conversion, reported by the advertiser's server. */
export const AdConversionReportSchema = z
  .object({
    /** The served unit's id — the `impressionId` the click carried. */
    unitId: AdImpressionIdSchema,
    /**
     * The advertiser's own id for the conversion (an order number): the same
     * id reported twice is one conversion.
     */
    conversionId: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[\x21-\x7e]+$/u, 'Printable ASCII without spaces'),
    occurredAt: IsoDateTimeSchema,
  })
  .strict();
export type AdConversionReport = z.infer<typeof AdConversionReportSchema>;

/**
 * `attributed` the first time; `duplicate` for a conversion id already
 * reported, or a unit that has already converted — both are a success the
 * sender must not retry.
 */
export const AD_CONVERSION_OUTCOMES = ['attributed', 'duplicate'] as const;
export const AdConversionReceiptSchema = z
  .object({ status: z.enum(AD_CONVERSION_OUTCOMES) })
  .strict();
export type AdConversionReceipt = z.infer<typeof AdConversionReceiptSchema>;

/** Why a conversion is not credited, by its timing alone. */
export type ConversionTiming = 'ok' | 'before_click' | 'outside_window' | 'late' | 'in_future';

/**
 * Whether a conversion at `occurredAt`, heard at `receivedAt`, belongs to a
 * click at `clickedAt`: it happened after the click and inside the window,
 * was not reported from the future, and arrived within the reporting lag.
 * The window's end is inclusive — the instant a lead would still be credited.
 */
export function conversionTiming(input: {
  readonly clickedAt: Date;
  readonly occurredAt: Date;
  readonly receivedAt: Date;
  readonly windowHours: number;
  readonly reportLagHours: number;
}): ConversionTiming {
  const clicked = input.clickedAt.getTime();
  const occurred = input.occurredAt.getTime();
  const received = input.receivedAt.getTime();
  const windowEnd = clicked + input.windowHours * 3_600_000;
  if (occurred > received + AD_CONVERSION_CLOCK_SKEW_SECONDS * 1000) return 'in_future';
  if (occurred < clicked) return 'before_click';
  if (occurred > windowEnd) return 'outside_window';
  if (received > windowEnd + input.reportLagHours * 3_600_000) return 'late';
  return 'ok';
}

/** A key as its organization sees it: never the secret, only its first characters. */
export const AdConversionKeySchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    /** The secret's first characters, so a person can tell two keys apart. */
    hint: z.string(),
    createdAt: IsoDateTimeSchema,
    lastUsedAt: IsoDateTimeSchema.nullable(),
    revokedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AdConversionKey = z.infer<typeof AdConversionKeySchema>;

/** `GET /organizations/:id/ads/conversion-keys` (P101k). */
export const AdConversionKeyListSchema = z
  .object({ items: z.array(AdConversionKeySchema) })
  .strict();
export type AdConversionKeyList = z.infer<typeof AdConversionKeyListSchema>;

/** The one answer that carries a secret: shown once, at creation. */
export const AdConversionKeyCreatedSchema = z
  .object({ key: AdConversionKeySchema, secret: z.string() })
  .strict();
export type AdConversionKeyCreated = z.infer<typeof AdConversionKeyCreatedSchema>;

/*
 * ---------------------------------------------------------------------------
 * Call tracking
 * ---------------------------------------------------------------------------
 */

/** Buy a tracking number for one of the campaign's locations. */
export const AdTrackingNumberCreateSchema = z.object({ businessId: IdSchema }).strict();
export type AdTrackingNumberCreate = z.infer<typeof AdTrackingNumberCreateSchema>;

export const AdTrackingNumberSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    campaignId: IdSchema,
    /** The location whose phone a call is forwarded to, and whose units show the number. */
    businessId: IdSchema,
    number: PhoneNumberSchema,
    provider: z.string(),
    createdAt: IsoDateTimeSchema,
    releasedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AdTrackingNumber = z.infer<typeof AdTrackingNumberSchema>;

/** `GET …/ads/campaigns/:id/tracking-numbers` and `GET /admin/ads/tracking-numbers` (P101j). */
export const AdTrackingNumberListSchema = z
  .object({ items: z.array(AdTrackingNumberSchema) })
  .strict();
export type AdTrackingNumberList = z.infer<typeof AdTrackingNumberListSchema>;

/*
 * ---------------------------------------------------------------------------
 * The report
 * ---------------------------------------------------------------------------
 */

export const AdAttributionFiguresSchema = z
  .object({
    apiConversions: z.int().nonnegative(),
    storeVisits: z.int().nonnegative(),
    calls: z.int().nonnegative(),
  })
  .strict();
export type AdAttributionFigures = z.infer<typeof AdAttributionFiguresSchema>;

/**
 * A campaign's offline figures by its own local day. A conversion is on the
 * day of the click it was credited to (the `ad_daily_stats` row whose
 * `conversions` it raised); a call on the day it rang.
 */
export const AdAttributionReportSchema = z
  .object({
    campaignId: IdSchema,
    from: z.iso.date(),
    to: z.iso.date(),
    totals: AdAttributionFiguresSchema,
    days: z.array(AdAttributionFiguresSchema.extend({ day: z.iso.date() }).strict()),
  })
  .strict();
export type AdAttributionReport = z.infer<typeof AdAttributionReportSchema>;
