/**
 * Platform email and push campaigns (P90d · TASK-090d; `CMS-1`; feature map
 * §35 row 6, §40 Notifications ▸ Campaigns; PRD §12 q731).
 *
 * > "Email/push/app announcements, seasonal campaigns"
 *
 * P90a built the in-app half (CMS announcements). This is the rest, on the
 * three answers the product owner gave to q731 on 2026-09-26:
 *
 * 1. **A `marketing` family, explicit opt-in everywhere.** Nothing is sent to
 *    an account that has not turned marketing on — in every region, whatever
 *    its channel toggles say (`notificationPreferenceAllows`).
 * 2. **Addressed by place.** A campaign goes to every consenting account whose
 *    home location is inside one country or one city. The console sees
 *    **counts**, never people.
 * 3. **Email reaches accounts for this family only.** The fan-out asks
 *    identity for each recipient's *verified* address; every other family
 *    still waits on PRD §12 q247.
 *
 * No SMS: the catalogue lists none for `marketing.campaign`.
 */

import { z } from 'zod';

import { BroadcastWindowLimitSchema, type BroadcastWindowLimit } from './broadcasts.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { detailFieldErrorsOf, type FieldError } from './errors.js';

/** The channels a campaign may use — `marketing.campaign`'s catalogue channels. */
export const MARKETING_CAMPAIGN_CHANNELS = ['email', 'push', 'inbox'] as const;
export const MarketingCampaignChannelSchema = z.enum(MARKETING_CAMPAIGN_CHANNELS);
export type MarketingCampaignChannel = z.infer<typeof MarketingCampaignChannelSchema>;

/** A campaign title's ceiling: an email subject and a push title. */
export const MARKETING_TITLE_MAX = 120;
/** A campaign body's ceiling. */
export const MARKETING_BODY_MAX = 2_000;

/** The template every campaign is sent through. */
export const MARKETING_CAMPAIGN_TEMPLATE_KEY = 'marketing.campaign';

/**
 * Who a campaign addresses: every consenting account in one country (by its
 * ISO code) or one city (a `locations` row of kind `city`). An account's place
 * is its profile's home location; a country or city contains its descendants.
 */
export const MARKETING_AUDIENCE_KINDS = ['country', 'city'] as const;
export const MarketingAudienceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('country'), country: CountryCodeSchema }),
  z.strictObject({ kind: z.literal('city'), locationId: IdSchema }),
]);
export type MarketingAudience = z.infer<typeof MarketingAudienceSchema>;

const uniqueChannels = z
  .array(MarketingCampaignChannelSchema)
  .min(1, 'Choose at least one channel')
  .refine((channels) => new Set(channels).size === channels.length, 'Each channel once');

/** `POST /admin/campaigns`. */
export const MarketingCampaignRequestSchema = z.strictObject({
  title: z.string().trim().min(1, 'Give the campaign a title').max(MARKETING_TITLE_MAX),
  body: z.string().trim().min(1, 'Write the message').max(MARKETING_BODY_MAX),
  channels: uniqueChannels,
  audience: MarketingAudienceSchema,
});
export type MarketingCampaignRequest = z.infer<typeof MarketingCampaignRequestSchema>;

export const MARKETING_CAMPAIGN_STATUSES = ['queued', 'sending', 'sent', 'failed'] as const;
export const MarketingCampaignStatusSchema = z.enum(MARKETING_CAMPAIGN_STATUSES);
export type MarketingCampaignStatus = z.infer<typeof MarketingCampaignStatusSchema>;

/** A resolved place: what the audience named, and what it is called. */
export const MarketingPlaceSchema = z.strictObject({
  kind: z.enum(MARKETING_AUDIENCE_KINDS),
  locationId: IdSchema,
  /** The country's ISO code, for either kind. */
  country: CountryCodeSchema.nullable(),
  name: z.string(),
});
export type MarketingPlace = z.infer<typeof MarketingPlaceSchema>;

/** One campaign, as the console sees it. Counts only — nobody is named. */
export const MarketingCampaignSchema = z.strictObject({
  id: IdSchema,
  title: z.string(),
  body: z.string(),
  channels: z.array(MarketingCampaignChannelSchema),
  place: MarketingPlaceSchema,
  status: MarketingCampaignStatusSchema,
  /** Consenting accounts in the place when it was sent. */
  consentingAtSend: z.int().nonnegative(),
  /** Accounts handed to the notification engine so far. */
  addressed: z.int().nonnegative(),
  /** Fan-out pages completed. */
  pages: z.int().nonnegative(),
  /** The operator who sent it; `null` once that account was erased. */
  sentBy: IdSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.nullable(),
});
export type MarketingCampaign = z.infer<typeof MarketingCampaignSchema>;

export const MarketingCampaignListSchema = z.strictObject({
  items: z.array(MarketingCampaignSchema),
  total: z.int().nonnegative(),
});
export type MarketingCampaignList = z.infer<typeof MarketingCampaignListSchema>;

/** `GET /admin/campaigns/audience` — how many consenting accounts a place holds now. */
export const MarketingAudiencePreviewSchema = z.strictObject({
  place: MarketingPlaceSchema,
  consenting: z.int().nonnegative(),
});
export type MarketingAudiencePreview = z.infer<typeof MarketingAudiencePreviewSchema>;

/** `GET /admin/campaigns/rules` — what a composer is bounded by. */
export const MarketingCampaignRulesSchema = z.strictObject({
  /** `marketing_campaigns`: off means nothing new is sent. */
  open: z.boolean(),
  titleMax: z.int().positive(),
  bodyMax: z.int().positive(),
  channels: z.array(MarketingCampaignChannelSchema),
  /** `marketing.campaign_limit`, per place. */
  limit: BroadcastWindowLimitSchema,
});
export type MarketingCampaignRules = z.infer<typeof MarketingCampaignRulesSchema>;

/**
 * One campaign a day to one place: a platform message to everybody who agreed
 * to hear from it, not a drip. A working default (PRD §12 q740), editable.
 */
export const DEFAULT_MARKETING_CAMPAIGN_LIMIT: BroadcastWindowLimit = { max: 1, windowHours: 24 };

/** The idempotency key of one fan-out page: a redelivered page sends one trigger. */
export function marketingFanoutKey(campaignId: string, page: number): string {
  return `campaign:${campaignId}:page:${String(page)}`;
}

/**
 * The 429's `details` as `campaign-errors.ts` writes them (P90e · TASK-090e):
 * `{ reason: 'throttled', scope: 'place', resetsAt, max, windowHours }`.
 *
 * Its own schema rather than a wider {@link BroadcastThrottleDetailsSchema}: a
 * campaign's window is per **place**, which no broadcast has, and a broadcast
 * reader that accepted `place` would word an organizer's wait as a city's.
 * Not `.strict()`, for the reason the broadcast one gives — a throttle a
 * console could not read would be worded "something went wrong".
 */
export const MarketingCampaignThrottleDetailsSchema = z.object({
  reason: z.literal('throttled'),
  scope: z.literal('place'),
  resetsAt: IsoDateTimeSchema,
  max: z.int().min(1),
  windowHours: z.int().min(1),
});
export type MarketingCampaignThrottleDetails = z.infer<
  typeof MarketingCampaignThrottleDetailsSchema
>;

/** A 429's details, or `undefined` when they are not a campaign's place window. */
export function marketingCampaignThrottleOf(
  details: Readonly<Record<string, unknown>> | undefined,
): MarketingCampaignThrottleDetails | undefined {
  const parsed = MarketingCampaignThrottleDetailsSchema.safeParse(details);
  return parsed.success ? parsed.data : undefined;
}

/**
 * What a refused campaign send means, from the status and `details.reason` —
 * one reading for every console, so none guesses a 403 it does not recognise to
 * be the switch (P88e's `forumRefusalOf`):
 *
 * - `flag` — `marketing_campaigns` is off for the place's country;
 * - `empty_audience` — nobody there has opted in on the chosen channels;
 * - `throttled` — the place's window is spent (read the wait with
 *   {@link marketingCampaignThrottleOf});
 * - `invalid` — a 400 or a 422 with field errors ({@link marketingCampaignFieldErrorsOf});
 * - `forbidden` — any other 403: the operator lacks `permission.campaign.send`;
 * - `other` — anything else, worded by its status.
 */
export type MarketingCampaignRefusal =
  'flag' | 'empty_audience' | 'throttled' | 'invalid' | 'forbidden' | 'other';

export function marketingCampaignRefusalOf(
  status: number,
  details: Readonly<Record<string, unknown>> | undefined,
): MarketingCampaignRefusal {
  const reason = details?.['reason'];
  switch (status) {
    case 400: {
      return 'invalid';
    }
    case 403: {
      return reason === 'flag' ? 'flag' : 'forbidden';
    }
    case 422: {
      return reason === 'empty_audience' ? 'empty_audience' : 'invalid';
    }
    case 429: {
      return marketingCampaignThrottleOf(details) === undefined ? 'other' : 'throttled';
    }
    default: {
      return 'other';
    }
  }
}

/**
 * The 422's field errors (`details.fieldErrors`, keyed `field`) as the
 * platform's {@link FieldError}. The paths are the request's: `title`, `body`,
 * `channels` and `audience` (an unknown place is `audience`).
 */
export function marketingCampaignFieldErrorsOf(
  details: Readonly<Record<string, unknown>> | undefined,
): readonly FieldError[] {
  return detailFieldErrorsOf(details);
}

/** `GET /admin/campaigns/audience`'s query for an audience. */
export function marketingAudienceQuery(audience: MarketingAudience): string {
  const search = new URLSearchParams(
    audience.kind === 'country'
      ? { kind: 'country', country: audience.country }
      : { kind: 'city', locationId: audience.locationId },
  );
  return `?${search.toString()}`;
}
