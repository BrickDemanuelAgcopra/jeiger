/**
 * Advertising — campaigns, promotions, the auction, pacing and invalid clicks
 * (`ADS-1`, `ADS-2`; PDD §13 "Ad auction"; feature map §26, §39; P79, ADR-087).
 *
 * The wire shapes and every **rule** the ads module applies, as pure
 * functions: the API locks, reads counters, asks these, writes. A rule that a
 * dashboard also draws (a lifecycle button, a floor refusal, the spacing of a
 * sponsored card) is here so the two cannot decide differently — the P56 test.
 *
 * ## The auction, written out
 *
 * PDD §13 states `rank = bid × quality × relevance` and nothing else. Three
 * definitions make that computable, and each is the least that does:
 *
 * - **bid** is normalised to value *per impression* (`effectiveCpm`), because a
 *   CPC bid and a CPM bid are not comparable otherwise: CPM is the bid, CPC is
 *   `bid × pCTR × 1000` with `pCTR` smoothed by a prior (`expectedCtr`).
 * - **quality** is a per-creative score in `(0, 1]`, 1 until something — the
 *   AI optimiser hook or an administrator — says otherwise. CTR is *not* in it:
 *   it is already in a CPC bid's value, and counting it twice would make a CPC
 *   campaign outbid a CPM one for having been clicked.
 * - **relevance** is *specificity*: `(1 + Σ w·matched) / (1 + Σ w·answerable)`
 *   over keyword, category, geo and interest. An untargeted campaign is
 *   eligible everywhere and scores `1 / (1 + Σ w·answerable)`; one that named
 *   what this request is about scores up to 1. With every weight at zero it is
 *   1 for everybody and the auction is on bid alone.
 *
 * The weights and the prior are `ads.weights`, which has **no default**: no
 * document states a number, so an auction nobody has configured serves nothing
 * (PRD §12 q500). Targeting itself is a hard filter (`targetingMatches`) — a
 * campaign aimed at "pizza" never appears on "sushi" however high it bids.
 *
 * ## Money
 *
 * Bids and budgets are integer minor units. One CPM impression costs a
 * thousandth of a minor unit, so spend is accrued in **milli-minor units**
 * (`chargeMillis`), still integers, and rounded *down* to minor units only when
 * an invoice is raised — the advertiser is never charged for a fraction the
 * counters rounded up.
 */

import { z } from 'zod';
import {
  AdCoBrandSchema,
  AdCtaSchema,
  AdImpressionIdSchema,
  AdTrackingPhoneSchema,
  AdUpgradePromptSchema,
} from './ad-tracking.js';
import { DENY_REASONS } from './entitlement.js';
import { FlagPlatformSchema, type FlagPlatform } from './flags.js';
import { MasonryImageSchema } from './feed.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';
import { normaliseSearchText } from './search.js';
import { isTimeZone, isoToZonedLocal, zonedLocalToIso } from './zoned-time.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabulary
 * ---------------------------------------------------------------------------
 */

/**
 * Where a sponsored unit can appear — feature map §26 "Placements: homepage,
 * search, event page, group page, mobile, product feed".
 *
 * **"Mobile" is not a placement.** It is the same five surfaces drawn by the
 * phone, so it is the `platforms` targeting dimension (PRD §12 q505) — a
 * placement called `mobile` would be a sixth inventory that overlaps the other
 * five.
 *
 * **`business_page` (TASK-314 · `ADS-4`, PRD §12 q1515)** is another listing's
 * own page: a sponsored listing in the same or a related category, never the
 * page's own business (`relatedByCategory`, decided by the server). It revises
 * q503, which kept competitors off a listing's page.
 *
 * **`quote_flow` (TASK-322 · `SVC-2`, PRD §12 q1516)** is a sponsored place
 * among the businesses suggested for a quote request. Only a business that
 * could take the request anyway is drawn there, and its click is recorded
 * when the request is delivered to it — never when it is merely shown.
 */
export const AD_PLACEMENTS = [
  'home_masonry',
  'search',
  'event_page',
  'group_page',
  'product_feed',
  'business_page',
  'quote_flow',
] as const;
export const AdPlacementSchema = z.enum(AD_PLACEMENTS);
export type AdPlacement = z.infer<typeof AdPlacementSchema>;

/**
 * What a unit promotes. A campaign always promotes something on JEIGER — the
 * business's own listing, one of its products, or an event at its venue — so a
 * click lands on a moderated page, never an arbitrary URL (q503).
 */
export const AD_SUBJECT_TYPES = ['business', 'product', 'event', 'organization'] as const;
export const AdSubjectTypeSchema = z.enum(AD_SUBJECT_TYPES);
export type AdSubjectType = z.infer<typeof AdSubjectTypeSchema>;

/*
 * P101c · `organization` is a **brand**: an enterprise Showcase that names the
 * organization and is drawn as one of its active locations, chosen per request
 * (`brandLocationFor`, ADR-143 §3). Only a Showcase may promote one — a P79
 * campaign is refused it by `AdSubjectsService` — and a served unit's subject
 * is always the location it was drawn as, never the organization.
 */

/**
 * Which subjects a placement can draw. The masonry is a grid of product
 * pictures (`HOME-1`) and the product feed is products; search returns every
 * type; an event or group page has a sidebar that can hold any card.
 */
export const PLACEMENT_SUBJECTS: Readonly<Record<AdPlacement, readonly AdSubjectType[]>> = {
  home_masonry: ['product'],
  search: ['business', 'product', 'event', 'organization'],
  event_page: ['business', 'product', 'event'],
  group_page: ['business', 'product', 'event'],
  product_feed: ['product'],
  // A listing's page advertises listings: a competitor, which is what the place is sold as.
  business_page: ['business'],
  // A quote request goes to a business.
  quote_flow: ['business'],
};

/**
 * Placements added after `ads.inventory` could already hold a row. A stored
 * row written before one existed has no entry for it, and reads as closed
 * there rather than failing the whole row (and with it every placement).
 */
export const AD_PLACEMENTS_ADDED_LATER: readonly AdPlacement[] = ['business_page', 'quote_flow'];

/**
 * TASK-314 · is an advertised listing related to the page it would be shown
 * on? Each side is a listing's categories **with their ancestors**: sharing
 * any one means the same category, a parent and its child, or two children of
 * one parent. A side with no category is related to nothing — an unfiled
 * listing is not everybody's competitor.
 */
export function relatedByCategory(
  pageLineage: readonly string[],
  subjectLineage: readonly string[],
): boolean {
  if (pageLineage.length === 0 || subjectLineage.length === 0) return false;
  const page = new Set(pageLineage);
  return subjectLineage.some((id) => page.has(id));
}

export function placementAccepts(placement: AdPlacement, subject: AdSubjectType): boolean {
  return PLACEMENT_SUBJECTS[placement].includes(subject);
}

/** Feature map §26 "objective". Reporting groups by it; the bid model is chosen separately. */
export const AD_OBJECTIVES = ['awareness', 'traffic', 'leads', 'conversions'] as const;
export const AdObjectiveSchema = z.enum(AD_OBJECTIVES);
export type AdObjective = z.infer<typeof AdObjectiveSchema>;

/** Feature map §26 "CPM/CPC". */
export const AD_BID_MODELS = ['cpc', 'cpm'] as const;
export const AdBidModelSchema = z.enum(AD_BID_MODELS);
export type AdBidModel = z.infer<typeof AdBidModelSchema>;

/**
 * `asap` spends the daily budget as demand arrives; `even` holds spend to the
 * share of the day that has passed. PDD §13 says only "pacing via Redis
 * budgets"; both are hard-capped by the budget either way.
 */
export const AD_PACING_MODES = ['asap', 'even'] as const;
export const AdPacingModeSchema = z.enum(AD_PACING_MODES);
export type AdPacingMode = z.infer<typeof AdPacingModeSchema>;

/**
 * An auction campaign, or one of `ADS-2`'s promotion SKUs.
 *
 * Spotlight is not here: it is P68's consumable (a wallet pack), and a second
 * implementation would be a second counter for one thing (q502).
 */
export const AD_CAMPAIGN_KINDS = [
  'auction',
  'event_boost',
  'featured_masonry',
  'enterprise',
] as const;
export const AdCampaignKindSchema = z.enum(AD_CAMPAIGN_KINDS);
export type AdCampaignKind = z.infer<typeof AdCampaignKindSchema>;

/** The promotion kinds, i.e. every kind sold as a package rather than bid. */
export const AD_PROMOTION_KINDS = ['event_boost', 'featured_masonry'] as const;
export const AdPromotionKindSchema = z.enum(AD_PROMOTION_KINDS);
export type AdPromotionKind = z.infer<typeof AdPromotionKindSchema>;

/**
 * An auction is billed after the fact; a promotion is paid for first (q501).
 * P101c's `enterprise` campaign is billed after the fact too, under its
 * organization's contract and its invoicing terms (ADR-143 §4).
 */
export type AdFunding = 'postpaid' | 'prepaid';
export function fundingOf(kind: AdCampaignKind): AdFunding {
  return kind === 'auction' || kind === 'enterprise' ? 'postpaid' : 'prepaid';
}

/** P101c · the enterprise products a campaign is built for (`ads-enterprise.ts`). */
export const AD_ENTERPRISE_CAMPAIGN_PRODUCTS = ['showcase', 'spotlight'] as const;
export const AdEnterpriseCampaignProductSchema = z.enum(AD_ENTERPRISE_CAMPAIGN_PRODUCTS);
export type AdEnterpriseCampaignProduct = z.infer<typeof AdEnterpriseCampaignProductSchema>;

/*
 * ---------------------------------------------------------------------------
 * Who bought it (P87a · `EVT-10`)
 * ---------------------------------------------------------------------------
 */

/**
 * A campaign's buyer: a business, or a person promoting their own event.
 *
 * P79 had one kind of buyer and said so in a column — `ad_campaigns.business_id
 * NOT NULL`. `EVT-10`'s Event Boost is an **organizer's**, and an organizer is
 * not a business: most events have no venue business at all (every Date Event,
 * every standalone Meetup), so a boost keyed on one could not be bought for
 * them (PRD §12 q514).
 *
 * The two are not symmetrical and the asymmetry is the point. A business
 * advertiser is an `advertisers` row with a billing member, a daily invoice and
 * a `past_due` state — the **postpaid** half. A person has none of that: an
 * organizer buys one prepaid package on-session with their own card, which is
 * the same thing a gift or a ticket already is. So `AD_PROMOTION_KINDS` is not
 * what a person may buy; `PERSONAL_PROMOTION_KINDS` is.
 */
export const AD_OWNER_TYPES = ['business', 'organizer', 'organization'] as const;
export const AdOwnerTypeSchema = z.enum(AD_OWNER_TYPES);
export type AdOwnerType = z.infer<typeof AdOwnerTypeSchema>;

export const AdCampaignOwnerSchema = z.object({ type: AdOwnerTypeSchema, id: IdSchema }).strict();
export type AdCampaignOwner = z.infer<typeof AdCampaignOwnerSchema>;

/**
 * The promotion kinds a **person** may buy for themselves.
 *
 * Only the Event Boost, and only of an event they organize. A featured masonry
 * placement promotes a product, and a product belongs to a business.
 */
export const PERSONAL_PROMOTION_KINDS: readonly AdPromotionKind[] = ['event_boost'];
export function isPersonalPromotionKind(kind: AdCampaignKind): boolean {
  return PERSONAL_PROMOTION_KINDS.includes(kind as AdPromotionKind);
}

/**
 * One advertiser, as the "one winner per advertiser" rule counts them.
 *
 * Two units for one shop in a three-slot rail is one shop buying the rail, and
 * the same is true of one organizer with two events. The key is namespaced by
 * owner type so a business id and an account id can never collide.
 */
export function advertiserKeyOf(owner: AdCampaignOwner): string {
  return `${owner.type}:${owner.id}`;
}

/**
 * Why a campaign may have **no** owner.
 *
 * An organizer's boost names a person, so `AUTH-6` must detach it — and it
 * cannot be deleted, because the append-only transition log and the daily
 * statistics reference it. Erasure therefore cancels the boost and then
 * detaches, and a database CHECK says a row with no owner has been cancelled.
 * A business is not a person, so this only ever describes an erased organizer.
 *
 * It is `null` on the wire rather than a third owner type because "nobody" is
 * not an advertiser: nothing ranks it, nothing bills it and nothing lists it
 * for anybody.
 */
export const AdCampaignOwnerOrNoneSchema = AdCampaignOwnerSchema.nullable();

/** What each promotion kind promotes and where it runs. */
export const PROMOTION_RULES: Readonly<
  Record<
    AdPromotionKind,
    { readonly subject: AdSubjectType; readonly placements: readonly AdPlacement[] }
  >
> = {
  event_boost: { subject: 'event', placements: ['search', 'event_page', 'group_page'] },
  featured_masonry: { subject: 'product', placements: ['home_masonry'] },
};

export const AD_CAMPAIGN_STATUSES = [
  'draft',
  /** A promotion waiting for its payment. */
  'awaiting_payment',
  'in_review',
  'rejected',
  'active',
  'paused',
  /** Stopped by an administrator. */
  'suspended',
  'completed',
  'cancelled',
] as const;
export const AdCampaignStatusSchema = z.enum(AD_CAMPAIGN_STATUSES);
export type AdCampaignStatus = z.infer<typeof AdCampaignStatusSchema>;

export const AD_CAMPAIGN_TERMINAL: readonly AdCampaignStatus[] = ['completed', 'cancelled'];

export const AD_ACTORS = ['advertiser', 'admin', 'system'] as const;
export type AdActor = (typeof AD_ACTORS)[number];

/**
 * The lifecycle, in full. Who may move a campaign from where to where.
 *
 * Two rules the table makes visible: an administrator's suspension can only be
 * lifted by an administrator, and a rejected campaign goes back to `draft` to
 * be edited rather than straight back into review.
 */
export const AD_CAMPAIGN_TRANSITIONS: Readonly<
  Record<AdCampaignStatus, Partial<Record<AdCampaignStatus, readonly AdActor[]>>>
> = {
  // P101c · `system` cancels a draft or a campaign under review when the
  // enterprise contract it was built under ends (ADR-143 §1).
  draft: { in_review: ['advertiser'], cancelled: ['advertiser', 'system'] },
  awaiting_payment: { in_review: ['system'], cancelled: ['advertiser', 'system'] },
  in_review: {
    active: ['admin', 'system'],
    rejected: ['admin'],
    cancelled: ['advertiser', 'admin', 'system'],
  },
  rejected: { draft: ['advertiser'], cancelled: ['advertiser', 'system'] },
  active: {
    paused: ['advertiser'],
    suspended: ['admin'],
    completed: ['system'],
    cancelled: ['advertiser', 'admin'],
  },
  paused: {
    active: ['advertiser'],
    suspended: ['admin'],
    completed: ['system'],
    cancelled: ['advertiser', 'admin'],
  },
  suspended: { active: ['admin'], cancelled: ['advertiser', 'admin'], completed: ['system'] },
  completed: {},
  cancelled: {},
};

export function canTransitionCampaign(
  from: AdCampaignStatus,
  to: AdCampaignStatus,
  actor: AdActor,
): boolean {
  return AD_CAMPAIGN_TRANSITIONS[from][to]?.includes(actor) ?? false;
}

/** Feature map §26 "moderation": a creative is reviewed before it serves. */
export const AD_REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const AdReviewStatusSchema = z.enum(AD_REVIEW_STATUSES);
export type AdReviewStatus = z.infer<typeof AdReviewStatusSchema>;

/**
 * TASK-319 · why a reviewer rejected a creative — a closed list beside the
 * free-text note, so an advertiser is told the rule and a console can count
 * by it. `other` is a rejection whose note says everything.
 *
 * It is **not** a field of `AdCampaign`: the phone app already on devices
 * parses that shape strictly, and a field it has never heard of would fail
 * every read of a person's boosts. It travels on `AdCampaignReview`, its own
 * read, and beside the campaign on the console's detail.
 */
export const AD_REVIEW_REASONS = [
  'misleading_claim',
  'prohibited_product',
  'restricted_category',
  'image_not_acceptable',
  'trademark',
  'other',
] as const;
export const AdReviewReasonSchema = z.enum(AD_REVIEW_REASONS);
export type AdReviewReason = z.infer<typeof AdReviewReasonSchema>;

/** `GET /businesses/:id/ads/campaigns/:campaignId/review` — what the reviewer decided, and why. */
export const AdCampaignReviewSchema = z
  .object({
    reviewStatus: AdReviewStatusSchema,
    reason: AdReviewReasonSchema.nullable(),
    note: z.string().nullable(),
  })
  .strict();
export type AdCampaignReview = z.infer<typeof AdCampaignReviewSchema>;

/**
 * `ads.restricted_category_ids` — categories whose listings may not advertise
 * (TASK-319). A campaign is refused at submission when what it promotes is
 * filed under one of them or under anything below it. Empty, the shipped
 * value, restricts nothing: which trades are restricted where is the owner's
 * and counsel's to say.
 */
export const AdRestrictedCategoriesSchema = z.array(IdSchema).max(500);

export const AD_ADVERTISER_STATUSES = ['active', 'past_due'] as const;
export const AdAdvertiserStatusSchema = z.enum(AD_ADVERTISER_STATUSES);
export type AdAdvertiserStatus = z.infer<typeof AdAdvertiserStatusSchema>;

export const AD_INVOICE_STATUSES = ['pending', 'paid', 'failed'] as const;
export const AdInvoiceStatusSchema = z.enum(AD_INVOICE_STATUSES);
export type AdInvoiceStatus = z.infer<typeof AdInvoiceStatusSchema>;

/*
 * ---------------------------------------------------------------------------
 * Configuration shapes (`ads.*` config keys)
 * ---------------------------------------------------------------------------
 */

/** One placement's inventory: feature map §26 "ad inventory manager", "impression/click limits". */
export const AdPlacementInventorySchema = z
  .object({
    enabled: z.boolean(),
    /** Most sponsored units in one response. */
    slots: z.int().min(0).max(10),
    /** Most impressions of one campaign for one viewer per day; `null` is no cap. */
    frequencyCapPerDay: z.int().positive().nullable(),
    bidModels: z.array(AdBidModelSchema).min(1),
  })
  .strict();
export type AdPlacementInventory = z.infer<typeof AdPlacementInventorySchema>;

/** One placement nobody opened. */
const CLOSED_AD_PLACEMENT: AdPlacementInventory = {
  enabled: false,
  slots: 0,
  frequencyCapPerDay: null,
  bidModels: ['cpc', 'cpm'],
};

export const AdInventorySchema = z
  .object(
    Object.fromEntries(
      AD_PLACEMENTS.map((placement) => [
        placement,
        // A row stored before the placement existed reads it as closed (TASK-314).
        AD_PLACEMENTS_ADDED_LATER.includes(placement)
          ? AdPlacementInventorySchema.default(CLOSED_AD_PLACEMENT)
          : AdPlacementInventorySchema,
      ]),
    ) as unknown as {
      [K in AdPlacement]: typeof AdPlacementInventorySchema;
    },
  )
  .strict();
export type AdInventory = z.infer<typeof AdInventorySchema>;

/** Inventory nobody opened: every placement off. The shipped default (q504). */
export const CLOSED_AD_INVENTORY: AdInventory = Object.fromEntries(
  AD_PLACEMENTS.map((placement) => [placement, { ...CLOSED_AD_PLACEMENT }]),
) as AdInventory;

export const AD_RELEVANCE_DIMENSIONS = ['keyword', 'category', 'geo', 'interest'] as const;
export type AdRelevanceDimension = (typeof AD_RELEVANCE_DIMENSIONS)[number];

/** `ads.weights` — no default (q500). */
export const AdWeightsSchema = z
  .object({
    relevance: z
      .object({
        keyword: z.number().min(0).max(100),
        category: z.number().min(0).max(100),
        geo: z.number().min(0).max(100),
        interest: z.number().min(0).max(100),
      })
      .strict(),
    /** The prior a CPC campaign's click-through rate is smoothed toward. */
    ctrPrior: z
      .object({ clicks: z.number().positive(), impressions: z.number().positive() })
      .strict()
      .refine((prior) => prior.clicks <= prior.impressions, {
        message: 'A prior cannot have more clicks than impressions.',
      }),
  })
  .strict();
export type AdWeights = z.infer<typeof AdWeightsSchema>;

/** `ads.invalid_click_rules` — PDD §13 "invalid-click filtering by device/IP heuristics". */
export const InvalidClickRulesSchema = z
  .object({
    /** How long a served unit stays clickable. */
    clickWindowMinutes: z
      .int()
      .min(1)
      .max(24 * 60),
    /** A click sooner than this after the unit was served is a bot, not a person. */
    minMsAfterServe: z.int().min(0).max(60_000),
    maxClicksPerViewerPerCampaignPerDay: z.int().min(1).max(1000),
    maxClicksPerIpPerHour: z.int().min(1).max(100_000),
  })
  .strict();
export type InvalidClickRules = z.infer<typeof InvalidClickRulesSchema>;

/** `ads.budget_limits` — region-scoped, no default: "a low daily minimum" names no number (q506). */
export const AdBudgetLimitsSchema = z
  .object({
    currency: CurrencyCodeSchema,
    minDailyMinor: MinorUnitsSchema.positive(),
    maxDailyMinor: MinorUnitsSchema.positive(),
  })
  .strict()
  .refine((limits) => limits.minDailyMinor <= limits.maxDailyMinor, {
    message: 'The minimum daily budget must not exceed the maximum.',
    path: ['minDailyMinor'],
  });
export type AdBudgetLimits = z.infer<typeof AdBudgetLimitsSchema>;

export const AD_REVIEW_MODES = ['manual', 'auto'] as const;
export const AdReviewModeSchema = z.enum(AD_REVIEW_MODES);
export type AdReviewMode = z.infer<typeof AdReviewModeSchema>;

/*
 * ---------------------------------------------------------------------------
 * Wire — campaigns
 * ---------------------------------------------------------------------------
 */

export const AdSubjectSchema = z.object({ type: AdSubjectTypeSchema, id: IdSchema }).strict();
export type AdSubject = z.infer<typeof AdSubjectSchema>;

/**
 * Feature map §26 "geo/keyword/category/interest targeting". An empty list is
 * "any" on that dimension.
 */
export const AdTargetingSchema = z
  .object({
    countries: z.array(CountryCodeSchema).max(50).default([]),
    locationIds: z.array(IdSchema).max(100).default([]),
    keywords: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
    categoryIds: z.array(IdSchema).max(50).default([]),
    /** Interest catalogue keys, matched against a viewer's *public* interests (q507). */
    interests: z.array(z.string().trim().min(1).max(64)).max(50).default([]),
    platforms: z.array(FlagPlatformSchema).max(3).default([]),
  })
  .strict();
export type AdTargeting = z.infer<typeof AdTargetingSchema>;

export const AdCreativeInputSchema = z
  .object({
    headline: z.string().trim().min(1).max(60),
    body: z.string().trim().max(140).nullish(),
    /** An image the business (or the promoted product) owns. Served only while approved. */
    imageMediaId: IdSchema.nullish(),
    cta: AdCtaSchema,
  })
  .strict();
export type AdCreativeInput = z.infer<typeof AdCreativeInputSchema>;

/**
 * A campaign's creative. One per campaign, stored on the campaign's own row:
 * rotating several creatives is an optimisation nothing asks for yet (q513).
 */
export const AdCreativeSchema = z
  .object({
    headline: z.string(),
    body: z.string().nullable(),
    imageMediaId: IdSchema.nullable(),
    cta: AdCtaSchema,
    reviewStatus: AdReviewStatusSchema,
    reviewNote: z.string().nullable(),
    quality: z.number().positive().max(1),
  })
  .strict();
export type AdCreative = z.infer<typeof AdCreativeSchema>;

export const AdLimitsSchema = z
  .object({
    impressionsPerDay: z.int().positive().nullable().default(null),
    clicksPerDay: z.int().positive().nullable().default(null),
  })
  .strict();
export type AdLimits = z.infer<typeof AdLimitsSchema>;

/** The write body of an auction campaign — create and update take the same shape. */
export const AdCampaignWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    objective: AdObjectiveSchema,
    subject: AdSubjectSchema,
    placements: z.array(AdPlacementSchema).min(1).max(AD_PLACEMENTS.length),
    targeting: AdTargetingSchema.default(AdTargetingSchema.parse({})),
    bidModel: AdBidModelSchema,
    bidMinor: MinorUnitsSchema.positive(),
    dailyBudgetMinor: MinorUnitsSchema.positive(),
    monthlyBudgetMinor: MinorUnitsSchema.positive().nullish(),
    pacing: AdPacingModeSchema.default('asap'),
    limits: AdLimitsSchema.default({ impressionsPerDay: null, clicksPerDay: null }),
    startsAt: IsoDateTimeSchema.nullish(),
    endsAt: IsoDateTimeSchema.nullish(),
    creative: AdCreativeInputSchema,
  })
  .strict()
  .refine((body) => new Set(body.placements).size === body.placements.length, {
    message: 'A placement is listed twice.',
    path: ['placements'],
  })
  .refine((body) => body.placements.every((p) => placementAccepts(p, body.subject.type)), {
    message: 'A chosen placement cannot show this kind of subject.',
    path: ['placements'],
  })
  .refine((body) => body.startsAt == null || body.endsAt == null || body.startsAt < body.endsAt, {
    message: 'A campaign ends after it starts.',
    path: ['endsAt'],
  })
  .refine(
    (body) => body.monthlyBudgetMinor == null || body.monthlyBudgetMinor >= body.dailyBudgetMinor,
    {
      message: 'A monthly budget below the daily budget would stop the campaign on day one.',
      path: ['monthlyBudgetMinor'],
    },
  );
export type AdCampaignWrite = z.infer<typeof AdCampaignWriteSchema>;

export const AdCampaignSchema = z
  .object({
    id: IdSchema,
    /**
     * Who bought it. `organizer` is P87a's Event Boost of somebody's own event;
     * `null` is a cancelled boost whose buyer has since been erased.
     */
    owner: AdCampaignOwnerOrNoneSchema,
    kind: AdCampaignKindSchema,
    status: AdCampaignStatusSchema,
    name: z.string(),
    objective: AdObjectiveSchema,
    subject: AdSubjectSchema,
    placements: z.array(AdPlacementSchema),
    targeting: AdTargetingSchema,
    bidModel: AdBidModelSchema.nullable(),
    bidMinor: MinorUnitsSchema.nullable(),
    dailyBudgetMinor: MinorUnitsSchema.nullable(),
    monthlyBudgetMinor: MinorUnitsSchema.nullable(),
    pacing: AdPacingModeSchema,
    limits: AdLimitsSchema,
    currency: CurrencyCodeSchema,
    timezone: z.string(),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    /** P101c · an enterprise campaign's product; `null` for every other kind. */
    enterpriseProduct: AdEnterpriseCampaignProductSchema.nullable(),
    /** P101g · the audience an enterprise campaign is served to; `null` is everybody (ADR-145). */
    audienceId: IdSchema.nullable(),
    /** A promotion's package and the price it was sold at. */
    packageId: IdSchema.nullable(),
    priceMinor: MinorUnitsSchema.nullable(),
    creative: AdCreativeSchema,
    statusNote: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type AdCampaign = z.infer<typeof AdCampaignSchema>;

export const AdCampaignListSchema = z.object({ items: z.array(AdCampaignSchema) }).strict();

/**
 * `GET /admin/ads/campaigns` — the same rows with the count the console pages
 * by (P87e).
 *
 * Its own schema rather than `AdCampaignListSchema`, which is `.strict()` and
 * would refuse `total`. The list route and the admin route answer two different
 * shapes and always have; until this console there was no caller to find out
 * (P51, on its sixth sighting — a `.strict()` schema nothing parses with has
 * already drifted).
 */
export const AdCampaignPageSchema = z
  .object({ items: z.array(AdCampaignSchema), total: z.int().nonnegative() })
  .strict();
export type AdCampaignPage = z.infer<typeof AdCampaignPageSchema>;

/**
 * Whether the buyer of a campaign may cancel it from this status.
 *
 * Derived from {@link AD_CAMPAIGN_TRANSITIONS} rather than hand-listed, so a
 * screen's Cancel button is drawn exactly where `CampaignService.cancelOwn`
 * would accept it — P81b's rule, and the reason a hand-written list is wrong
 * on the next transition somebody adds rather than today.
 */
export function campaignCancellableByBuyer(status: AdCampaignStatus): boolean {
  return AD_CAMPAIGN_TRANSITIONS[status].cancelled?.includes('advertiser') ?? false;
}

export const AdAdvertiserSchema = z
  .object({
    businessId: IdSchema,
    billingUserId: IdSchema.nullable(),
    status: AdAdvertiserStatusSchema,
    /** Whether the billing person has a saved card the daily invoice can use. */
    hasPaymentMethod: z.boolean(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdAdvertiser = z.infer<typeof AdAdvertiserSchema>;

/** `GET /admin/ads/advertisers` — a page of advertisers (P95: its first caller). */
export const AdAdvertiserPageSchema = z
  .object({ items: z.array(AdAdvertiserSchema), total: z.int().nonnegative() })
  .strict();
export type AdAdvertiserPage = z.infer<typeof AdAdvertiserPageSchema>;

/**
 * One row of a campaign's append-only status log. `from` is `null` on the row
 * that created it; `actorId` is `null` for the system.
 */
export const AdCampaignTransitionSchema = z
  .object({
    from: AdCampaignStatusSchema.nullable(),
    to: AdCampaignStatusSchema,
    actorType: z.enum(AD_ACTORS),
    actorId: IdSchema.nullable(),
    note: z.string().nullable(),
    at: IsoDateTimeSchema,
  })
  .strict();
export type AdCampaignTransition = z.infer<typeof AdCampaignTransitionSchema>;

/** `GET /admin/ads/campaigns/:campaignId` — the campaign and every move it made. */
export const AdCampaignDetailSchema = z
  .object({
    campaign: AdCampaignSchema,
    transitions: z.array(AdCampaignTransitionSchema),
    /** TASK-319 · why its creative was rejected, beside the campaign (see `AD_REVIEW_REASONS`). */
    reviewReason: AdReviewReasonSchema.nullable(),
  })
  .strict();
export type AdCampaignDetail = z.infer<typeof AdCampaignDetailSchema>;

export const AdInvoiceSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    periodStart: z.iso.date(),
    periodEnd: z.iso.date(),
    amountMinor: MinorUnitsSchema.nonnegative(),
    /** TASK-106k · the part of `amountMinor` that is email placements' sends. */
    emailMinor: MinorUnitsSchema.nonnegative(),
    /** TASK-106k · the part of `amountMinor` that is spend at partner networks. */
    syndicatedMinor: MinorUnitsSchema.nonnegative(),
    currency: CurrencyCodeSchema,
    status: AdInvoiceStatusSchema,
    transactionId: IdSchema.nullable(),
    attempts: z.int().nonnegative(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdInvoice = z.infer<typeof AdInvoiceSchema>;

/** `GET /businesses/:id/ads/invoices` (P93a: its first caller). */
export const AdInvoiceListSchema = z.object({ items: z.array(AdInvoiceSchema) }).strict();

/** `GET /admin/ads/invoices` (TASK-320): businesses' invoices across advertisers, paged. */
export const AdInvoicePageSchema = z
  .object({ items: z.array(AdInvoiceSchema), total: z.int().nonnegative() })
  .strict();
export type AdInvoicePage = z.infer<typeof AdInvoicePageSchema>;

/*
 * ---------------------------------------------------------------------------
 * Wire — promotion packages (`ADS-2`)
 * ---------------------------------------------------------------------------
 */

export const AdPackagePriceSchema = z
  .object({
    /** `null` is the global price; a country price wins where it exists. */
    country: CountryCodeSchema.nullable(),
    currency: CurrencyCodeSchema,
    amountMinor: MinorUnitsSchema.positive(),
  })
  .strict();
export type AdPackagePrice = z.infer<typeof AdPackagePriceSchema>;

export const AdPackageWriteSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9_-]{1,62}$/u, 'Lower-case letters, digits, _ and -'),
    kind: AdPromotionKindSchema,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).nullish(),
    durationDays: z.int().min(1).max(365),
    active: z.boolean().default(true),
    prices: z.array(AdPackagePriceSchema).min(1).max(100),
  })
  .strict()
  .refine(
    (body) => new Set(body.prices.map((price) => price.country ?? '')).size === body.prices.length,
    { message: 'A country is priced twice.', path: ['prices'] },
  );
export type AdPackageWrite = z.infer<typeof AdPackageWriteSchema>;

export const AdPackageSchema = z
  .object({
    id: IdSchema,
    code: z.string(),
    kind: AdPromotionKindSchema,
    name: z.string(),
    description: z.string().nullable(),
    durationDays: z.int(),
    placements: z.array(AdPlacementSchema),
    active: z.boolean(),
    prices: z.array(AdPackagePriceSchema),
  })
  .strict();
export type AdPackage = z.infer<typeof AdPackageSchema>;

/** `GET /ads/packages` and `GET /admin/ads/packages` (P87e). */
export const AdPackageListSchema = z.object({ items: z.array(AdPackageSchema) }).strict();
export type AdPackageList = z.infer<typeof AdPackageListSchema>;

/** The price a country pays: its own row, else the global one, else not on sale there. */
export function packagePriceFor(
  prices: readonly AdPackagePrice[],
  country: string | undefined,
): AdPackagePrice | null {
  if (country !== undefined) {
    const own = prices.find((price) => price.country === country);
    if (own !== undefined) return own;
  }
  return prices.find((price) => price.country === null) ?? null;
}

/**
 * What a promotion's buyer may aim it at.
 *
 * `interests` joins P79's three at P87a because feature map §11 asks for the
 * Event Boost in those words — "budget, **geo & interest** targeting" — and
 * both `AdTargetingSchema` and `targetingMatches` have carried the dimension
 * for auction campaigns since P79. A business buying a boost gets it too: one
 * promotion purchase, one set of dials.
 *
 * Still not offered: `keywords` and `categoryIds`, which are an auction's way
 * of bidding on a query, and which a package that buys a whole slot has no use
 * for.
 */
export const AdPromotionTargetingSchema = AdTargetingSchema.pick({
  countries: true,
  locationIds: true,
  interests: true,
  platforms: true,
})
  .partial()
  .strict();
export type AdPromotionTargeting = z.infer<typeof AdPromotionTargetingSchema>;

export const AdPromotionPurchaseSchema = z
  .object({
    packageId: IdSchema,
    subject: AdSubjectSchema,
    creative: AdCreativeInputSchema,
    targeting: AdPromotionTargetingSchema.optional(),
    /** A saved card of the buyer's; omitted, the client confirms with the returned secret. */
    paymentMethodId: IdSchema.optional(),
  })
  .strict();
export type AdPromotionPurchase = z.infer<typeof AdPromotionPurchaseSchema>;

/**
 * An organizer buying a boost of their own event (P87a · `EVT-10`).
 *
 * The business purchase names a subject of any of the three kinds, because a
 * business owns listings, products and the events held at its venue. A person
 * owns one thing worth promoting, so the subject here is an **event id** and
 * the kind is not the buyer's to pick: `PROMOTION_RULES` already says an
 * `event_boost` promotes an event, and the package names the kind.
 */
export const AdEventBoostPurchaseSchema = z
  .object({
    packageId: IdSchema,
    eventId: IdSchema,
    creative: AdCreativeInputSchema,
    targeting: AdPromotionTargetingSchema.optional(),
    paymentMethodId: IdSchema.optional(),
  })
  .strict();
export type AdEventBoostPurchase = z.infer<typeof AdEventBoostPurchaseSchema>;

export const AdPromotionPurchaseResultSchema = z
  .object({
    campaignId: IdSchema,
    transactionId: IdSchema,
    status: z.enum(['pending', 'requires_action', 'succeeded', 'cancelled']),
    clientSecret: z.string().nullable(),
    amountMinor: MinorUnitsSchema,
    currency: CurrencyCodeSchema,
  })
  .strict();
export type AdPromotionPurchaseResult = z.infer<typeof AdPromotionPurchaseResultSchema>;

/**
 * Every `reason` the ads module refuses with — `AdsRejectedError`'s closed set.
 *
 * Here since P93a, when the business dashboard became the second surface to
 * word them: `apps/api`'s `AdsRejectReason` is now this list's type, so a
 * reason the module learns is a reason every surface's sweep is told about
 * rather than one that arrives as the API's raw sentence on one screen and a
 * translated one on another.
 */
export const AD_REJECT_REASONS = [
  'not_found',
  'subject_not_owned',
  /* TASK-319. What the campaign promotes is filed under a category that may not advertise. */
  'restricted_category',
  'image_not_owned',
  'placement_not_sold',
  'bid_below_floor',
  'budget_out_of_range',
  'currency_mismatch',
  'unconfigured',
  'no_billing',
  'billing_member_not_allowed',
  'invalid_transition',
  'creative_locked',
  'not_sold_here',
  'package_inactive',
  'not_payable',
  'invalid_quality',
  'package_code_taken',
  /* P87a. The `event_boost` or `ads` flag is off; a 404, so an operator's
     switch does not advertise the feature it has switched off. */
  'boost_unavailable',
  /* P87a. The event is not published, or has already happened. */
  'subject_not_live',
  /* P87a. `ads.organizer_boosts_max` for this organizer. */
  'too_many_boosts',
  /* P101c. The `enterprise_ads` or `ads` flag is off, or the organization is
     not active; a 404, the `boost_unavailable` reasoning. */
  'enterprise_unavailable',
  /* P101c. No contract in force sells this product to this organization. */
  'no_contract',
  /* P101c. The organization already has an offered or active contract (q976). */
  'contract_open',
  /* P101c. The promoted location is not one the contract line covers. */
  'location_not_covered',
  /* P101d. The `ads_offline_attribution` flag (or `enterprise_ads`) is off; a 404. */
  'attribution_unavailable',
  /* P101d. A conversion's signature, key or timestamp does not verify; a 401. */
  'invalid_signature',
  /* P101d. A signed body that is not a conversion report; a 400. */
  'invalid_report',
  /* P101d. No clicked unit of this organization's has that id (forged, or its memory expired). */
  'unknown_unit',
  /* P101d. The conversion happened before the click, after the window, or was reported too late. */
  'outside_window',
  /* P101d. `ads.offline_attribution.maxConversionKeys` keys are already active. */
  'too_many_keys',
  /* P101d. The location has no phone on its listing to forward a tracked call to. */
  'no_location_phone',
  /* P101d. The campaign already has a tracking number at that location. */
  'tracking_number_exists',
  /* P101g. The `ads_audiences` or `ads_creative_engine` flag is off; a 404. */
  'audiences_unavailable',
  'creatives_unavailable',
  /* P101g. A rule the owners refuse, by position (`fieldErrors`); a 400. */
  'invalid_rules',
  /* P101g. `ads.audiences.maxAudiencesPerOrganization`, or `maxVariantsPerCampaign`. */
  'too_many_audiences',
  'too_many_variants',
  /* P101g. Another audience of this organization already has the name. */
  'audience_name_taken',
  /* P101g. A campaign that is not completed or cancelled names the audience. */
  'audience_in_use',
  /* P101g. The co-brand partner is not a published listing, or is one of the organization's own. */
  'partner_not_allowed',
  /* P101p. No clicked unit drawn at this location has that counter code (mistyped,
     spent, expired, or another location's); a 422 (q987). */
  'unknown_code',
  /* P106e. The `ads_syndication` or `email_ads` flag (or `ads`) is off; a 404. */
  'syndication_unavailable',
  'email_ads_unavailable',
  /* P106e. The network's adapter is not registered in this process, so it cannot be activated. */
  'no_adapter',
  /* P106e. Another network already has the key; another slot the template and position. */
  'network_key_taken',
  'slot_taken',
  /* P106e. The email slot is not open for bookings. */
  'slot_closed',
  /* P106e. No `fixed` `ad_email` row prices a booking for the campaign's country. */
  'not_priced',
  /* P106e. Only a business's own auction campaign that can still run may be syndicated or booked. */
  'campaign_not_eligible',
  /* P106e. A booking that starts in the past; a 400. */
  'booking_out_of_range',
] as const;
export type AdRejectReason = (typeof AD_REJECT_REASONS)[number];

/**
 * Why an organizer could not buy a boost — the closed set a surface has a
 * sentence for (P87e).
 *
 * The codes are `AdsRejectReason`'s, narrowed to the ones
 * `PromotionService.purchaseAsOrganizer` and `CampaignService.cancelOwn` can
 * actually raise, plus `can()`'s own steps, which reach the same place. Here
 * rather than in each app because the web and the phone both word them, and a
 * second copy could word a code the other one does not know it has — which is
 * how a refusal ends up as "something went wrong" on one surface and a
 * sentence on the other.
 *
 * `boost_unavailable` is a **404** on purpose: an operator's switch does not
 * advertise the feature it has switched off. A surface still has to say
 * something, so it is in the list.
 */
export const ORGANIZER_BOOST_REFUSALS = [
  'boost_unavailable',
  'not_found',
  'package_inactive',
  'placement_not_sold',
  'not_sold_here',
  'subject_not_owned',
  'subject_not_live',
  'image_not_owned',
  'too_many_boosts',
  'not_payable',
  'unconfigured',
] as const;
export type OrganizerBoostRefusal = (typeof ORGANIZER_BOOST_REFUSALS)[number];

/**
 * This event's boosts, newest first, out of everything the buyer has bought.
 *
 * `GET /me/ads/promotions` answers every boost an account holds, across every
 * event — so each event's own screen has to pick its own out, and both
 * surfaces have to pick the same ones. A campaign whose subject is not an
 * event is not one of them: `PERSONAL_PROMOTION_KINDS` says a person can only
 * have bought an `event_boost`, and a shape that disagrees is not something to
 * guess about.
 */
export function boostsForEvent(
  campaigns: readonly AdCampaign[],
  eventId: string,
): readonly AdCampaign[] {
  return campaigns.filter(
    (campaign) => campaign.subject.type === 'event' && campaign.subject.id === eventId,
  );
}

/**
 * The statuses `AdsStore.liveBoostCount` counts — what
 * `ads.organizer_boosts_max` actually bounds.
 *
 * A restatement of the owner's own SQL predicate, so a screen that says "you
 * have 2 of 3" means the same 2 the purchase route would refuse on. It is
 * **not** "everything that is not terminal": a `rejected` boost and an
 * administrator's `suspended` one are both non-terminal and neither is counted,
 * because neither is running and neither will start on its own.
 */
export const BOOST_COUNTED_STATUSES: readonly AdCampaignStatus[] = [
  'awaiting_payment',
  'in_review',
  'active',
  'paused',
];

/** Whether a boost is one of the ones `ads.organizer_boosts_max` counts. */
export function boostIsCounted(campaign: AdCampaign): boolean {
  return BOOST_COUNTED_STATUSES.includes(campaign.status);
}

/**
 * The three refusals a surface must **not** write a sentence for, and why.
 *
 * `too_many_boosts` carries the number — "You can have 3 boosts running or
 * waiting at once" — and that number is `ads.organizer_boosts_max`, a config
 * row resolved for the buyer's region which no client can read. A sentence
 * written in an app could only say "too many", which is the same refusal with
 * the useful part removed.
 *
 * `not_payable` and `unconfigured` are the payment half, and they are unworded
 * for a different reason: **they never reach a client at all**. Both are raised
 * as a 503, and `AllExceptionsFilter` strips a 5xx of its message and its
 * `details` on purpose, so a deployment with no Stripe key answers the
 * organizer `{"code":"service_unavailable","message":"An unexpected error
 * occurred."}` while the log carries the real sentence (PRD §12 q680). What a
 * surface can do is word the **status**, which is why `service_unavailable` is
 * in {@link BOOST_SURFACE_REFUSALS} below.
 */
export const BOOST_REFUSALS_LEFT_TO_THE_API: readonly OrganizerBoostRefusal[] = [
  'too_many_boosts',
  'not_payable',
  'unconfigured',
];

/**
 * Every code a Boost surface has a sentence for — the ads module's own, plus
 * `can()`'s steps, plus the envelope code of a 503.
 *
 * Here rather than in each app for the reason {@link ORGANIZER_BOOST_REFUSALS}
 * is: `apps/web` and `apps/mobile` both draw this screen, and two copies of
 * "which codes do we word" could word a code the other one does not know it
 * has. Anything outside this list keeps the API's own message, because a
 * wording invented for an unrecognised code is a guess about what went wrong.
 */
export const BOOST_SURFACE_REFUSALS: readonly string[] = [
  ...ORGANIZER_BOOST_REFUSALS.filter((code) => !BOOST_REFUSALS_LEFT_TO_THE_API.includes(code)),
  // `can()`'s own steps, read from the pipeline's closed list rather than
  // copied: a step added to `DENY_REASONS` is one a Boost screen can be shown.
  ...DENY_REASONS,
  // The envelope code of a 503, which is all a 5xx ever carries (see above).
  'service_unavailable',
];

/** When a promotion runs: from the moment it goes live, for its package's days. */
export function promotionWindow(
  liveAt: Date,
  durationDays: number,
): { readonly startsAt: Date; readonly endsAt: Date } {
  return { startsAt: liveAt, endsAt: new Date(liveAt.getTime() + durationDays * 86_400_000) };
}

/*
 * ---------------------------------------------------------------------------
 * Wire — serving and clicks
 * ---------------------------------------------------------------------------
 */

/**
 * One sponsored unit as `GET /ads/serve` returns it. `sponsored` is the literal
 * `true` so no surface can render a unit without the label (`SRCH-5`, `ADS-1`).
 */
export const AdUnitSchema = z
  .object({
    impressionId: AdImpressionIdSchema,
    sponsored: z.literal(true),
    placement: AdPlacementSchema,
    campaignId: IdSchema,
    /**
     * Who paid for it. A reader that wants a business id asks for
     * `owner.type === 'business'`; P87a's organizer boost has none, and a
     * surface that assumed one would have drawn somebody else's shop.
     */
    owner: AdCampaignOwnerSchema,
    subject: AdSubjectSchema,
    headline: z.string(),
    body: z.string().nullable(),
    cta: AdCtaSchema,
    image: MasonryImageSchema.nullable(),
    /** The in-app path a click opens (`/products/:id`, `/events/:id`, `/businesses/:id`). */
    destination: z.string(),
    /** P101d · the call-tracking number to show instead of the location's own (ADR-144). */
    trackingPhone: AdTrackingPhoneSchema.optional(),
    /** P101g · a co-branded creative's partner, drawn beside the brand (ADR-145). */
    coBrand: AdCoBrandSchema.optional(),
  })
  .strict();
export type AdUnit = z.infer<typeof AdUnitSchema>;

export const AdServeResponseSchema = z
  .object({
    units: z.array(AdUnitSchema),
    /** The viewer holds `ads.free`; no unit was served (`ADS-2`). */
    adFree: z.boolean(),
    /**
     * TASK-092g · a "remove ads" prompt to draw beside the units, or `null`:
     * minted only for a signed-in viewer who was served something while the
     * `ads_free_upsell` flag is on.
     */
    upgradePrompt: AdUpgradePromptSchema.nullable(),
  })
  .strict();
export type AdServeResponse = z.infer<typeof AdServeResponseSchema>;

export const AdClickRequestSchema = z.object({ impressionId: AdImpressionIdSchema }).strict();
/** The same answer for a valid and an invalid click — a fraudster learns nothing (q509). */
export const AdClickResponseSchema = z.object({ destination: z.string().nullable() }).strict();

/**
 * Where a subject's page is, on every surface.
 *
 * A brand (`organization`) has no public page of its own: the serve draws it
 * as one of its locations before it asks (`brandLocationFor`), so a served
 * unit never reaches here with one. Were it to, the answer is the listing
 * directory rather than a page that does not exist.
 */
export function adDestinationOf(subject: AdSubject): string {
  if (subject.type === 'organization') return '/businesses';
  const segment = subject.type === 'business' ? 'businesses' : `${subject.type}s`;
  return `/${segment}/${subject.id}`;
}

/*
 * ---------------------------------------------------------------------------
 * Wire — reporting (feature map §26 "click/lead/spend/conversion reports")
 * ---------------------------------------------------------------------------
 */

export const AdDailyStatSchema = z
  .object({
    day: z.iso.date(),
    placement: AdPlacementSchema,
    impressions: z.int().nonnegative(),
    clicks: z.int().nonnegative(),
    invalidClicks: z.int().nonnegative(),
    spendMinor: MinorUnitsSchema.nonnegative(),
    leads: z.int().nonnegative(),
    conversions: z.int().nonnegative(),
  })
  .strict();
export type AdDailyStat = z.infer<typeof AdDailyStatSchema>;

/**
 * TASK-317 · click-through rate: charged clicks ÷ impressions, or `null` when
 * nothing was shown — unmeasured is drawn as a dash, never as 0%. Capped at 1:
 * a click can be flushed a moment before the impression it belongs to.
 */
export function adClickThroughRate(stat: {
  readonly impressions: number;
  readonly clicks: number;
}): number | null {
  if (!(stat.impressions > 0)) return null;
  return Math.min(1, Math.max(0, stat.clicks) / stat.impressions);
}

/**
 * TASK-317 · average cost per click in minor units: spend ÷ charged clicks,
 * rounded to the nearest minor unit, or `null` when no click was charged. A
 * per-thousand campaign's spend is its impressions', so this is what each
 * click cost it all the same — the figure advertisers compare campaigns by.
 */
export function adAverageCostPerClickMinor(stat: {
  readonly spendMinor: number;
  readonly clicks: number;
}): number | null {
  if (!(stat.clicks > 0)) return null;
  return Math.round(Math.max(0, stat.spendMinor) / stat.clicks);
}

export const AdReportSchema = z
  .object({
    campaignId: IdSchema,
    currency: CurrencyCodeSchema,
    from: z.iso.date(),
    to: z.iso.date(),
    totals: AdDailyStatSchema.omit({ day: true, placement: true }),
    days: z.array(AdDailyStatSchema),
  })
  .strict();
export type AdReport = z.infer<typeof AdReportSchema>;

export const AdSuggestionSchema = z
  .object({
    kind: z.enum(['bid', 'budget', 'targeting', 'creative']),
    message: z.string(),
  })
  .strict();
export type AdSuggestion = z.infer<typeof AdSuggestionSchema>;

/** `GET /businesses/:id/ads/campaigns/:id/suggestions` (P93a). */
export const AdSuggestionListSchema = z.object({ items: z.array(AdSuggestionSchema) }).strict();

/*
 * ---------------------------------------------------------------------------
 * Targeting and relevance
 * ---------------------------------------------------------------------------
 */

/**
 * `GET /businesses/:id/ads/targeting-options` (TASK-316 · `ADS-1`) — what the
 * campaign form offers a business to aim at: its own categories and their
 * parents, its own place and the areas above it, and the interest catalogue.
 * `own` marks the listing's own category or place; the rest are wider. A
 * campaign aimed at a category serves on pages about it and anything filed
 * under it, and one aimed at a place to people in it.
 */
export const AdTargetingChoiceSchema = z
  .object({ id: IdSchema, name: z.string().min(1), own: z.boolean() })
  .strict();
export type AdTargetingChoice = z.infer<typeof AdTargetingChoiceSchema>;

export const AdTargetingOptionsSchema = z
  .object({
    categories: z.array(AdTargetingChoiceSchema),
    locations: z.array(AdTargetingChoiceSchema),
    interests: z.array(z.object({ key: z.string().min(1), label: z.string().min(1) }).strict()),
  })
  .strict();
export type AdTargetingOptions = z.infer<typeof AdTargetingOptionsSchema>;

/** What a request can say about itself. Every field optional: absent is "cannot answer". */
export interface AdRequestFacts {
  readonly placement: AdPlacement;
  readonly country?: string | undefined;
  /** The place asked about and its ancestors (a city search matches a region-targeted campaign). */
  readonly locationIds?: readonly string[] | undefined;
  /** The search as typed. Only search can answer a keyword. */
  readonly query?: string | undefined;
  readonly categoryIds?: readonly string[] | undefined;
  /** The viewer's public interest keys. */
  readonly interests?: readonly string[] | undefined;
  readonly platform?: FlagPlatform | undefined;
}

export interface AdTargetingMatch {
  readonly eligible: boolean;
  /** Relevance dimensions the campaign targeted and this request matched. */
  readonly matched: ReadonlySet<AdRelevanceDimension>;
  /** Relevance dimensions this request could answer at all. */
  readonly answerable: ReadonlySet<AdRelevanceDimension>;
}

function intersects(a: readonly string[], b: readonly string[] | undefined): boolean {
  if (b === undefined || b.length === 0) return false;
  const set = new Set(b);
  return a.some((value) => set.has(value));
}

/**
 * Does a keyword match a query? Whole words, in order: "pizza" matches "best
 * pizza near me" and not "pizzeria". Both sides normalised with the one
 * spelling search uses (`normaliseSearchText`).
 */
export function keywordMatches(keyword: string, query: string): boolean {
  const words = normaliseSearchText(keyword).split(' ').filter(Boolean);
  const text = normaliseSearchText(query).split(' ').filter(Boolean);
  if (words.length === 0 || words.length > text.length) return false;
  for (let start = 0; start + words.length <= text.length; start += 1) {
    if (words.every((word, offset) => text[start + offset] === word)) return true;
  }
  return false;
}

/**
 * A hard filter, then the facts relevance needs.
 *
 * A dimension the campaign targets must be *answered and matched*; a dimension
 * the request cannot answer does not match — the rule the flag evaluator uses,
 * and the one that keeps a city-targeted campaign off a request nobody could
 * place.
 */
export function targetingMatches(targeting: AdTargeting, facts: AdRequestFacts): AdTargetingMatch {
  const answerable = new Set<AdRelevanceDimension>();
  if (facts.query !== undefined && normaliseSearchText(facts.query) !== '')
    answerable.add('keyword');
  if ((facts.categoryIds?.length ?? 0) > 0) answerable.add('category');
  if (facts.country !== undefined || (facts.locationIds?.length ?? 0) > 0) answerable.add('geo');
  if ((facts.interests?.length ?? 0) > 0) answerable.add('interest');

  const matched = new Set<AdRelevanceDimension>();
  const refuse = { eligible: false, matched, answerable } as const;

  if (targeting.platforms.length > 0) {
    if (facts.platform === undefined || !targeting.platforms.includes(facts.platform))
      return refuse;
  }
  if (targeting.countries.length > 0) {
    if (facts.country === undefined || !targeting.countries.includes(facts.country)) return refuse;
    matched.add('geo');
  }
  if (targeting.locationIds.length > 0) {
    if (!intersects(targeting.locationIds, facts.locationIds)) return refuse;
    matched.add('geo');
  }
  if (targeting.keywords.length > 0) {
    const query = facts.query;
    if (
      query === undefined ||
      !targeting.keywords.some((keyword) => keywordMatches(keyword, query))
    ) {
      return refuse;
    }
    matched.add('keyword');
  }
  if (targeting.categoryIds.length > 0) {
    if (!intersects(targeting.categoryIds, facts.categoryIds)) return refuse;
    matched.add('category');
  }
  if (targeting.interests.length > 0) {
    if (!intersects(targeting.interests, facts.interests)) return refuse;
    matched.add('interest');
  }

  return { eligible: true, matched, answerable };
}

/** `(1 + Σ w·matched) / (1 + Σ w·answerable)`, in `(0, 1]`. See the header. */
export function adRelevance(match: AdTargetingMatch, weights: AdWeights['relevance']): number {
  let numerator = 1;
  let denominator = 1;
  for (const dimension of AD_RELEVANCE_DIMENSIONS) {
    const weight = weights[dimension];
    if (match.answerable.has(dimension)) denominator += weight;
    if (match.matched.has(dimension)) numerator += weight;
  }
  // A matched dimension is always answerable, so this is ≤ 1; the min guards
  // against a caller handing in a match built some other way.
  return Math.min(1, numerator / denominator);
}

/*
 * ---------------------------------------------------------------------------
 * The auction
 * ---------------------------------------------------------------------------
 */

export interface AdPerformance {
  readonly impressions: number;
  readonly clicks: number;
}

/** Smoothed click-through rate: `(clicks + prior) / (impressions + prior)`. */
export function expectedCtr(performance: AdPerformance, prior: AdWeights['ctrPrior']): number {
  const impressions = Math.max(0, performance.impressions);
  const clicks = Math.min(Math.max(0, performance.clicks), impressions);
  return (clicks + prior.clicks) / (impressions + prior.impressions);
}

/** A bid's value per thousand impressions, in minor units (a score, not a charge). */
export function effectiveCpm(bidModel: AdBidModel, bidMinor: number, ctr: number): number {
  return bidModel === 'cpm' ? bidMinor : bidMinor * ctr * 1000;
}

export interface AdAuctionCandidate {
  readonly campaignId: string;
  readonly owner: AdCampaignOwner;
  readonly subject: AdSubject;
  readonly bidModel: AdBidModel;
  /** The bid after the floor/ceiling clamp — what a win would be charged at. */
  readonly bidMinor: number;
  readonly quality: number;
  readonly relevance: number;
  readonly performance: AdPerformance;
}

export interface RankedAdCandidate<T extends AdAuctionCandidate> {
  readonly candidate: T;
  readonly rank: number;
}

/**
 * Rank a set of candidates: `rank = eCPM × quality × relevance`, descending.
 *
 * A **total order**: equal ranks break on a hash of the request's seed and the
 * campaign id (the masonry's `shuffleRank` shape, so equal bidders rotate
 * between requests instead of the older campaign always winning), then on the
 * id itself.
 */
export function rankAdCandidates<T extends AdAuctionCandidate>(
  candidates: readonly T[],
  prior: AdWeights['ctrPrior'],
  seed: string,
): RankedAdCandidate<T>[] {
  const scored = candidates.map((candidate) => ({
    candidate,
    rank:
      effectiveCpm(
        candidate.bidModel,
        candidate.bidMinor,
        expectedCtr(candidate.performance, prior),
      ) *
      candidate.quality *
      candidate.relevance,
    tie: seededFraction(seed, candidate.campaignId),
  }));
  scored.sort(
    (a, b) =>
      b.rank - a.rank ||
      b.tie - a.tie ||
      (a.candidate.campaignId < b.candidate.campaignId
        ? -1
        : a.candidate.campaignId > b.candidate.campaignId
          ? 1
          : 0),
  );
  return scored.map(({ candidate, rank }) => ({ candidate, rank }));
}

/**
 * Take the winners for `slots` from a ranked list, at most one per advertiser
 * and one per subject — two units for one shop in a three-slot rail is one shop
 * buying the rail, and P87a's organizer with two boosted events is the same
 * thing said about a person, which is why the key is `advertiserKeyOf` and not
 * a business id.
 */
export function selectAdWinners<
  T extends { readonly owner: AdCampaignOwner; readonly subject: AdSubject },
>(ranked: readonly T[], slots: number): T[] {
  const advertisers = new Set<string>();
  const subjects = new Set<string>();
  const winners: T[] = [];
  for (const entry of ranked) {
    if (winners.length >= slots) break;
    const advertiserKey = advertiserKeyOf(entry.owner);
    const subjectKey = `${entry.subject.type}:${entry.subject.id}`;
    if (advertisers.has(advertiserKey) || subjects.has(subjectKey)) continue;
    advertisers.add(advertiserKey);
    subjects.add(subjectKey);
    winners.push(entry);
  }
  return winners;
}

/** FNV-1a over `seed:id`, as a fraction in `[0, 1)`. */
export function seededFraction(seed: string, id: string): number {
  const input = `${seed}:${id}`;
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index) & 0xff;
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }
  return hash / 0x1_00_00_00_00;
}

/**
 * What a bid is charged at, against the `fee_schedule` floor and ceiling
 * (feature map §39 "CPC floors/ceilings").
 *
 * First price: the bid, capped at the ceiling. A bid under the floor is not
 * charged less — it does not enter the auction (q508). `null` bounds are
 * absent: the table ships empty and "no floor" is what nobody pricing it means.
 */
export function clearingPrice(
  bidMinor: number,
  floorMinor: number | null,
  ceilingMinor: number | null,
): { readonly eligible: boolean; readonly priceMinor: number } {
  if (floorMinor !== null && bidMinor < floorMinor) return { eligible: false, priceMinor: 0 };
  const priceMinor = ceilingMinor === null ? bidMinor : Math.min(bidMinor, ceilingMinor);
  return { eligible: priceMinor > 0, priceMinor };
}

/**
 * `ads.auction_pricing` (TASK-315 · `ADS-4`, PRD §12 q1515) — what an auction
 * winner is charged: its own bid (`first`, the rule since P79), or the least
 * that would still have beaten the bidder ranked below it (`second`).
 */
export const AD_AUCTION_PRICING = ['first', 'second'] as const;
export const AdAuctionPricingSchema = z.enum(AD_AUCTION_PRICING);
export type AdAuctionPricing = z.infer<typeof AdAuctionPricingSchema>;

/**
 * The second price for one winner, in the winner's own bid units.
 *
 * `rank = eCPM × quality × relevance` is proportional to the bid for both bid
 * models, so the bid at which the winner's rank equals the runner-up's is
 * `bid × runnerUpRank ÷ rank`; it is rounded **up** to a whole minor unit (a
 * price rounded down would tie or lose). Three bounds, in this order:
 *
 * - never above the bid — nobody pays more than they offered;
 * - never below the floor, when the fee row states one;
 * - at least one minor unit.
 *
 * **No runner-up:** the floor, as Yelp's 2016 terms put it ("the minimum bid").
 * With no floor either there is nothing to price against and the bid stands —
 * charging a lone bidder nothing would make an empty auction free.
 */
export function secondPriceMinor(args: {
  readonly bidMinor: number;
  readonly rank: number;
  readonly runnerUpRank: number | null;
  readonly floorMinor: number | null;
}): number {
  const { bidMinor, rank, runnerUpRank, floorMinor } = args;
  if (!(bidMinor > 0)) return 0;
  const least = Math.max(1, floorMinor ?? 1);
  if (runnerUpRank === null) return floorMinor === null ? bidMinor : Math.min(bidMinor, least);
  if (!(rank > 0) || !(runnerUpRank >= 0)) return bidMinor;
  const needed = Math.ceil((bidMinor * runnerUpRank) / rank);
  return Math.min(bidMinor, Math.max(least, needed));
}

/*
 * ---------------------------------------------------------------------------
 * Money units, pacing and the campaign's day
 * ---------------------------------------------------------------------------
 */

/** Milli-minor units per minor unit. */
export const MILLIS_PER_MINOR = 1000;

/**
 * What one billable event costs, in milli-minor units: a CPM impression costs
 * `price` millis (price per thousand), a CPC click `price × 1000`. The other
 * event of each model costs nothing.
 */
export function chargeMillis(
  bidModel: AdBidModel,
  event: 'impression' | 'click',
  priceMinor: number,
): number {
  if (bidModel === 'cpm') return event === 'impression' ? priceMinor : 0;
  return event === 'click' ? priceMinor * MILLIS_PER_MINOR : 0;
}

/** Minor units owed for accrued millis — rounded down, never up (header). */
export function millisToMinor(millis: number): number {
  return Math.floor(Math.max(0, millis) / MILLIS_PER_MINOR);
}

/**
 * The campaign's calendar day, and how much of it has passed, in its own zone.
 * DST-correct: a 23- or 25-hour day is measured as it is.
 */
export function campaignDayOf(
  at: Date,
  timeZone: string,
): { readonly day: string; readonly month: string; readonly fraction: number } {
  const zone = isTimeZone(timeZone) ? timeZone : 'UTC';
  const local = isoToZonedLocal(at.toISOString(), zone);
  const day = local?.date ?? at.toISOString().slice(0, 10);
  const start = Date.parse(
    zonedLocalToIso({ date: day, time: '00:00' }, zone) ?? `${day}T00:00:00Z`,
  );
  const next = nextDay(day);
  const end = Date.parse(
    zonedLocalToIso({ date: next, time: '00:00' }, zone) ?? `${next}T00:00:00Z`,
  );
  const fraction =
    end > start ? Math.min(1, Math.max(0, (at.getTime() - start) / (end - start))) : 1;
  return { day, month: day.slice(0, 7), fraction };
}

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export interface PacingState {
  readonly spentTodayMillis: number;
  readonly spentMonthMillis: number;
  readonly dailyBudgetMinor: number;
  readonly monthlyBudgetMinor: number | null;
  readonly pacing: AdPacingMode;
  /** Share of the campaign's day already passed, `[0, 1]`. */
  readonly dayFraction: number;
}

/**
 * May the campaign take on `costMillis` more right now? PDD §13 "pacing via
 * Redis budgets".
 *
 * - The budget is a hard cap: spend plus this cost never passes it.
 * - `even` also holds spend to the day's elapsed share of the budget, so a
 *   campaign does not spend its day by breakfast.
 *
 * A CPC serve passes `costMillis = 0` (the charge comes with the click), which
 * asks only "is any budget left", strictly: a spent budget serves nothing.
 */
export function paceAllows(state: PacingState, costMillis: number): boolean {
  const daily = state.dailyBudgetMinor * MILLIS_PER_MINOR;
  if (state.spentTodayMillis + costMillis > daily || state.spentTodayMillis >= daily) return false;
  if (state.monthlyBudgetMinor !== null) {
    const monthly = state.monthlyBudgetMinor * MILLIS_PER_MINOR;
    if (state.spentMonthMillis + costMillis > monthly || state.spentMonthMillis >= monthly)
      return false;
  }
  if (state.pacing === 'even' && state.spentTodayMillis > daily * state.dayFraction) return false;
  return true;
}

/**
 * The part of a click's price the budget can still absorb. A click on a unit
 * served just before the budget ran out is a real click the advertiser paid
 * for with the rest of the day, not a charge past the cap.
 */
export function affordableMillis(state: PacingState, costMillis: number): number {
  const daily = state.dailyBudgetMinor * MILLIS_PER_MINOR - state.spentTodayMillis;
  const monthly =
    state.monthlyBudgetMinor === null
      ? Number.POSITIVE_INFINITY
      : state.monthlyBudgetMinor * MILLIS_PER_MINOR - state.spentMonthMillis;
  return Math.max(0, Math.min(costMillis, daily, monthly));
}

/*
 * ---------------------------------------------------------------------------
 * Invalid clicks
 * ---------------------------------------------------------------------------
 */

export const INVALID_CLICK_REASONS = [
  'expired',
  'duplicate',
  'viewer_mismatch',
  'self_click',
  'too_fast',
  'viewer_velocity',
  'ip_velocity',
] as const;
export type InvalidClickReason = (typeof INVALID_CLICK_REASONS)[number];

export interface ClickFacts {
  /** The impression this click names; `null` when it has expired from the store. */
  readonly servedAt: Date | null;
  readonly servedViewerKey: string | null;
  readonly clickedAt: Date;
  readonly viewerKey: string;
  /** Somebody already clicked this impression. */
  readonly alreadyClicked: boolean;
  /** The viewer is a member of the business that is advertising. */
  readonly advertiserMember: boolean;
  /** Valid clicks by this viewer on this campaign today, before this one. */
  readonly viewerClicksToday: number;
  /** Clicks from this network address in the last hour, including this one. */
  readonly ipClicksLastHour: number;
}

/**
 * PDD §13 "invalid-click filtering by device/IP heuristics". `null` is a
 * valid click. The order is the cheapest certain answer first: an expired or
 * repeated impression is invalid whatever else is true.
 */
export function classifyClick(
  facts: ClickFacts,
  rules: InvalidClickRules,
): InvalidClickReason | null {
  if (facts.servedAt === null) return 'expired';
  if (facts.clickedAt.getTime() - facts.servedAt.getTime() > rules.clickWindowMinutes * 60_000) {
    return 'expired';
  }
  if (facts.alreadyClicked) return 'duplicate';
  if (facts.servedViewerKey !== null && facts.servedViewerKey !== facts.viewerKey)
    return 'viewer_mismatch';
  if (facts.advertiserMember) return 'self_click';
  if (facts.clickedAt.getTime() - facts.servedAt.getTime() < rules.minMsAfterServe)
    return 'too_fast';
  if (facts.viewerClicksToday >= rules.maxClicksPerViewerPerCampaignPerDay)
    return 'viewer_velocity';
  if (facts.ipClicksLastHour > rules.maxClicksPerIpPerHour) return 'ip_velocity';
  return null;
}

/*
 * ---------------------------------------------------------------------------
 * Where sponsored units go in a list
 * ---------------------------------------------------------------------------
 */

/**
 * Positions in the combined list (organic + sponsored) for `slots` units,
 * spread evenly and never first: `floor(i × total / (slots + 1))`. An empty
 * page gets none — a page of nothing but advertising is not a page.
 */
export function adSlotPositions(pageLength: number, slots: number): number[] {
  if (pageLength <= 0 || slots <= 0) return [];
  const total = pageLength + slots;
  const positions: number[] = [];
  for (let index = 1; index <= slots; index += 1) {
    const position = Math.max(1, Math.floor((index * total) / (slots + 1)));
    const previous = positions.at(-1);
    positions.push(previous !== undefined && position <= previous ? previous + 1 : position);
  }
  return positions.filter((position) => position < total);
}

/** Insert `units` into `items` at `adSlotPositions`, preserving both orders. */
export function interleaveSponsored<T>(items: readonly T[], units: readonly T[]): T[] {
  const positions = adSlotPositions(items.length, units.length);
  const result: T[] = [];
  let organic = 0;
  let sponsored = 0;
  const total = items.length + positions.length;
  for (let index = 0; index < total; index += 1) {
    if (sponsored < positions.length && positions[sponsored] === index) {
      const unit = units[sponsored];
      if (unit !== undefined) result.push(unit);
      sponsored += 1;
    } else {
      const item = items[organic];
      if (item !== undefined) result.push(item);
      organic += 1;
    }
  }
  return result;
}
