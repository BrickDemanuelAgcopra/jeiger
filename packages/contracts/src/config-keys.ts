/**
 * The runtime configuration catalogue (`CFG-1`).
 *
 * CLAUDE.md is explicit: product rules "live in the `config` table, never in
 * code". This file is not that table — it is the *schema* of that table: the
 * set of legal keys, the shape each value must take, and the documented
 * default. `apps/api`'s `config` module seeds and validates rows against it,
 * and the Super Admin's Central Settings screen renders it.
 *
 * Two rules keep this honest:
 *
 * 1. **Nothing here is unsourced.** Every key and every default names its
 *    origin in the `source` field — PDD §21, a feature-map section, an existing
 *    reviewed constant in this repository, or ADR-014 where feature map §38
 *    named a setting by description and gave it no value.
 * 2. **A value that is a product or legal decision has no default.** Tax rates,
 *    ranking/recommendation/ad weights, moderation thresholds, AI model ids,
 *    the dating like quota and `match.extend_limit` are listed in
 *    `CONFIG_KEYS_WITHOUT_DEFAULT`; `ConfigStore` refuses to serve them until an
 *    administrator supplies one. Guessing a number there would silently turn an
 *    open product question into shipped behaviour. The two weight sets that
 *    *do* ship a default — `feed.masonry_weights` (ADR-030) and
 *    `dating.weights` (ADR-073) — do so because a requirement states the
 *    ordering they encode, and every unstated lever in them ships at zero.
 *
 * `ConfigScopeLevel` here says at which level a key is *meant* to be overridden.
 * The scope of an actual row — `global`, `region:US`, `plan:<id>`, `brand:<id>`
 * — and the order they resolve in live in `./config-scope.ts`.
 */

import { z } from 'zod';
import { OCCASION_CATEGORY_KINDS_DEFAULT, OccasionCategoryKindsSchema } from './event-occasions.js';
import type { ConfigScopeKind } from './config-scope.js';
import { FLAG_PLATFORMS } from './flags.js';
import { FlagKeySchema } from './flag-keys.js';
import {
  LeaderboardRuleSchema,
  RpsBadgeThresholdsSchema,
  RpsCheatRulesSchema,
} from './rps-standings.js';
import { VIRTUAL_GOODS_MIN_AGE_FLOOR, VirtualGoodsEarnRulesSchema } from './virtual-goods.js';
import {
  CAPTCHA_ACTIONS,
  CaptchaActionSchema,
  CaptchaProviderSchema,
  ClientPlatformSchema,
  PASSWORD_MIN_LENGTH_FLOOR,
  RegistrationCountryRuleSchema,
} from './identity.js';
import { ADMIN_REASON_MIN_LENGTH } from './admin-users.js';
import {
  BROADCAST_BODY_HARD_MAX,
  BROADCAST_TITLE_HARD_MAX,
  BroadcastWindowLimitSchema,
  DEFAULT_BROADCAST_SENDER_LIMIT,
  DEFAULT_BROADCAST_SUBJECT_LIMIT,
} from './broadcasts.js';
import { DEFAULT_MARKETING_CAMPAIGN_LIMIT } from './marketing-campaigns.js';
import { TwoFactorPolicySchema } from './mfa.js';
import { LifetimeRefundPolicySchema } from './lifetime-plans.js';
import {
  DATA_LICENSING_K_CEILING,
  DATA_LICENSING_K_FLOOR,
  DataLicensingConsentBasisSchema,
} from './data-licensing.js';
import { DatingModeOffEffectsSchema } from './profile.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './pagination.js';
import { MEDIA_OWNER_TYPES, ModerationThresholdsSchema } from './media.js';
import { MessageReviewRulesSchema } from './chat-safety.js';
import { GifProviderSchema, GifRatingSchema } from './messaging.js';
import { CountryCodeSchema, CurrencyCodeSchema, IdSchema } from './primitives.js';
import { QaLimitsSchema, QaRagGroundingSchema } from './qa.js';
import { InboxAutomationRulesSchema } from './inbox-automation.js';
import { VoucherRulesSchema } from './vouchers.js';
import { ReservationFeeRulesSchema } from './reservation-fees.js';
import {
  DEFAULT_RESERVATION_BOOKING_RULES,
  ReservationBookingRulesSchema,
} from './reservations.js';
import {
  DEFAULT_WAIT_ESTIMATE_RULES,
  GuestRequestKeySchema,
  WaitEstimateRulesSchema,
} from './waitlist.js';
import {
  DEFAULT_GUEST_TEXTING_RULES,
  GuestTextingRulesSchema,
  NO_POS_PROVIDER,
  PosProviderKeySchema,
} from './guest-operations.js';
import { DEFAULT_GUEST_SURVEY_TEMPLATE, GuestSurveyTemplateSchema } from './guest-surveys.js';
import { RECURRENCE_COUNT_CEILING } from './event-recurrence.js';
import {
  ONLINE_PROVIDER_DEFAULTS,
  OnlineLinkPolicySchema,
  OnlineProvidersSchema,
} from './event-online.js';
import { INTEGRATION_OAUTH_DEFAULTS, IntegrationOauthProvidersSchema } from './event-calendar.js';
import { DuplicateThresholdsSchema } from './business.js';
import { BusinessPostReviewModeSchema } from './business-page.js';
import { ProductUrlPolicySchema } from './product.js';
import {
  GroupAllowedDomainsSchema,
  GroupDuplicateThresholdsSchema,
  GroupSlugRulesSchema,
} from './group.js';
import { MasonryColumnLadderSchema, MasonryWeightsSchema } from './feed.js';
import {
  AdBudgetLimitsSchema,
  AdInventorySchema,
  AdAuctionPricingSchema,
  AdRestrictedCategoriesSchema,
  AdReviewModeSchema,
  AdWeightsSchema,
  CLOSED_AD_INVENTORY,
  InvalidClickRulesSchema,
} from './ads.js';
import { AdCardRetryDaysSchema } from './ads-invoicing.js';
import {
  AdsOfflineAttributionRulesSchema,
  DEFAULT_OFFLINE_ATTRIBUTION_RULES,
} from './ads-attribution.js';
import { AdsAudienceRulesSchema, DEFAULT_AD_AUDIENCE_RULES } from './ads-audiences.js';
import { EmailAdFrequencyCapSchema } from './ads-email.js';
import {
  AppointmentRulesSchema,
  DEFAULT_APPOINTMENT_RULES,
  DEFAULT_SERVICE_LEAD_RULES,
  DEFAULT_SERVICE_METRICS_RULES,
  ServiceGuaranteeRulesSchema,
  ServiceLeadCreditRulesSchema,
  ServiceLeadRulesSchema,
  ServiceMetricsRulesSchema,
} from './services.js';
import {
  DatingWeightsSchema,
  DEFAULT_DATING_WEIGHTS,
  DEFAULT_MATCH_FIRST_MOVE_RULES,
  MatchFirstMoveRulesSchema,
} from './dating.js';
import { DEFAULT_INSTANT_MATCH_RULES, InstantMatchRulesSchema } from './instant-match.js';
import {
  DEFAULT_PROFILE_RECOMMENDATION_RULES,
  ProfileRecommendationRulesSchema,
} from './profile-recommendation.js';
import {
  COMMENT_DEPTH_CEILING,
  COMMUNITY_BODY_CEILING,
  COMMUNITY_TITLE_CEILING,
} from './event-comments.js';
import { DiscussionSortSchema } from './group-discussions.js';
import { ForumLimitsSchema, ForumSortSchema } from './forum.js';
import { ApiAbuseThresholdsSchema } from './public-api.js';
import {
  FeaturedOrganizerCriteriaSchema,
  ReputationScoringSchema,
  SuperOrganizerCriteriaSchema,
} from './organizer-reputation.js';
import {
  ReviewEliteCriteriaSchema,
  ReviewOfTheDayRulesSchema,
  ReviewRecommendationThresholdsSchema,
} from './review-recognition.js';
import { CaseRoutingRulesSchema } from './trust.js';
import { SupportSlaSchema } from './value-drivers.js';
import {
  DEFAULT_PHOTO_VERIFICATION_RULES,
  FaceCompareProviderSchema,
  IdDocumentTypeSchema,
  IdVerificationProviderSchema,
  PhotoVerificationRulesSchema,
  VerificationRetryRulesSchema,
} from './verification.js';
import { DEFAULT_LOCATION_SPOOF_RULES, LocationSpoofRulesSchema } from './location-spoof.js';
import {
  DEFAULT_TRUST_DETECTOR_REASONS,
  TrustDetectorThresholdsSchema,
} from './trust-detectors.js';
import {
  AiCapabilitySchema,
  AiModelPricingSchema,
  AiPromptKeySchema,
  AiProviderNameSchema,
} from './ai.js';
import { RPS_BANTER_HARD_MAX } from './rps-ai.js';
import { DIRECT_ORDERING_PROVIDER, OrderingProviderKeySchema } from './menus.js';
import {
  DEFAULT_RECEPTIONIST_CALL_LIMITS,
  DEFAULT_RECEPTIONIST_PHRASES,
  DEFAULT_RECEPTIONIST_RETENTION,
  DEFAULT_RECEPTIONIST_SPAM_RULES,
  ReceptionistCallLimitsSchema,
  ReceptionistLanguageSchema,
  ReceptionistPhrasesSchema,
  ReceptionistRetentionSchema,
  ReceptionistSpamRulesSchema,
  ReceptionistVoiceSchema,
  TelephonyProviderKeySchema,
} from './receptionist.js';
import { DEFAULT_HOST_PHRASES, HostPhrasesSchema } from './host.js';
import { ProrationBehaviorSchema } from './commerce.js';
import { GiftBreakagePolicySchema, GiftLimitsSchema, GiftRefundRulesSchema } from './gifts.js';
import { SettlementHoursSchema } from './settlements.js';
import { DUES_INTERVALS, DuesHoursSchema, DUES_TRIAL_DAYS_CEILING } from './dues.js';
import { VenueQuoteCancellationStepSchema } from './venue-quotes.js';
import { TOURNAMENT_PRIZE_MODES, TournamentFeeRailSchema } from './tournament-records.js';
import { FUNDRAISING_DURATION_DAYS_CEILING } from './fundraising.js';
import {
  CallConversationKindsSchema,
  CallLimitsSchema,
  CallJitsiSettingsSchema,
  RtcProviderSchema,
} from './calls.js';
import { COLLECTION_VISIBILITIES } from './collections.js';
import { REPLY_VISIBILITIES, REVIEW_SORTS } from './reviews.js';
import {
  SearchIndexRulesSchema,
  SearchSynonymsSchema,
  SearchVectorSchema,
  TimeOfDayBandsSchema,
  TypoToleranceSchema,
} from './search.js';
import {
  DEFAULT_SEARCH_RANKING_SCALES,
  SearchRankingScalesSchema,
  SearchRankingWeightsSchema,
} from './search-ranking.js';
import {
  DEFAULT_RECOMMENDATION_RELATED_SETTINGS,
  RecommendationRelatedSettingsSchema,
  RecommendationWeightsSchema,
} from './search-discovery.js';
import {
  SearchHybridSchema,
  SearchNaturalLanguageSchema,
  SearchSuggestionsSettingsSchema,
  SearchVoiceSchema,
} from './search-semantic.js';
import {
  DistanceAlgorithmSchema,
  GeocoderProviderSchema,
  IpGeolocationProviderNameSchema,
  IpHeaderMapSchema,
  LanguageTagSchema,
  TimezoneSchema,
} from './geo.js';
import {
  AnswersExportPolicySchema,
  DEFAULT_SENSITIVE_FIELD_RULES,
  FORM_FIELD_TYPES,
  FormFieldTypeSchema,
  SensitiveFieldRulesSchema,
} from './registration-form.js';

/**
 * The finest scope a key is *meant* to be overridden at.
 *
 * Distinct from a row's scope token (`config-scope.ts`): the column can hold
 * `brand:acme` for any key, and the resolver will honour it. This field is the
 * catalogue's statement of intent — what the Super Admin console offers as an
 * override level for this setting — not an enforcement boundary. `global` means
 * "one value for the whole platform"; `region` means "expected to differ by
 * country" (currency, tax, regulatory limits).
 */
export type ConfigScopeLevel = ConfigScopeKind;

export interface ConfigKeyDefinition<TSchema extends z.ZodType = z.ZodType> {
  /** The dotted key as written in the design docs. */
  readonly key: string;
  /** Validates any value written to the `config` table for this key. */
  readonly schema: TSchema;
  /** The documented default; `undefined` where the docs state none (see rule 2). */
  readonly default?: z.infer<TSchema>;
  readonly scope: ConfigScopeLevel;
  /** Where the key and its default come from — checked by review, not decoration. */
  readonly source: string;
  readonly description: string;
}

/**
 * Identity, but it pins the literal key and the exact schema.
 *
 * `const TKey` is what makes `ConfigKey` a closed union of every catalogued key
 * rather than `string`, and what lets `ConfigValueOf<K>` recover a single key's
 * value type. Without it `ConfigKeyDefinition['key']` widens to `string` and
 * `store.get('rps.best_of')` would be `Promise<unknown>` — the "typed accessor
 * for every key" this catalogue exists to provide.
 */
function define<const TKey extends string, TSchema extends z.ZodType>(
  definition: ConfigKeyDefinition<TSchema> & { readonly key: TKey },
): ConfigKeyDefinition<TSchema> & { readonly key: TKey } {
  return definition;
}

/*
 * ---------------------------------------------------------------------------
 * PDD §21 — Appendix, Configuration Keys Introduced (all sixteen rows)
 * ---------------------------------------------------------------------------
 */

const rpsKeys = [
  define({
    key: 'rps.best_of',
    schema: z
      .int()
      .positive()
      .refine((n) => n % 2 === 1, 'best_of must be odd so a match cannot draw'),
    default: 3,
    scope: 'global',
    source: 'PDD §21',
    description: 'Games per match.',
  }),
  define({
    key: 'rps.cycle_minutes',
    schema: z.int().positive(),
    default: 30,
    scope: 'global',
    source: 'PDD §21',
    description: 'Pick window per cycle.',
  }),
  define({
    key: 'rps.reminders',
    schema: z.array(z.int().positive()),
    default: [10, 1],
    scope: 'global',
    source: 'PDD §21',
    description: 'Countdown reminder offsets, in minutes before the cycle closes.',
  }),
  define({
    key: 'rps.double_no_pick',
    schema: z.enum(['cancel', 'replay', 'challengee_wins']),
    default: 'replay',
    scope: 'global',
    source: 'PDD §21, §9.1',
    description: 'Resolution when neither player picks within the cycle.',
  }),
  define({
    key: 'rps.outage_grace_minutes',
    schema: z.int().positive(),
    default: 60,
    scope: 'global',
    source: 'PDD §21',
    description:
      'How long the game server may be unavailable before the event falls back to FIFTY_FIFTY.',
  }),
  define({
    key: 'rps.render_mode',
    schema: z.enum(['3d', '2d']),
    default: '3d',
    scope: 'global',
    source: 'PDD §21, §9.3',
    description: 'Client render mode; low-end devices fall back to 2D.',
  }),
] as const;

const eventKeys = [
  define({
    key: 'event.max_participants',
    schema: z.int().positive(),
    default: 50,
    scope: 'global',
    source: 'PDD §21',
    description: 'Meetup Event participant cap.',
  }),
  define({
    key: 'event.counter_proposal_max_rounds',
    schema: z.int().positive(),
    default: 3,
    scope: 'global',
    source: 'PDD §21, §8.2',
    description: 'Renegotiation bound; the participant is Rejected once rounds exceed it.',
  }),
  define({
    key: 'event.invite_expiry_hours',
    schema: z.int().positive(),
    default: 72,
    scope: 'global',
    source: 'PDD §21, §8.4',
    description: 'Invitation link expiry.',
  }),
  define({
    key: 'event.charge_at',
    schema: z.enum(['on_confirm', 'T-24h', 'after_event']),
    default: 'on_confirm',
    scope: 'global',
    source: 'PDD §21, §13',
    description: 'Settlement timing for cost-share charges.',
  }),
  define({
    key: 'event.counter.auto_reverify_venue',
    schema: z.boolean(),
    default: false,
    scope: 'global',
    source: 'PDD §21; PRD §12.1 question 3',
    description: 'Re-request venue availability when a counter-proposal changes the venue.',
  }),
  define({
    key: 'date_event.require_match',
    schema: z.boolean(),
    default: true,
    scope: 'global',
    source: 'PDD §21; PRD §12.1 question 1',
    description: 'Restrict Date Event invitees to existing matches.',
  }),
  /*
   * P69 · `DATE-6`. Share Date's link is "expiring" (PDD §10, feature map §15)
   * and no document says for how long. It is measured from the date's end —
   * start plus duration, recomputed on every read, so a rescheduled date moves
   * it — because a friend keeping watch needs the link through the evening,
   * and not a week later. 24 hours is a working default (PRD §12 q399).
   */
  define({
    key: 'share_date.expiry_hours_after_end',
    schema: z.int().min(1).max(720),
    default: 24,
    scope: 'global',
    source: 'PDD §10, feature map §15 ("expiring token") — working default, PRD §12 q399',
    description:
      'How long a Share Date link keeps working after the date ends (start plus duration), in hours.',
  }),
  /*
   * P69. How many trusted contacts one Share Date may notify. Feature map §15
   * says "trusted contact" without a number; each contact is an email or SMS
   * JEIGER sends to somebody who is not an account, so it is bounded like any
   * other outbound fan-out. Working default (PRD §12 q400).
   */
  define({
    key: 'share_date.max_contacts',
    schema: z.int().min(0).max(20),
    default: 5,
    scope: 'global',
    source: 'Feature map §15 ("trusted contact") — working default, PRD §12 q400',
    description:
      'How many trusted contacts one Share Date may name for JEIGER to send the link to. 0: link only.',
  }),
  define({
    key: 'venue.request_on_send',
    schema: z.boolean(),
    default: false,
    scope: 'global',
    source: 'PDD §21, §8.5',
    description: 'Request venue availability at event send rather than at confirmation.',
  }),
  /*
   * TASK-241c · `EVT-23` (PRD §12 q1348, ADR-180 §3–4). Instant booking: how
   * long an organizer's hold on a venue's courts lasts before it lapses, and the
   * lowest verification tier (`BIZ-9`) a venue must reach to offer it. Working
   * defaults; both grant rather than decide against anybody.
   */
  define({
    key: 'venue.manual_payment_countries',
    schema: z.array(z.string().regex(/^[A-Z]{2}$/u)).max(50),
    default: ['PH'],
    scope: 'global',
    source: 'PRD EVT-26, §12 q1494, q1496 — owner 2026-12-12 (the Philippines first)',
    description:
      'Countries (ISO 3166-1 alpha-2, the venue’s own) whose venues are paid by QR and confirmed by the venue, when they keep a payment profile.',
  }),
  define({
    key: 'venue.manual_payment_minutes',
    schema: z.int().min(5).max(240),
    default: 30,
    scope: 'global',
    source: 'PRD EVT-26, §12 q1494 — working default',
    description:
      'How long the courts stay held while the organizer pays the venue’s QR and sends the proof.',
  }),
  define({
    key: 'venue.manual_confirm_hours',
    schema: z.int().min(1).max(168),
    default: 12,
    scope: 'global',
    source: 'PRD EVT-26, §12 q1494 — working default',
    description:
      'How long the venue has to answer a proof of payment (never past the slot’s start) before the hold lapses.',
  }),
  define({
    key: 'venue.manual_receipt_retention_days',
    schema: z.int().min(1).max(3_650),
    default: 90,
    scope: 'global',
    source:
      'PRD EVT-26, §12 q1494 — working default (Data Privacy Act: kept no longer than needed)',
    description: 'Days after the slot a receipt photo is kept before it is deleted.',
  }),
  define({
    key: 'venue.calendar_slot_minutes',
    schema: z.int().min(5).max(240),
    // OpenCourt.ph's courts start on the hour.
    default: 60,
    scope: 'global',
    source: 'PRD EVT-25, §12 q1493 — working default (OpenCourt.ph, 2026-12-12)',
    description:
      'How far apart the start times of a venue availability calendar are, in minutes, from each opening window.',
  }),
  define({
    key: 'venue.calendar_max_days',
    schema: z.int().min(1).max(62),
    default: 42,
    scope: 'global',
    source: 'PRD EVT-25, §12 q1493 — working default (six weeks: a month view and its edges)',
    description: 'The most days one venue availability calendar read may cover.',
  }),
  define({
    key: 'venue.hold_minutes',
    schema: z.int().min(1).max(120),
    default: 10,
    scope: 'global',
    source: 'PRD EVT-23, §12 q1348 — working default (ADR-180 §3)',
    description:
      'How long an instant booking holds the courts before Send (or the facility payment) confirms it.',
  }),
  define({
    key: 'venue.demand_multiplier_max_bp',
    schema: z.int().min(10_000).max(100_000),
    // ×2: a full slot never costs more than twice its rate.
    default: 20_000,
    scope: 'global',
    source:
      'PRD RST-7, MON-3, §12 q1467 — working default (TASK-243p, owner 2026-11-27: clamped by a platform max)',
    description:
      'The highest demand multiplier any venue may charge, in basis points (10000 = ×1). A venue tier above it is charged at it.',
  }),
  define({
    key: 'venue.demand_multiplier_floor_bp',
    schema: z.int().min(1).max(10_000),
    // ×0.5: an empty slot may be discounted to half its rate, no further.
    default: 5_000,
    scope: 'global',
    source:
      'PRD RST-7, MON-3, §12 q1467 — working default (TASK-243p, owner 2026-11-27: clamped by a platform floor)',
    description:
      'The lowest demand multiplier any venue may charge, in basis points (10000 = ×1). A venue tier below it is charged at it.',
  }),
  define({
    key: 'venue.waitlist_claim_minutes',
    schema: z.int().min(1).max(120),
    default: 15,
    scope: 'global',
    source: 'PRD RST-6, §12 q1460 — working default (ADR-181 §5)',
    description:
      'How long lanes offered to the head of a venue waitlist are held for that organizer before they pass to the next in line.',
  }),
  define({
    key: 'venue.payment_due_hours',
    schema: z.int().min(1).max(168),
    default: 24,
    scope: 'global',
    source: 'PRD EVT-23, §12 q1348 — working default (ADR-180 §5)',
    description:
      'How long an organizer has to prepay the court after a priced venue request is accepted, before it is withdrawn.',
  }),
  define({
    key: 'venue.league_charge_lead_hours',
    schema: z.int().min(1).max(336),
    // Three days: room for two retries a day apart before the week is played.
    default: 72,
    scope: 'global',
    source: 'PRD RST-6, RST-7, §12 q1351 — working default (ADR-181 §5, TASK-243m)',
    description:
      'How long before each league week starts its facility payment is charged on the organizer’s saved card.',
  }),
  define({
    key: 'venue.league_retry_hours',
    schema: DuesHoursSchema,
    // A day and two days after the first attempt, so the last falls before the week.
    default: [24, 48],
    scope: 'global',
    source:
      'PRD RST-6, RST-7, §12 q1351 — working default (ADR-181 §5); mirrors dues.retry_schedule_hours',
    description:
      'Hours after a league week’s first charge at which a declined card is tried again, in order. When the list is spent the week stays unpaid; the league goes on.',
  }),
  define({
    key: 'venue.instant_book_min_tier',
    schema: z.enum(['listed', 'claimed', 'verified', 'licensed']),
    default: 'verified',
    scope: 'global',
    source: 'PRD EVT-23, BIZ-9, §12 q1348 — owner decision 2026-11-22 (ADR-180 §4)',
    description:
      'The lowest verification tier a venue must hold to offer instant booking (listed, claimed, verified, licensed).',
  }),
  /*
   * P43 · `EVT-3`, `EVT-5`, `EVT-6`. Feature map §11's Super Admin column:
   * "Character limits, editor rules, file limits, scheduling limits, max
   * topics, host permissions, AI config, cancellation rules, restore/archive"
   * and, on the Theme row, "max products". None of them has a number in any
   * document; each default below is an ADR-051 working value that says which
   * way it errs. Two existing rules are reused rather than restated:
   * `taxonomy.max_topics_per_event` (§11's "max 5") and `event.max_participants`
   * (PDD §21), and file limits are `media.*`'s per-owner rows.
   */
  define({
    key: 'event.title_max_length',
    schema: z.int().min(8).max(500),
    // A hundred and twenty, matching `group.name_max_length`: a title is a
    // heading on a card, not a description.
    default: 120,
    scope: 'brand',
    source: 'Feature map §11 ("Character limits") — ADR-051 working default',
    description: 'Longest title an event may carry.',
  }),
  define({
    key: 'event.description_max_length',
    schema: z.int().min(100).max(100_000),
    // Ten thousand: twice a group's, because an event page carries the agenda,
    // directions and "how to find us" in one body.
    default: 10_000,
    scope: 'brand',
    source: 'Feature map §11 ("rich description", "Character limits") — ADR-051 working default',
    description: 'Longest description an event may carry.',
  }),
  define({
    key: 'event.max_hosts',
    schema: z.int().min(1).max(100),
    default: 10,
    scope: 'brand',
    source: 'Feature map §11 ("hosts", "host permissions") — ADR-051 working default',
    description: 'How many hosts one event may name.',
  }),
  define({
    key: 'event.max_speakers',
    schema: z.int().min(0).max(100),
    default: 10,
    scope: 'brand',
    source: 'Feature map §11 ("speakers") — ADR-051 working default',
    description: 'How many speakers one event may name.',
  }),
  define({
    key: 'event.max_templates',
    schema: z.int().min(1).max(1_000),
    /*
     * Fifty. P87b · feature map §11 row 13 gives the Super Admin "availability"
     * and no number, and §27 none either. A blueprint is cheap and an organizer
     * running a weekly quiz, a monthly social and a seasonal fundraiser wants a
     * handful, not one; fifty is far beyond anyone's working set and low enough
     * that a script cannot fill the table.
     *
     * It bounds what one account *keeps*, not what it may do: nothing here
     * decides whether templates are available at all, which is the
     * `event.create.template` entitlement and the `event_templates` flag.
     */
    default: 50,
    scope: 'brand',
    source:
      'Feature map §11 row 13 ("Template versioning, availability") — ADR-107 working default',
    description: 'How many event templates one account may keep.',
  }),
  define({
    key: 'event.min_lead_minutes',
    schema: z.int().min(0).max(525_600),
    // Zero: an event may start as soon as it is published. Errs permissive,
    // because a spontaneous "coffee in ten minutes" is a real use and a lead
    // time is an operator's decision to add, not a default to discover.
    default: 0,
    scope: 'region',
    source: 'Feature map §11 ("scheduling limits") — ADR-051 working default',
    description: 'How far in the future an event must start when it is published.',
  }),
  define({
    key: 'event.max_advance_days',
    schema: z.int().min(1).max(3_650),
    // A year: far enough for an annual meet-up, short enough that a typo in the
    // year is caught.
    default: 365,
    scope: 'region',
    source: 'Feature map §11 ("scheduling limits") — ADR-051 working default',
    description: 'How far ahead an event may be scheduled.',
  }),
  define({
    key: 'event.max_duration_minutes',
    schema: z.int().min(15).max(525_600),
    // A week: covers a festival or a retreat; anything longer is a series,
    // which is P49's recurrence.
    default: 10_080,
    scope: 'brand',
    source: 'Feature map §11 ("duration", "scheduling limits") — ADR-051 working default',
    description: 'Longest duration a single event may have.',
  }),
  define({
    key: 'event.max_theme_products',
    schema: z.int().min(1).max(100),
    // Ten. `EVT-5` says "admin max" and gives none; ten is enough for a tasting
    // menu and few enough that the invitation email stays a readable page.
    default: 10,
    scope: 'brand',
    source:
      'PRD EVT-5 ("+ to add more (admin max)"); feature map §11 ("Theme rules, max products") — ADR-051 working default',
    description: 'How many products one event may carry as its Theme.',
  }),
  define({
    key: 'event.min_theme_products',
    schema: z.int().min(0).max(100),
    // One. The owner, 2026-11-21: "The products are always constant, the
    // organizer should add at least one product in the form." Asked when a
    // Meetup or Date Event is published (Send), never on a draft's save.
    default: 1,
    scope: 'brand',
    source: 'PRD EVT-5, EVT-21; PRD §12 q1347 (owner, 2026-11-21)',
    description:
      'How many Theme products a Meetup or Date Event needs before it can be sent. 0 turns the rule off.',
  }),
  define({
    key: 'event.occasion_category_kinds',
    schema: OccasionCategoryKindsSchema,
    // TASK-251 (owner 2026-12-01): which categories make a product card a
    // venue's. A business filed under one of these slugs, or beneath one, is
    // a `hospitality` venue (Host a Party) or a `sport` one (also Get a
    // Friendly Game Going). The venue types a business offers count too.
    default: OCCASION_CATEGORY_KINDS_DEFAULT,
    scope: 'brand',
    source: 'PRD HOME-3, EVT-23; PRD §12 q1479 (owner, 2026-12-01)',
    description:
      'Category slug → venue kind (hospitality | sport): which product cards offer Host a Party and Get a Friendly Game Going.',
  }),
  define({
    key: 'event.cancel_cutoff_minutes',
    schema: z.int().min(0).max(525_600),
    // Zero: an organizer may cancel right up to the start. After the start the
    // event has happened, and cancelling it would rewrite history for everyone
    // who went; that part is not configurable.
    default: 0,
    scope: 'region',
    source: 'Feature map §11 ("cancellation rules") — ADR-051 working default',
    description: 'How many minutes before its start an event stops being cancellable.',
  }),
  define({
    key: 'event.participant_invites_per_day',
    schema: z.int().min(1).max(100_000),
    /*
     * Two hundred per organizer per day: four full events at PDD §21's
     * `event.max_participants` of 50. It exists for `EVT-6`'s "invite
     * anti-spam", and it is enforced on top of the `invitation` throttle bucket,
     * which bounds requests rather than people added.
     */
    default: 200,
    scope: 'region',
    source:
      'PRD EVT-6 ("anti-spam"); feature map §11 ("invite anti-spam") — ADR-051 working default',
    description: 'How many participants one organizer may add across all events in a day.',
  }),
  /*
   * TASK-170 · `EVT-11` (PRD §12 q1266). The picker answers names to choose
   * from, never a directory: twenty is a screenful, and the sources are each
   * bounded before they are merged.
   */
  define({
    key: 'event.invitee_suggestions_max',
    schema: z.int().min(1).max(50),
    default: 20,
    scope: 'global',
    source: 'PRD EVT-11; PRD §12 q1266 — TASK-170 working default',
    description: 'The most people one invitee-picker read suggests.',
  }),
  define({
    key: 'event.max_cohosts',
    schema: z.int().min(1).max(50),
    default: 10,
    scope: 'global',
    source: 'PRD EVT-14; PRD §12 q1265 — prod operator working default (2026-10-24)',
    description: 'How many co-hosts, pending and accepted together, one Meetup Event may have.',
  }),
  define({
    key: 'media.max_animated_frames',
    schema: z.int().min(2).max(1000),
    default: 120,
    scope: 'global',
    source: 'PRD EVT-15, MED-1; PRD §12 q1273 — TASK-172 working default',
    description: 'The most frames an animated poster may have; more is refused, never flattened.',
  }),
  define({
    key: 'media.max_animated_pixels',
    schema: z.int().min(1_000_000).max(500_000_000),
    default: 50_000_000,
    scope: 'global',
    source: 'PRD EVT-15, MED-1; PRD §12 q1273 — TASK-172 working default',
    description: 'The most decoded pixels (frames × width × height) an animated poster may have.',
  }),
  /*
   * P49 · `EVT-8`, `EVT-9`. Feature map §11's Super Admin column: "Recurrence
   * engine, limits", "Allowed providers, Zoom OAuth, privacy rule", "Calendar
   * config, integration mgmt". No document gives a number; each default is an
   * ADR-057 working value that says which way it errs (PRD §12 q280).
   */
  define({
    key: 'event.recurrence_max_occurrences',
    schema: z.int().min(2).max(RECURRENCE_COUNT_CEILING),
    // Fifty-two: a weekly meet-up for a year. A series that runs longer is
    // renewed by copying an occurrence, which is a moment an organizer notices.
    default: 52,
    scope: 'brand',
    source: 'Feature map §11 ("max repeats") — ADR-057 working default',
    description:
      'Most occurrences one repeating event may have, and the end of a rule that names none.',
  }),
  define({
    key: 'event.recurrence_horizon_days',
    schema: z.int().min(7).max(730),
    // Ninety days of occurrences exist as events at any time: far enough for a
    // monthly series to show three dates, near enough that a cancelled series
    // leaves a quarter of cancellations rather than a year of them.
    default: 90,
    scope: 'brand',
    source: 'Feature map §11 ("Recurrence engine") — ADR-057 working default',
    description: 'How far ahead the occurrences of a repeating event are created.',
  }),
  define({
    key: 'event.recurrence_materialise_cron',
    schema: z.string().min(9).max(100),
    // Daily at 02:30 UTC, away from the quota reset and the erasure sweep.
    default: '30 2 * * *',
    scope: 'global',
    source: 'Feature map §11 ("Recurrence engine") — ADR-057 working default',
    description: 'When the job that creates upcoming occurrences of repeating events runs (UTC).',
  }),
  define({
    key: 'event.online_providers',
    schema: OnlineProvidersSchema,
    default: ONLINE_PROVIDER_DEFAULTS,
    scope: 'brand',
    source: 'Feature map §11 ("provider whitelist", "Allowed providers") — ADR-057 working default',
    description:
      'Meeting providers an online or hybrid event may link to, and the hosts their links use.',
  }),
  define({
    key: 'event.online_link_policy',
    schema: OnlineLinkPolicySchema,
    // The organizer decides, and the form's own default is hidden (q274). Errs
    // towards the organizer: `always_hidden` is one write away for a region
    // that wants it.
    default: 'organizer_choice',
    scope: 'region',
    source: 'Feature map §11 ("hide link until RSVP", "privacy rule") — ADR-057 working default',
    description:
      'Whether each event decides if its meeting link waits for an RSVP, or every link does.',
  }),
  define({
    key: 'event.online_instructions_max_length',
    schema: z.int().min(50).max(10_000),
    default: 2_000,
    scope: 'brand',
    source: 'Feature map §11 ("instructions") — ADR-057 working default',
    description: 'Longest joining instructions an online or hybrid event may carry.',
  }),
  define({
    key: 'calendar.feed_past_days',
    schema: z.int().min(0).max(365),
    // A month back: enough that last week's event is still in a subscribed
    // calendar, few enough that a feed stays small.
    default: 30,
    scope: 'brand',
    source: 'Feature map §11 (".ics", "Calendar config") — ADR-057 working default',
    description: 'How many days of past events a personal calendar feed keeps.',
  }),
  define({
    key: 'calendar.feed_base_url',
    schema: z.url(),
    // A calendar application fetches the feed itself, with no browser and no
    // web app in between, so the URL is the API's public origin — the `api`
    // host in `infra/helm/jeiger/values-prod.yaml` — not `notification.web_base_url`.
    default: 'https://api.jeiger.com',
    scope: 'brand',
    source: 'Feature map §11 (".ics"); infra/helm/jeiger/values-prod.yaml (hosts.api)',
    description: 'Public origin of the API that personal calendar feed URLs are built on.',
  }),
  define({
    key: 'calendar.feed_max_events',
    schema: z.int().min(10).max(5_000),
    default: 500,
    scope: 'global',
    source: 'Feature map §11 (".ics", "Calendar config") — ADR-057 working default',
    description: 'Most events one personal calendar feed or Google Calendar sync carries.',
  }),
  define({
    key: 'calendar.sync_upcoming_days',
    schema: z.int().min(7).max(730),
    default: 365,
    scope: 'brand',
    source: 'Feature map §11 ("Google Calendar", "Calendar config") — ADR-057 working default',
    description: 'How far ahead events are pushed to a connected Google Calendar.',
  }),
  define({
    key: 'calendar.sync_cron',
    schema: z.string().min(9).max(100),
    // Nightly reconciliation at 03:45 UTC: the push on every change is the
    // primary path, and this repairs whatever a provider outage lost.
    default: '45 3 * * *',
    scope: 'global',
    source: 'Feature map §11 ("Google Calendar", "integration mgmt") — ADR-057 working default',
    description: 'When every connected Google Calendar is reconciled (UTC).',
  }),
  define({
    key: 'integrations.oauth',
    schema: IntegrationOauthProvidersSchema,
    default: INTEGRATION_OAUTH_DEFAULTS,
    scope: 'brand',
    source:
      'Feature map §11 ("Zoom OAuth", "Google Calendar", "integration mgmt"); endpoints from Zoom’s ' +
      'OAuth guide and Google’s OAuth 2.0 web-server and Calendar API v3 references',
    description:
      'Zoom and Google Calendar connections: enabled, client id, endpoints, scopes and redirect URI. ' +
      'Client secrets are environment values, never rows.',
  }),
  /*
   * P84a · `EVT-3`'s "AI generation" and feature map §33's "AI event planner".
   * §11's Super Admin column says "AI config" and names nothing; §33 says
   * "Prompts, token & daily limits, plan entitlement, quotas". The entitlement
   * and the quota are `event.ai_generate` in the matrix, and the token and
   * daily limits are the `ai_prompts` row's own columns — so what is left for
   * this module to hold is *which prompt*, *how long a request may wait*, and
   * *how much is shown to the model*. ADR-096.
   *
   * Both prompt keys ship **named but unregistered**: `ai_prompts` is empty on
   * a fresh deployment, so gate 2 refuses at `unknown_prompt` — before `can()`,
   * so nothing is spent — and an administrator reading the key knows what to
   * call the prompt they write. The `qa.rag_prompt_key` posture.
   */
  define({
    key: 'event.ai_draft_prompt_key',
    schema: AiPromptKeySchema,
    default: 'event.draft',
    scope: 'global',
    source:
      'Feature map §11 ("AI generation", "AI config"); §33; PRD EVT-3 — P71 prompt-key pattern',
    description:
      'The `ai_prompts` key that drafts an event; must answer {"title","description"} within event.title_max_length and event.description_max_length. With no such prompt, POST /events/ai-generate refuses and the quota is handed back.',
  }),
  define({
    key: 'event.ai_draft_timeout_ms',
    schema: z.int().min(100).max(30_000),
    /*
     * Ten seconds: twice `qa.rag_timeout_ms`, because a description is prose
     * of several paragraphs rather than a sentence, and still far below
     * `ai.timeout_ms`'s sixty — this is a synchronous HTTP handler and an API
     * replica holding one open for a minute is a replica serving nobody.
     */
    default: 10_000,
    scope: 'global',
    source: 'Feature map §11 ("AI config") — no number documented; ADR-096 working default',
    description: 'How long an event draft waits for the model before it is refused.',
  }),
  define({
    key: 'event.ai_plan_prompt_key',
    schema: AiPromptKeySchema,
    default: 'event.plan',
    scope: 'global',
    source:
      'Feature map §33 ("AI event planner (suggest venue/products/cost split)", "Prompt config")',
    description:
      'The `ai_prompts` key that plans an event; must answer venue, product and split picks by the tags it was offered. With no such prompt, no plan is offered.',
  }),
  define({
    key: 'event.ai_plan_timeout_ms',
    schema: z.int().min(100).max(30_000),
    // Longer than a draft: the planner reads a list of venues and products
    // before it answers three sections rather than two fields.
    default: 15_000,
    scope: 'global',
    source: 'Feature map §33 ("Prompt config") — no number documented; ADR-096 working default',
    description: 'How long an event plan waits for the model before it is refused.',
  }),
  define({
    key: 'event.ai_plan_candidates',
    schema: z
      .object({ venues: z.int().min(0).max(50), products: z.int().min(0).max(100) })
      .strict(),
    /*
     * Ten venues and twenty products — a prompt of roughly a page, which
     * `ai.max_input_tokens` bounds above. This is also the cost lever: what a
     * plan costs is mostly what was shown to the model, and setting either to
     * zero drops that section from the prompt entirely rather than turning the
     * planner off, which is how a deployment offers a venue suggestion without
     * sending its product catalogue to a vendor.
     */
    default: { venues: 10, products: 20 },
    scope: 'region',
    source: 'Feature map §33 ("Prompt config") — no numbers documented; ADR-096 working defaults',
    description:
      'How many venues and products the planner offers the model to choose between. Zero for either drops that section from the prompt.',
  }),
] as const;

/** A cron pattern, as `privacy.erasure_sweep_cron` validates one. */
const CronPatternSchema = z
  .string()
  .min(9)
  .max(100)
  .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern');

const rsvpKeys = [
  /*
   * P48 · `RSVP-1`. Feature map §14's Super Admin column: "Statuses, max
   * capacity, guest limits, timing rules, field limits, plan entitlement". The
   * plan entitlement is `attendees.max` (a feature key, not a row here); none of
   * the rest has a number in any document, so each default is an ADR-056
   * working value that says which way it errs (PRD §12 q266).
   */
  define({
    key: 'rsvp.max_capacity',
    schema: z.int().min(1).max(1_000_000),
    // Ten thousand: a platform ceiling above any plan a meet-up needs, low enough
    // that a typo'd capacity of 1e9 is refused rather than stored.
    default: 10_000,
    scope: 'region',
    source: 'Feature map §14 ("max capacity") — ADR-056 working default',
    description: 'The largest capacity any event may set, whatever its plan allows.',
  }),
  define({
    key: 'rsvp.max_guests_per_rsvp',
    schema: z.int().min(0).max(100),
    // Five: a family, not a coach party.
    default: 5,
    scope: 'region',
    source: 'Feature map §14 ("guests/plus-one", "guest limits") — ADR-056 working default',
    description: 'The most guests one RSVP may bring, whatever an organizer sets.',
  }),
  /*
   * TASK-173 · `RSVP-6`, `RSVP-7` (PRD §12 q1265, q1275). The Meetup RSVP's
   * defaults; each per-event setting starts from these and the ceiling above
   * still bounds the +1s.
   */
  define({
    key: 'rsvp.plus_ones_max',
    schema: z.int().min(0).max(100),
    default: 1,
    scope: 'region',
    source: 'PRD RSVP-6; PRD §12 q1265 — prod operator working default (2026-10-24)',
    description:
      'The +1s a new Meetup allows each guest, before its hosts change it (never above rsvp.max_guests_per_rsvp).',
  }),
  define({
    key: 'event.email_invites_max',
    schema: z.int().min(1).max(10_000),
    default: 500,
    scope: 'region',
    source: 'PRD NOT-3; PRD §12 q1265 — prod operator working default (2026-10-24)',
    description:
      'Guests one Meetup may invite by email; event.max_participants still bounds the cost-share participants.',
  }),
  define({
    key: 'event.guest_import_max_bytes',
    schema: z.int().min(1_024).max(5_242_880),
    default: 524_288,
    scope: 'global',
    source: 'PRD NOT-3; PRD §12 q1278 — TASK-174 working default',
    description:
      'The largest CSV or XLSX guest list a host may import; an XLSX may unpack to at most eight times this.',
  }),
  define({
    key: 'event.meetup_reminders',
    schema: z
      .object({
        unansweredMinutes: z.array(z.int().min(1).max(43_200)).max(5),
        goingMinutes: z.array(z.int().min(1).max(43_200)).max(5),
      })
      .strict(),
    default: { unansweredMinutes: [10_080], goingMinutes: [120] },
    scope: 'region',
    source: 'PRD NOT-4; PRD §12 q1265, q1280 — prod operator working default (2026-10-24)',
    description:
      'When a Meetup reminds its guests, in minutes before the start: Maybe and unanswered guests, and Going ones.',
  }),
  define({
    key: 'greeting_card.message_max_length',
    schema: z.int().min(20).max(2_000),
    default: 600,
    scope: 'global',
    source: 'PRD EVT-17; PRD §12 q1285 — TASK-176 working default',
    description: 'The longest message a greeting card may carry.',
  }),
  define({
    key: 'greeting_card.max_per_user',
    schema: z.int().min(1).max(10_000),
    default: 100,
    scope: 'global',
    source: 'PRD EVT-17; PRD §12 q1285 — TASK-176 working default',
    description: 'The most greeting cards one account may keep.',
  }),
  define({
    key: 'event.share_link_rsvp',
    schema: z.boolean(),
    default: true,
    scope: 'global',
    source: 'PRD RSVP-6; PRD §12 q1265 — prod operator working default (2026-10-24)',
    description:
      'Whether a new Meetup lets people with its share link RSVP, before its hosts change it.',
  }),
  define({
    key: 'rsvp.guest_pass_days',
    schema: z.int().min(1).max(365),
    default: 30,
    scope: 'global',
    source: 'PRD RSVP-7; PRD §12 q1275 — TASK-173 working default',
    description:
      'How many days after a Meetup ends a guest pass (the cookie a guest without an account answers with) stops working.',
  }),
  define({
    key: 'rsvp.guest_retention_days',
    schema: z.int().min(1).max(365),
    default: 30,
    scope: 'global',
    source: 'PRD RSVP-7; PRD §12 q1262 — TASK-173 working default',
    description:
      'How many days after a Meetup ends its guests without an account are erased (the 28-day erasure job runs it).',
  }),
  define({
    key: 'canva.client_id',
    schema: z.string().max(200),
    default: '',
    scope: 'global',
    source: 'PRD EVT-18; PRD §12 q1269 — TASK-177',
    description:
      "The Canva Connect app's client id. Empty leaves Design with Canva unavailable; the secret is CANVA_CLIENT_SECRET.",
  }),
  define({
    key: 'canva.redirect_uris',
    schema: z.array(z.url()).max(10),
    default: [],
    scope: 'global',
    source: 'PRD EVT-18; PRD §12 q1286 — TASK-177',
    description:
      'The redirect URIs registered at Canva. The derived <web base>/api/canva/callback is used only when it is listed here.',
  }),
  define({
    key: 'canva.authorize_url',
    schema: z.url(),
    default: 'https://www.canva.com/api/oauth/authorize',
    scope: 'global',
    source: 'PRD EVT-18; PRD §12 q1286 — TASK-177 (Canva Connect docs)',
    description:
      "Canva's authorization page. In production it must be on www.canva.com; loopback is for the tests' fake Canva.",
  }),
  define({
    key: 'canva.api_base_url',
    schema: z.url(),
    default: 'https://api.canva.com/rest',
    scope: 'global',
    source: 'PRD EVT-18; PRD §12 q1286 — TASK-177 (Canva Connect docs)',
    description:
      "Canva's Connect API, the token endpoint included. In production it must be on api.canva.com.",
  }),
  define({
    key: 'canva.export_hosts',
    schema: z.array(z.string().regex(/^[a-z0-9.-]{1,253}$/u)).max(10),
    default: ['export-download.canva.com'],
    scope: 'global',
    source: 'PRD EVT-18; PRD §12 q1286 — TASK-177',
    description: 'The hosts a Canva export may be downloaded from (https, no redirects).',
  }),
  define({
    key: 'canva.export_max_bytes',
    schema: z.int().min(65_536).max(52_428_800),
    default: 10_485_760,
    scope: 'global',
    source: 'PRD EVT-18; PRD §12 q1286 — TASK-177 working default',
    description:
      "The largest Canva export downloaded; the upload's own image limit then applies too.",
  }),
  define({
    key: 'canva.export_wait_seconds',
    schema: z.int().min(2).max(60),
    default: 20,
    scope: 'global',
    source: 'PRD EVT-18; PRD §12 q1286 — TASK-177 working default',
    description: 'How long an import waits for Canva\'s export job before answering "try again".',
  }),
  define({
    key: 'rsvp.max_questions',
    schema: z.int().min(0).max(100),
    default: 10,
    scope: 'brand',
    source:
      'Feature map §14 ("RSVP question, registration form", "field limits") — ADR-056 working default',
    description: 'How many RSVP questions one event may ask.',
  }),
  define({
    key: 'rsvp.question_max_length',
    schema: z.int().min(20).max(2_000),
    default: 300,
    scope: 'brand',
    source: 'Feature map §14 ("field limits") — ADR-056 working default',
    description: 'Longest label an RSVP question may have.',
  }),
  define({
    key: 'rsvp.answer_max_length',
    schema: z.int().min(20).max(20_000),
    default: 1_000,
    scope: 'brand',
    source: 'Feature map §14 ("field limits") — ADR-056 working default',
    description: 'Longest answer an attendee may give to one RSVP question.',
  }),
  define({
    key: 'rsvp.limited_attendee_preview',
    schema: z.int().min(0).max(100),
    // Five names: enough to recognise a friend, not the list feature map §29 sells.
    default: 5,
    scope: 'global',
    source:
      'Feature map §14 ("full for premium, limited for free"); §29 ("full attendee list") — ADR-056 working default',
    description: 'How many attendee names a viewer without `attendee_list.full` sees.',
  }),
  define({
    key: 'rsvp.insights_min_cohort',
    schema: z.int().min(2).max(100),
    // Five: the smallest group in which a count stops identifying one person in
    // a room of people who can see each other. Errs private.
    default: 5,
    scope: 'region',
    source:
      'Feature map §14 ("age/gender insights", "privacy/aggregation rules") — ADR-056 working default',
    description: 'The fewest attendees an insight row may describe; smaller rows are suppressed.',
  }),
  define({
    key: 'rsvp.reminder_offsets_minutes',
    schema: z.array(z.int().min(1).max(43_200)).max(5),
    // A day and an hour before, the pair `rps.reminders` also uses two of.
    default: [1_440, 60],
    scope: 'region',
    source: 'Feature map §32 (Events: "reminder"); PRD RSVP-1 — ADR-056 working default',
    description: 'Minutes before an event starts at which attendees are reminded.',
  }),
  define({
    key: 'rsvp.remind_maybe',
    schema: z.boolean(),
    // Off: a "Maybe" asked not to be counted, and a reminder is a nudge they did not ask for.
    default: false,
    scope: 'global',
    source: 'Feature map §14 ("Yes/Maybe"), §32 ("reminder") — ADR-056 working default',
    description: 'Whether Maybe answers receive event reminders as well as Yes answers.',
  }),

  /*
   * P86a · `RSVP-2` and `RSVP-3`. Feature map §14 row 2's Super Admin column is
   * "Waitlist toggle, ordering, subscription weighting, templates" and row 4's
   * is "QR service, window offsets, status mgmt, retention, reporting".
   *
   * Two of the six numbers below are **stated in a document** — PRD `RSVP-3`
   * says "1h before → 24h after" — and are the only defaults here that are not
   * an ADR-103 working value. Of the rest, the weighting ships at **zero** and
   * the retention ships **unset**, for the reasons each row gives.
   */
  define({
    key: 'rsvp.waitlist_claim_window_minutes',
    schema: z.int().min(5).max(10_080),
    // A day. The restaurant's twin is ten minutes because a table is being held
    // now; a place at an event is days away, and somebody offered one overnight
    // must still have it in the morning.
    default: 1_440,
    scope: 'region',
    source: 'Feature map §14 row 2 ("claim window") — ADR-103 working default',
    description:
      'How long a promoted waitlist entry has to claim its place before it is passed on.',
  }),
  define({
    key: 'rsvp.waitlist_max_entries',
    schema: z.int().min(1).max(100_000),
    // `waitlist.max_parties`' shape and a thousand-fold its size: an event's
    // queue is the whole internet's, not one dining room's.
    default: 1_000,
    scope: 'global',
    source: 'Feature map §14 row 2; `waitlist.max_parties` — ADR-103 working default',
    description: 'How many people may be queueing on one event at once.',
  }),
  define({
    key: 'rsvp.waitlist_priority_bonus_minutes',
    schema: z.int().min(0).max(525_600),
    /*
     * **Zero, and that is the point.** Feature map §14 calls this "subscription
     * weighting" and states no number, so there is none to default to (PRD §12
     * q638) — and a weight is an invented ordering (the P83c rule), so the
     * shipped state is the one nobody has to defend: the queue is first come,
     * first served and `waitlist.priority` changes nothing. An administrator
     * sets the seniority credit that makes the perk real; a year makes it a
     * strict tier.
     */
    default: 0,
    scope: 'region',
    source: 'Feature map §14 row 2 ("subscription weighting"); §29 ("priority waitlist")',
    description:
      'Minutes of seniority a `waitlist.priority` holder is credited in the queue. 0 is no weighting.',
  }),
  define({
    key: 'rsvp.checkin_opens_before_minutes',
    schema: z.int().min(0).max(10_080),
    // PRD `RSVP-3`: "scanner window 1h before → 24h after".
    default: 60,
    scope: 'region',
    source: 'PRD RSVP-3 ("1h before"); feature map §14 row 4 ("window offsets")',
    description: 'How long before an event starts its check-in scanner begins accepting codes.',
  }),
  define({
    key: 'rsvp.checkin_closes_after_minutes',
    schema: z.int().min(0).max(43_200),
    // PRD `RSVP-3`: "→ 24h after". Measured from the event's end, not its start
    // (PRD §12 q637) — a ten-hour festival measured from its start would shut
    // its scanner fourteen hours after the last guest left.
    default: 1_440,
    scope: 'region',
    source: 'PRD RSVP-3 ("24h after"); feature map §14 row 4 ("window offsets")',
    description: 'How long after an event ends its check-in scanner still accepts codes.',
  }),
  define({
    key: 'rsvp.attendance_retention_days',
    schema: z.int().min(1).max(3_650),
    /*
     * **No default**, the `event.comment_retention_days` posture: unset keeps
     * the record. Feature map §14 row 4 says "retention" and names no period,
     * and a number here deletes evidence that somebody did or did not turn up —
     * which is a decision an operator makes, not one a prompt invents.
     */
    scope: 'region',
    source: 'Feature map §14 row 4 ("retention") — no default; unset keeps the record',
    description:
      'Days a check-in history row is kept. Unset keeps every row; the sweep deletes nothing.',
  }),
  define({
    key: 'rsvp.attendance_retention_cron',
    schema: CronPatternSchema,
    // 04:30 UTC, after `event.content_retention_cron`'s 04:15 run.
    default: '30 4 * * *',
    scope: 'global',
    source: 'Feature map §38 ("cron jobs") — ADR-103 working default',
    description: 'When the sweep that applies check-in history retention runs (UTC).',
  }),

  /*
   * P100d · `NET-1`'s registration form builder. Feature map §27 row 3's Super
   * Admin column, row by row: "Field types" (`rsvp.form_field_types`), "max
   * questions" (`rsvp.max_questions`, P48's), "sensitive-field restrictions"
   * (`rsvp.form_sensitive_fields`), "retention" (`rsvp.answer_retention_days`
   * and its sweep) and "export/consent permissions" (`rsvp.answers_export`).
   * ADR-139; PRD §12 q925–q929.
   */
  define({
    key: 'rsvp.form_field_types',
    schema: z
      .array(FormFieldTypeSchema)
      .max(FORM_FIELD_TYPES.length)
      .refine((types) => new Set(types).size === types.length, 'A type is listed twice.'),
    // Every type: §27 names them all, and switching one off is the console's act.
    default: [...FORM_FIELD_TYPES],
    scope: 'region',
    source: 'Feature map §27 row 3 ("Field types") — every type on',
    description:
      'The question types an organizer may add to a registration form. Existing questions of a type switched off still read; new ones are refused.',
  }),
  define({
    key: 'rsvp.form_sensitive_fields',
    schema: SensitiveFieldRulesSchema,
    default: [...DEFAULT_SENSITIVE_FIELD_RULES],
    scope: 'region',
    source:
      'Feature map §27 row 3 ("sensitive-field restrictions") — the profile’s four sensitive fields and health, working default (q925)',
    description:
      'Sensitive categories a form may or may not ask about, and the words that make a question one. A matching question must declare its category, is never required, and leaves its answers off an export unless rsvp.answers_export allows.',
  }),
  define({
    key: 'rsvp.answers_export',
    schema: AnswersExportPolicySchema,
    // The editor alone: a host runs the door and sees the list, not a file of it.
    default: { roles: ['editor'], includeSensitive: false },
    scope: 'region',
    source: 'Feature map §27 row 3 ("export/consent permissions") — working default (q927)',
    description:
      'Which of an event’s roles may download its registration answers, and whether sensitive questions’ answers go on the file. No other export carries answers.',
  }),
  define({
    key: 'rsvp.answer_retention_days',
    schema: z.int().min(1).max(3_650),
    /*
     * **No default** — `rsvp.attendance_retention_days`' posture: §27 says
     * "retention" and names no period, and a guessed number deletes what
     * people told an organizer on a date nobody chose (q928).
     */
    scope: 'global',
    source: 'Feature map §27 row 3 ("retention") — no default; unset keeps every answer',
    description:
      'Days after an event’s RSVPs close that its registration answers are kept. Unset keeps them; the sweep clears nothing.',
  }),
  define({
    key: 'rsvp.answer_retention_cron',
    schema: CronPatternSchema,
    // 04:45 UTC, after `rsvp.attendance_retention_cron`'s 04:30 run.
    default: '45 4 * * *',
    scope: 'global',
    source: 'Feature map §38 ("cron jobs") — ADR-139 working default',
    description: 'When the sweep that applies registration answer retention runs (UTC).',
  }),

  /*
   * P86b · `RSVP-4`. Feature map §14 row 5's Super Admin column is "Pricing
   * min/max, fee engine, gateway, refund workflow, payout & dispute mgmt".
   *
   * The fee engine is `fee_schedule`'s `ticket_fee` stream and the gateway is
   * commerce's — neither is a row here. What is left is the pricing bounds,
   * which the document names and gives no number to, and six ADR-104 working
   * values for things no document mentions at all.
   */
  define({
    key: 'ticket.price_limits',
    schema: z
      .object({ minMinor: z.int().min(0), maxMinor: z.int().min(0) })
      .strict()
      .refine((limits) => limits.minMinor <= limits.maxMinor, {
        message: 'A minimum price cannot exceed the maximum.',
        path: ['maxMinor'],
      }),
    /*
     * **No default.** Feature map §14 names "Pricing min/max" as a control and
     * states no bound, and a number here refuses an organizer a price somebody
     * invented for them — the `moderation.thresholds` posture (P85c), applied to
     * a rule that decides against the person setting it. `TicketTierService`
     * reads it through a `try`/`catch` as "no bound", so the shipped platform
     * accepts any price a tier's schema allows and an operator adds the rule.
     */
    scope: 'region',
    source: 'Feature map §14 row 5 ("Pricing min/max") — no default; unset is no bound',
    description:
      'The cheapest and dearest a ticket tier may be, in minor units. Unset places no bound.',
  }),
  define({
    key: 'ticket.checkout_hold_minutes',
    schema: z.int().min(1).max(1_440),
    /*
     * Fifteen minutes. An unpaid order **holds the places it is for** exactly as
     * a waitlist offer does (ADR-103 §2), so this is how long a browser that
     * opened a checkout and walked away keeps a place out of somebody else's
     * reach. Far shorter than the queue's day-long claim window, because nobody
     * was promised anything here and a card takes a minute.
     */
    default: 15,
    scope: 'region',
    source: 'Feature map §14 row 5 — ADR-104 working default',
    description: 'How long an unpaid ticket order holds its places before they go back.',
  }),
  define({
    key: 'ticket.max_tickets_per_order',
    schema: z.int().min(1).max(1_000),
    // Twenty: a table at a dinner, not a coach party. A tier's own `maxPerOrder`
    // narrows it; this is the platform's ceiling over the lot.
    default: 20,
    scope: 'region',
    source: 'Feature map §14 row 5 — ADR-104 working default',
    description: 'The most tickets one order may contain, across every tier in it.',
  }),
  define({
    key: 'ticket.max_tiers_per_event',
    schema: z.int().min(1).max(200),
    default: 20,
    scope: 'brand',
    source: 'Feature map §14 row 5 ("tiers") — ADR-104 working default',
    description: 'How many ticket tiers one event may offer.',
  }),
  define({
    key: 'ticket.max_promo_codes_per_event',
    schema: z.int().min(1).max(1_000),
    default: 50,
    scope: 'brand',
    source: 'Feature map §14 row 5 ("promo codes") — ADR-104 working default',
    description: 'How many promo codes one event may have.',
  }),
  define({
    key: 'ticket.service_fee_refundable',
    schema: z.boolean(),
    /*
     * **True**, the consumer-protective reading, the way `gift.breakage_policy`
     * ships `refund_sender`: `RSVP-4` says "refunds" and says nothing about the
     * fee, and a platform that kept its cut of a refunded ticket would be taking
     * money for a thing that did not happen. An operator who decides otherwise
     * writes one row.
     */
    default: true,
    scope: 'region',
    source: 'Feature map §14 row 5 ("refunds") — ADR-104 working default',
    description: 'Whether a refunded ticket order also returns the JEIGER service fee.',
  }),
  define({
    key: 'ticket.payout_delay_hours',
    schema: z.int().min(0).max(8_760),
    /*
     * Zero — the organizer is paid when the event is over, which is what
     * `settlementPayoutDueAt` already does for a venue (ADR-085). A delay would
     * buy time for late disputes at the cost of holding an organizer's money,
     * and no document states one; the row is here so an operator can make that
     * trade without a deploy.
     */
    default: 0,
    scope: 'region',
    source: 'Feature map §14 row 5 ("payouts"); ADR-085 (`settlementPayoutDueAt`)',
    description: 'Hours after an event ends before its ticket payout is made.',
  }),
  define({
    key: 'ticket.sweep_cron',
    schema: CronPatternSchema,
    // Every ten minutes: what it settles is lapsed checkout holds, and a place
    // held by a browser nobody is at should come back while the buyer who wanted
    // it is still on the page. The hold lapses by being read whatever this says,
    // so the sweep is bookkeeping.
    default: '*/10 * * * *',
    scope: 'global',
    source: 'Feature map §38 ("cron jobs") — ADR-104 working default',
    description: 'When the sweep that settles lapsed ticket holds and due payouts runs (UTC).',
  }),
] as const;

const costShareKeys = [
  define({
    key: 'costshare.pct_steps',
    schema: z.array(z.int().min(0).max(100)).min(1),
    default: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    scope: 'global',
    source: 'PDD §21 ("[10..100 step 10]"), §8.3',
    description: 'Allowed custom apportionment percentages.',
  }),
  define({
    key: 'gift.expiry_days',
    schema: z.int().positive(),
    default: 90,
    scope: 'global',
    source: 'PDD §21',
    description: 'Unredeemed gift policy, in days.',
  }),
  define({
    key: 'masonry_featured_ratio',
    schema: z.int().positive(),
    default: 6,
    scope: 'region',
    source: 'PDD §21 ("1/6"), §7',
    description:
      'Featured interleave in the home feed, stored as the denominator N of "1 in N" so the value stays an integer.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Feature map §38 — Dating rules
 *
 * The three rules feature map §38 lists by description alone — the daily like
 * quota, the Discover refresh time and the snooze durations — are named here
 * from `docs/IMPLEMENTATION_PLAN.md` P07, which fixes them as
 * `dating.daily_like_quota`, `discover.refresh_time` and `snooze.durations`.
 * That resolves the *naming* half of PRD §12 question 7; two of the three also
 * have a value in feature map §15 ("daily refresh (09:00)",
 * "24h/72h/1wk/indefinite"), and the quota does not, so it keeps no default.
 * ---------------------------------------------------------------------------
 */

const datingKeys = [
  define({
    key: 'dating.mode_off_effects',
    schema: DatingModeOffEffectsSchema,
    // Three of the four are the P11 prompt read literally — "off → hidden from
    // dating candidate generation, match timers paused, chats remain readable".
    // `chatsWritable` is the one the documents do not answer and P67's chat
    // gate will have to; `false` is the reading "readable" invites, and it is
    // the reversible direction (letting messages through later breaks nothing,
    // whereas having allowed them cannot be taken back).
    default: {
      hiddenFromCandidates: true,
      pauseMatchTimers: true,
      chatsReadable: true,
      chatsWritable: false,
    },
    scope: 'brand',
    source: 'PRD AUTH-5 ("defined effect on matches and chats"); P11 prompt — ADR-018 default',
    description:
      'What turning Date Mode off does: candidate visibility, match timers, and whether existing ' +
      'conversations stay readable and writable.',
  }),
  define({
    key: 'match.default_expiry_hours',
    schema: z.int().positive(),
    default: 24,
    scope: 'global',
    source: 'Feature map §38; default from §15 ("24h first-move timer")',
    description: 'First-move window before a match expires.',
  }),
  define({
    key: 'match.extend_hours',
    schema: z.int().positive(),
    default: 72,
    scope: 'global',
    source: 'Feature map §38; default from §15 ("extend (+72h, limit)")',
    description: 'How long an extend adds to a match timer.',
  }),
  define({
    key: 'match.extend_limit',
    schema: z.int().positive(),
    // Feature map §15 says "limit" without a number; PRD §12 question 7.
    scope: 'global',
    source: 'Feature map §38, §15 — no documented default',
    description: 'Maximum number of extends per match.',
  }),
  define({
    key: 'match.first_move_rules',
    schema: MatchFirstMoveRulesSchema,
    /*
     * P67. Feature map §15 names the dimensions — "first-move rules by
     * gender/orientation/nonbinary" — and no rule, and the `gender` and
     * `orientation` option lists ship empty for an administrator to write
     * (PRD §12 q41, q370). A rule written against keys nobody has chosen
     * would match nobody, so the engine ships with no rule: either party may
     * move first until the rows are written. PRD §12 q381.
     */
    default: DEFAULT_MATCH_FIRST_MOVE_RULES,
    scope: 'global',
    source:
      'Feature map §15 ("first-move rules by gender/orientation/nonbinary") — no documented rule',
    description:
      'Who must make the first move in a match: each rule names the mover and the other party by ' +
      'gender and/or orientation keys. No matching rule, or both sides matching, means either may.',
  }),
  define({
    key: 'match.expiring_notice_hours',
    schema: z.int().positive(),
    // Feature map §32 names the "expiring match" notice and no offset; PRD §12 q383.
    scope: 'global',
    source: 'Feature map §32 (Dating: "expiring match") — no documented offset',
    description:
      'How many hours before a first-move window closes the "expiring match" notice is sent. ' +
      'Unset: no notice is sent.',
  }),
  define({
    key: 'dating.instant_match_rules',
    schema: InstantMatchRulesSchema,
    /*
     * P87c · `EVT-10`. Feature map §11 row 14's Super Admin column is "QR
     * identity service, **event access rules**" and names none of them, so
     * this is the one administered object those three words describe: which
     * kinds of event Instant Match happens at, and for how long around one.
     *
     * A working default rather than none, because every number here is a
     * *restriction*: with no row there would be no window and no kind list,
     * which is wider than anything an administrator would have chosen. What
     * keeps the feature closed on a fresh install is the `instant_match`
     * flag, which ships off like every other new capability.
     *
     * `region` rather than `global`: the window is a fact about how people go
     * out, and the kinds are a safety judgement a market may differ on.
     */
    default: DEFAULT_INSTANT_MATCH_RULES,
    scope: 'region',
    source:
      'Feature map §11 row 14 ("event access rules") — no documented kinds and no documented ' +
      'offsets; the defaults are RSVP_EVENT_TYPES and PRD RSVP-3’s scanner window (PRD §12 q671)',
    description:
      'Instant Match’s event access rules: which event kinds it happens at, how long before an ' +
      'event starts a dating code may be scanned, and how long after it ends.',
  }),
  define({
    key: 'discover.recommended_count',
    schema: z.int().positive(),
    default: 4,
    scope: 'global',
    source: 'Feature map §38; default from §15 ("4 Recommended for You")',
    description: 'Size of the daily "Recommended for You" set on the Discover tab.',
  }),
  /*
   * P105b · `DATE-7` (ADR-161). Dates powered by Bee. Feature map §15 names
   * an "AI assistant console" and no number, so every value below is a
   * working default recorded as PRD §12 q1084; who is in the pilot is the
   * `bee_pilot` flag and experiment, never a key here.
   */
  define({
    key: 'bee.proposal_prompt_key',
    schema: AiPromptKeySchema,
    default: 'dating.bee_proposals',
    scope: 'global',
    source: 'Feature map §15 (Dates powered by Bee, "AI assistant console"), §33 — P105b, ADR-161',
    description:
      'The `ai_prompts` chat key Bee picks proposals with. Ships **unregistered**, so no answer is ' +
      'sent to a model until somebody writes the prompt in AI ▸ Models/Prompts; until then Bee ' +
      'ranks by how alike the answers are. It is given `{{viewer}}` and `{{candidates}}` (answers ' +
      'only, tagged C1…Cn) and must answer `{"picks": [{"tag": "C3", "reason": "…"}]}`.',
  }),
  define({
    key: 'bee.daily_proposals',
    schema: z.int().min(1).max(20),
    default: 3,
    scope: 'region',
    source: 'Feature map §15 (no-swipe matching) — no documented number; PRD §12 q1084',
    description: 'How many people Bee proposes to somebody in one UTC day.',
  }),
  define({
    key: 'bee.shortlist_size',
    schema: z.int().min(1).max(100),
    // The candidates the model is shown — each is a list of answers, so this
    // is the prompt's size and the vendor's bill, not a quality knob.
    default: 20,
    scope: 'global',
    source: 'ADR-161 working default (PRD §12 q1084)',
    description:
      'How many of the best-matching candidates (by answers) Bee shows the model to choose from.',
  }),
  define({
    key: 'bee.proposal_expiry_hours',
    schema: z
      .int()
      .min(1)
      .max(24 * 30),
    default: 72,
    scope: 'global',
    source: 'ADR-161 working default — `match.default_expiry_hours`’ order of size (PRD §12 q1084)',
    description:
      'How long a Bee proposal waits for both people to answer before it expires unanswered.',
  }),
  define({
    key: 'bee.ai_timeout_ms',
    schema: z.int().min(250).max(60_000),
    // A person is waiting on the proposals screen while the day's set is drawn.
    default: 8_000,
    scope: 'global',
    source: 'ADR-161; the interactive bound of `qa.rag_timeout_ms`’ shape',
    description: 'How long Bee waits for the model before ranking by answers instead.',
  }),
  define({
    key: 'dating.weights',
    schema: DatingWeightsSchema,
    /*
     * P65. The two terms PDD §10 *names* — "Premium+ priority and fast-track
     * likes" — at one, the four levers at zero. The `feed.masonry_weights`
     * argument (ADR-030): a stated ordering is an honest default, a stated
     * lever with no stated value ships inert. Inside each priority tier the
     * order is the viewer's daily seeded tiebreak. PRD §12 q7 (narrowed), q365.
     */
    default: DEFAULT_DATING_WEIGHTS,
    scope: 'global',
    source: 'PDD §10 (the two named terms); feature map §15 (the four levers) — ADR-073',
    description:
      'Weights of the six candidate ranking terms. Each term is normalised to 0–1 first, so only ' +
      'the ratios matter. Ships as PDD §10’s "Premium+ priority and fast-track likes" and nothing more.',
  }),
  define({
    key: 'dating.candidate_pool_size',
    schema: z.int().min(10).max(5_000),
    /*
     * P65. PDD §10 says "top-K" and gives no K. Five hundred is the working
     * default ADR-073 records: a pool a phone will not swipe through in a day,
     * small enough that ranking it in memory is microseconds and the cached
     * sequence is a few kilobytes. Retrieval is nearest-first, so a larger K
     * admits farther people, never nearer ones.
     */
    default: 500,
    scope: 'global',
    source: 'PDD §10 ("top-K") — ADR-073 working default',
    description:
      'How many nearest eligible candidates are retrieved and ranked for one viewer before the ordering is cached.',
  }),
  define({
    key: 'dating.candidate_cache_seconds',
    schema: z.int().min(1).max(86_400),
    // P65. The `feed.order_cache_seconds` shape and value; a change to weights,
    // preferences or the pool becomes visible within this many seconds.
    default: 300,
    scope: 'global',
    source: 'PDD §10 ("Redis-cached page") — ADR-073 working default',
    description:
      'How long a viewer’s ranked candidate ordering is cached in Redis before it is recomputed.',
  }),
  define({
    key: 'dating.daily_like_quota',
    schema: z.int().positive(),
    // Feature map §15 says "daily like quota + 24h reset" and gives no number.
    // P66 reads "24h reset" as the daily period boundary in
    // `quota.reset_timezone` (ADR-021's argument: two replicas must agree to
    // the second), not a rolling day from the first like; the counter is
    // `QuotaService`'s, under `LIKE_QUOTA_COUNTER_KEY`. Plan-scoped, so the
    // ceiling is resolved as the highest value across the account's active
    // plans; with no row at any scope, likes are refused (PRD §12 q7, q372).
    scope: 'plan',
    source: 'Feature map §38, §15 — no documented default (PRD §12 question 7)',
    description:
      'Likes a user without `dating.likes.unlimited` may send per day, resetting at the daily ' +
      'boundary in `quota.reset_timezone`. Unset at every scope, likes are refused.',
  }),
  define({
    key: 'discover.refresh_time',
    schema: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, 'Expected a 24-hour HH:mm local time'),
    default: '09:00',
    scope: 'region',
    source: 'Feature map §38; default from §15 ("Discover tab: daily refresh (09:00)")',
    description:
      'Local time the Discover tab refreshes its Recommended set. Region-scoped because it is a wall-clock time in the region’s own timezone.',
  }),
  define({
    key: 'snooze.durations',
    // `null` is "indefinite" — the one duration §15 lists that is not a number
    // of hours. Encoding it as a member of the same array keeps the catalogue
    // one ordered list rather than a list plus a boolean flag.
    schema: z.array(z.int().positive().nullable()).min(1),
    default: [24, 72, 168, null],
    scope: 'global',
    source: 'Feature map §38; default from §15 ("Snooze Mode (24h/72h/1wk/indefinite)")',
    description: 'Snooze durations offered to the user, in hours; `null` is indefinite.',
  }),
  /*
   * P68 · `DATE-5`, `DATE-3`, `PAY-2` (feature map §15 rows 4, 6–9; §28;
   * ADR-076). Spotlight's two numbers are product decisions no document
   * states ("visibility boost, duration … multiplier"), so they ship with no
   * default and a Spotlight is refused 503 `unconfigured` — its credit handed
   * back — until an administrator writes both (PRD §12 q390).
   */
  define({
    key: 'dating.spotlight_minutes',
    schema: z.int().min(1).max(10_080),
    scope: 'region',
    source: 'Feature map §15 ("Spotlight … duration") — no documented value (PRD §12 q390)',
    description:
      'How long one Spotlight credit keeps a person boosted, in minutes. Unset: Spotlights are refused.',
  }),
  define({
    key: 'dating.spotlight_multiplier',
    schema: z.number().gt(1).max(100),
    scope: 'region',
    source: 'Feature map §15 ("boost engine, multiplier") — no documented value (PRD §12 q390)',
    description:
      'What a live Spotlight multiplies a candidate’s ranking score by, as (1 + score) × multiplier. ' +
      'Unset: Spotlights are refused.',
  }),
  define({
    key: 'discover.compatibility_weights',
    schema: DatingWeightsSchema,
    /*
     * Feature map §15 gives Discover "compatibility weights" as an admin
     * control and states none. The ADR-073 argument: a stated lever with no
     * stated value ships inert, so every term is zero and the Recommended set
     * is the viewer's seeded daily draw from their eligible pool until an
     * operator turns a lever up (PRD §12 q391).
     */
    default: {
      priority: 0,
      likedYou: 0,
      proximity: 0,
      recency: 0,
      sharedInterests: 0,
      verified: 0,
    },
    scope: 'global',
    source: 'Feature map §15 ("compatibility weights") — every lever inert, ADR-076',
    description:
      'Weights of the six ranking terms for the Discover tab’s Recommended set. All zero: a seeded daily draw.',
  }),
  define({
    key: 'discover.refresh_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    /*
     * Hourly, five past. The set's day is computed from `discover.refresh_time`
     * in the region's zone on every read, so this job only *warms* sets for
     * people who used Discover recently; it is never on the correctness path,
     * and an hourly run reaches every zone's 09:00 within the hour.
     */
    default: '5 * * * *',
    scope: 'global',
    source: 'Feature map §15 ("scheduler") — ADR-076 working default',
    description: 'When the Discover warm-up job precomputes the day’s Recommended sets (UTC cron).',
  }),
  define({
    key: 'discover.precompute_lookback_days',
    schema: z.int().min(1).max(90),
    // A person who opened Discover in the last week gets tomorrow's set built
    // before they look. Operational, like `quota.reconcile_batch_size`.
    default: 7,
    scope: 'global',
    source: 'ADR-076 working default',
    description: 'Warm the Recommended set for people who opened Discover within this many days.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * PAY-2 — the consumables wallet (P68 · TASK-068; ADR-076)
 *
 * Operational knobs only. What a pack costs is a `consumable_sku_prices` row
 * and how many credits a plan grants a week is an `entitlements` cell — both
 * administrator decisions, neither a key.
 * ---------------------------------------------------------------------------
 */

const walletKeys = [
  define({
    key: 'wallet.expiry_sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    /*
     * Hourly. Expiry is settled lazily on every wallet touch under the wallet
     * lock, so a spend can never use an expired credit whatever this says; the
     * sweep writes the `expire` rows for wallets nobody touched, so the ledger
     * and the admin console agree with the clock (ADR-021's argument).
     */
    default: '20 * * * *',
    scope: 'global',
    source: 'Feature map §28 ("expiration"), §29 ("credit expiry") — ADR-076 working default',
    description: 'When the wallet sweep writes expiry rows for lots past their expiry (UTC cron).',
  }),
  define({
    key: 'wallet.expiry_sweep_batch_size',
    schema: z.int().min(1).max(10_000),
    default: 500,
    scope: 'global',
    source: 'ADR-076; mirrors quota.reconcile_batch_size',
    description: 'How many wallets one expiry sweep settles before re-enqueuing itself.',
  }),
] as const;

/*
 * P76 · `HOME-5`, `CFG-1` ("gift limits"); ADR-084. `gift.expiry_days` (PDD §21)
 * stays with the cost-share block where P07 catalogued it. Every value below is
 * a working default recorded in PRD §12 (q462–q466): the documents name "gift
 * limits", a "refund policy" and a "breakage policy" and give none of them.
 */
const giftKeys = [
  define({
    key: 'gift.limits',
    schema: GiftLimitsSchema,
    default: { perSenderPerDay: 10, openPerSender: 50 },
    scope: 'region',
    source: 'PRD CFG-1 ("gift limits"); feature map §38 — ADR-084 working default (PRD §12 q463)',
    description: 'Gifts one sender may buy per UTC day, and hold open at once.',
  }),
  define({
    key: 'gift.breakage_policy',
    schema: GiftBreakagePolicySchema,
    default: 'refund_sender',
    scope: 'region',
    source:
      'PDD §13 ("breakage policy"); feature map §39 ("unredeemed-gift policy, breakage accounting") — ADR-084 working default (PRD §12 q464)',
    description:
      'What happens to an expired, unredeemed gift: refund the sender, or retain it as breakage.',
  }),
  define({
    key: 'gift.refund_rules',
    schema: GiftRefundRulesSchema,
    default: { senderMayCancel: true, refundGiftFee: true },
    scope: 'region',
    source: 'PRD HOME-5 ("refund policy") — ADR-084 working default (PRD §12 q465)',
    description:
      'Whether a sender may cancel an unredeemed gift, and whether a refund returns the gift fee.',
  }),
  define({
    key: 'gift.dispute_report_reason',
    schema: z.string().min(1).max(100),
    default: 'payment_dispute',
    scope: 'global',
    source: 'ADR-084; mirrors rps.cheat_report_reason (PRD §12 q467)',
    description:
      'The report_reasons key a card dispute on a gift is filed to Trust & Safety under.',
  }),
  define({
    key: 'gift.expiry_sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Hourly. Every touch of a gift settles its expiry under the row lock, so
    // a redemption can never succeed on an expired gift whatever this says.
    default: '40 * * * *',
    scope: 'global',
    source: 'ADR-084; mirrors wallet.expiry_sweep_cron',
    description: 'When the gift breakage sweep runs (UTC).',
  }),
  define({
    key: 'gift.expiry_sweep_batch_size',
    schema: z.int().min(1).max(10_000),
    default: 200,
    scope: 'global',
    source: 'ADR-084; mirrors wallet.expiry_sweep_batch_size',
    description: 'How many expired gifts one sweep settles before re-enqueuing itself.',
  }),
  /*
   * P84a · feature map §33's "AI gift suggestions", whose only documented
   * administrator control is "Prompt config, flags". ADR-096.
   */
  define({
    key: 'gift.suggest_prompt_key',
    schema: AiPromptKeySchema,
    // Named but unregistered, like every other prompt key — see
    // `event.ai_draft_prompt_key` for the whole argument.
    default: 'gift.suggest',
    scope: 'global',
    source: 'Feature map §33 ("AI gift suggestions", "Prompt config") — P71 prompt-key pattern',
    description:
      'The `ai_prompts` key that suggests gifts; must answer {"suggestions":[{"product":"<tag>","why":…}]} naming only the tags it was offered. With no such prompt, no suggestions are offered.',
  }),
  define({
    key: 'gift.suggest_timeout_ms',
    schema: z.int().min(100).max(30_000),
    // Between a classifier and a description: it ranks a short list and writes
    // one line about each. A synchronous handler, so far below ai.timeout_ms.
    default: 8_000,
    scope: 'global',
    source: 'Feature map §33 ("Prompt config") — no number documented; ADR-096 working default',
    description: 'How long a gift suggestion waits for the model before it is refused.',
  }),
  define({
    key: 'gift.suggest_candidates',
    schema: z.int().min(0).max(100),
    /*
     * Twenty-four products offered, at most ten suggested back. Zero switches
     * the feature off by starving it — there is nothing to pick from — which
     * is a second, narrower switch than the `ai_gift_suggestions` flag and is
     * deliberately not the one an operator is meant to reach for.
     */
    default: 24,
    scope: 'region',
    source: 'Feature map §33 ("Prompt config") — no number documented; ADR-096 working default',
    description:
      'How many candidate products a gift suggestion offers the model to choose between.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P77 · `CS-8`, `PAY-3` — cost-share settlements (ADR-085)
 *
 * PDD §21 gives one key, `event.charge_at`, and PDD §13 the flow. What a payer
 * who has no saved card is asked, how often, for how long, and whether a
 * venue's deposit survives a cancellation are named by the P77 prompt ("pay
 * link with reminders", "failed-payment recovery", "cancellation refunds per
 * venue rules") and given values by no document: working defaults, each a PRD
 * §12 question, region-scoped where it is a consumer-law question.
 * ---------------------------------------------------------------------------
 */
const settlementKeys = [
  define({
    key: 'settlement.payment_window_hours',
    schema: z
      .int()
      .min(1)
      .max(24 * 30),
    // Three days: the invitation window's length (`event.invite_expiry_hours`),
    // so a payer is given as long to pay as they were to answer.
    default: 72,
    scope: 'region',
    source: 'P77 prompt ("hosted pay link with reminders") — ADR-085 working default (PRD §12)',
    description:
      'How long a payer asked to pay through the link has before their share is recorded unpaid.',
  }),
  define({
    key: 'settlement.payment_reminder_hours',
    schema: SettlementHoursSchema,
    // Hours after the first ask; an offset at or past the window is never sent.
    default: [24, 60],
    scope: 'region',
    source: 'P77 prompt ("pay link with reminders") — ADR-085 working default (PRD §12)',
    description: 'Hours after the first request at which an unpaid share is reminded, in order.',
  }),
  define({
    key: 'settlement.retry_schedule_hours',
    schema: SettlementHoursSchema,
    // Mirrors `billing.dunning_schedule_hours`' first two steps, cut to fit the
    // payment window above.
    default: [24, 48],
    scope: 'region',
    source:
      'P77 prompt ("failed-payment recovery"); mirrors billing.dunning_schedule_hours — ADR-085 working default',
    description:
      'Hours after a declined saved-card charge at which the saved card is tried again, in order.',
  }),
  define({
    key: 'settlement.max_attempts',
    schema: z.int().min(1).max(10),
    default: 3,
    scope: 'region',
    source: 'P77 prompt ("failed-payment recovery"); mirrors billing.dunning_max_attempts',
    description:
      'How many times a saved card is charged for one share, the first attempt included.',
  }),
  define({
    key: 'settlement.deposit_retained_on_cancel',
    schema: z.boolean(),
    // The venue's own rule (`venue_pricing.depositPct`) is what "cancellation
    // refunds per venue rules" can mean in the data this platform holds; this
    // switch is the reversible half of that reading (PRD §12).
    default: true,
    scope: 'region',
    source: 'P77 prompt ("venue deposits, cancellation refunds per venue rules") — ADR-085',
    description:
      'Whether an organizer cancellation after the venue accepted keeps the venue’s deposit for it.',
  }),
  define({
    key: 'settlement.dispute_report_reason',
    schema: z.string().min(1).max(100),
    default: 'payment_dispute',
    scope: 'global',
    source:
      'ADR-009 question 2 ("opens a Trust & Safety case"); mirrors gift.dispute_report_reason',
    description:
      'The report_reasons key a card dispute on a settlement charge is filed to Trust & Safety under.',
  }),
  define({
    key: 'settlement.sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Every fifteen minutes. Each delayed job re-checks its own instant under
    // the lock; the sweep catches what a lost job or a restart dropped.
    default: '*/15 * * * *',
    scope: 'global',
    source: 'ADR-085; mirrors gift.expiry_sweep_cron',
    description:
      'When the settlement sweep re-drives overdue charges, reminders and payouts (UTC).',
  }),
  define({
    key: 'settlement.sweep_batch_size',
    schema: z.int().min(1).max(10_000),
    default: 200,
    scope: 'global',
    source: 'ADR-085; mirrors gift.expiry_sweep_batch_size',
    description: 'How many settlements one sweep re-drives before re-enqueuing itself.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P103a · `RSVP-5` — membership dues (ADR-150)
 *
 * Feature map §14 row 7's Super Admin column is "Entitlement, min/max,
 * intervals, retry settings". The entitlement is `group.dues` (§29) behind the
 * `member_dues` flag (§37) and the fee is `fee_schedule`'s `dues_fee` stream —
 * neither is a row here. The bounds are named and given no number (so they ship
 * unset, `ticket.price_limits`' posture); the rest are ADR-150 working values,
 * each a PRD §12 question, region-scoped where they are a consumer-law question.
 * ---------------------------------------------------------------------------
 */
const duesKeys = [
  define({
    key: 'dues.amount_limits',
    schema: z
      .object({ minMinor: z.int().min(0), maxMinor: z.int().min(0) })
      .strict()
      .refine((limits) => limits.minMinor <= limits.maxMinor, {
        message: 'A minimum amount cannot exceed the maximum.',
        path: ['maxMinor'],
      }),
    // **No default** — §14 names "min/max" and states no bound, and a number
    // here refuses an organizer an amount somebody invented for them. Read
    // through a `try`/`catch` as "no bound" (PRD §12 q1029).
    scope: 'region',
    source: 'Feature map §14 row 7 ("min/max") — no default; unset is no bound',
    description:
      'The least and most one dues period may cost, in minor units. Unset places no bound.',
  }),
  define({
    key: 'dues.intervals',
    schema: z.array(z.enum(DUES_INTERVALS)).min(1).max(DUES_INTERVALS.length),
    // Every interval the catalogue has. §14 says "intervals" and names none, so
    // an operator narrows the list rather than having to discover it.
    default: [...DUES_INTERVALS],
    scope: 'region',
    source: 'Feature map §14 row 7 ("frequency", "intervals") — ADR-150 working default',
    description: 'Which renewal intervals an organizer may give a group’s dues.',
  }),
  define({
    key: 'dues.trial_max_days',
    schema: z.int().min(0).max(DUES_TRIAL_DAYS_CEILING),
    // A month: long enough to try a group's events, short enough that a trial
    // is not a second free tier.
    default: 30,
    scope: 'region',
    source: 'Feature map §14 row 7 ("trial") — ADR-150 working default',
    description: 'The longest free trial an organizer may give new dues-paying members, in days.',
  }),
  define({
    key: 'dues.retry_schedule_hours',
    schema: DuesHoursSchema,
    // `billing.dunning_schedule_hours`' working values: a day, three days, a
    // week after the renewal fell due. Then the period lapses unpaid.
    default: [24, 72, 168],
    scope: 'region',
    source:
      'Feature map §14 row 7 ("failed payments", "retry settings"); mirrors billing.dunning_schedule_hours',
    description:
      'Hours after a renewal falls due at which a declined card is tried again, in order. When the list is spent the period lapses unpaid.',
  }),
  define({
    key: 'dues.renewal_reminder_hours',
    schema: DuesHoursSchema,
    // Three days' notice before a card is charged.
    default: [72],
    scope: 'region',
    source: 'Feature map §14 row 7 ("reminders") — ADR-150 working default',
    description: 'Hours before a renewal at which the member is reminded it is coming.',
  }),
  define({
    key: 'dues.checkout_expiry_minutes',
    schema: z.int().min(5).max(1_440),
    // An hour for a first payment the card asked the member to confirm.
    default: 60,
    scope: 'region',
    source: 'Feature map §14 row 7 — ADR-150 working default',
    description:
      'How long a first dues payment waiting for the member (3-D Secure) stays open before it is abandoned.',
  }),
  define({
    key: 'dues.payout_delay_hours',
    schema: z.int().min(0).max(8_760),
    /*
     * Three days. A charge is refundable until it has been paid out (a refund
     * after the transfer would be JEIGER's money, not the organizer's), so this
     * is the organizer's refund window as much as a payout delay (PRD §12 q1025).
     */
    default: 72,
    scope: 'region',
    source: 'Feature map §14 row 7 ("refund"), §28 row 4 ("payouts") — ADR-150 working default',
    description: 'Hours after a dues payment before it is transferred to the group’s organizer.',
  }),
  define({
    key: 'dues.fee_refundable',
    schema: z.boolean(),
    // True — `ticket.service_fee_refundable`'s consumer-protective reading.
    default: true,
    scope: 'region',
    source: 'Feature map §14 row 7 ("refund"); mirrors ticket.service_fee_refundable',
    description: 'Whether a refunded dues payment also returns the JEIGER dues fee.',
  }),
  define({
    key: 'dues.sweep_cron',
    schema: CronPatternSchema,
    // Every fifteen minutes. Each delayed job re-checks its own instant under
    // the lock; the sweep catches what a lost job or a restart dropped.
    default: '*/15 * * * *',
    scope: 'global',
    source: 'Feature map §38 ("cron jobs"); mirrors settlement.sweep_cron',
    description:
      'When the dues sweep runs renewals, retries, reminders and payouts that are due (UTC).',
  }),
  define({
    key: 'dues.sweep_batch_size',
    schema: z.int().min(1).max(10_000),
    default: 200,
    scope: 'global',
    source: 'Mirrors settlement.sweep_batch_size',
    description: 'How many dues one sweep pass acts on before re-enqueuing itself.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P103b · `RSVP-5` — fundraising campaigns (ADR-151)
 *
 * Feature map §14 row 6's Super Admin column is "Feature flag, provider
 * integration": the flag is P08's `fundraising` and the provider is Stripe,
 * neither a row here. The fee is `fee_schedule`'s `donation_fee` stream. The
 * gift bounds ship unset (`dues.amount_limits`' posture, q1029); the rest are
 * ADR-151 working values, each a PRD §12 question.
 * ---------------------------------------------------------------------------
 */
const fundraisingKeys = [
  define({
    key: 'fundraising.amount_limits',
    schema: z
      .object({ minMinor: z.int().min(0), maxMinor: z.int().min(0) })
      .strict()
      .refine((limits) => limits.minMinor <= limits.maxMinor, {
        message: 'A minimum amount cannot exceed the maximum.',
        path: ['maxMinor'],
      }),
    // **No default** — §14 states no bound. Stripe's own minimum charge still
    // refuses a gift too small to take (PRD §12 q1042).
    scope: 'region',
    source: 'Feature map §14 row 6 — no default; unset is no bound',
    description:
      'The least and most one donation or pledge may be, in minor units. Unset places no bound.',
  }),
  define({
    key: 'fundraising.max_duration_days',
    schema: z.int().min(1).max(FUNDRAISING_DURATION_DAYS_CEILING),
    // A year from the moment the campaign is set or extended.
    default: 365,
    scope: 'region',
    source: 'Feature map §14 row 6 ("campaign") — ADR-151 working default',
    description: 'The furthest ahead a campaign deadline may be set, in days.',
  }),
  define({
    key: 'fundraising.checkout_expiry_minutes',
    schema: z.int().min(5).max(1_440),
    // `dues.checkout_expiry_minutes`' hour.
    default: 60,
    scope: 'region',
    source: 'Mirrors dues.checkout_expiry_minutes — ADR-151 working default',
    description:
      'How long a donation waiting on the card screen stays open before it is recorded as abandoned.',
  }),
  define({
    key: 'fundraising.payout_delay_hours',
    schema: z.int().min(0).max(8_760),
    /*
     * Three days after the campaign closes. A donation is refundable until the
     * campaign has been paid out, so this is the organizer's refund window as
     * much as a payout delay (PRD §12 q1038).
     */
    default: 72,
    scope: 'region',
    source: 'Feature map §28 row 4 ("payouts", "refunds"); mirrors dues.payout_delay_hours',
    description: 'Hours after a campaign closes before its gifts are transferred to the organizer.',
  }),
  define({
    key: 'fundraising.fee_refundable',
    schema: z.boolean(),
    // True — `dues.fee_refundable`'s consumer-protective reading.
    default: true,
    scope: 'region',
    source: 'Feature map §28 row 4 ("refunds"); mirrors dues.fee_refundable',
    description: 'Whether a refunded donation also returns the JEIGER donation fee.',
  }),
  define({
    key: 'fundraising.pledge_reminder_hours',
    schema: z
      .int()
      .min(1)
      .max(24 * 30),
    // Two days before the deadline, so a pledger has time to keep their word.
    default: 48,
    scope: 'region',
    source: 'Feature map §14 row 6 ("pledges") — ADR-151 working default',
    description: 'Hours before a campaign deadline at which an open pledge is reminded.',
  }),
  define({
    key: 'fundraising.sweep_cron',
    schema: CronPatternSchema,
    default: '*/15 * * * *',
    scope: 'global',
    source: 'Feature map §38 ("cron jobs"); mirrors dues.sweep_cron',
    description:
      'When the fundraising sweep closes campaigns, settles donations, reminds pledges and pays out (UTC).',
  }),
  define({
    key: 'fundraising.sweep_batch_size',
    schema: z.int().min(1).max(10_000),
    default: 200,
    scope: 'global',
    source: 'Mirrors dues.sweep_batch_size',
    description: 'How many rows one fundraising sweep pass acts on before re-enqueuing itself.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Feature map §38 — Central settings (the global-settings row)
 *
 * §38's first row names twenty-six settings by description only: "Site name,
 * logo, favicon, brand colors, currency, date/time formats, default radius,
 * result count, rating scale, review min length, media limits, category/service
 * limits, quote expiry, reservation intervals, waitlist limits, messaging
 * limits, throttling, AI models/prompts, moderation thresholds,
 * ranking/recommendation/ad weights, tax, commission/fees, maintenance mode,
 * API versions, cron jobs, file uploads, security". No key names, and — for
 * most of them — no values.
 *
 * **ADR-014** fixes the key names and, following the ADR-009 precedent, gives
 * each a *working default* so P31's Central Settings screen has something to
 * render and no consuming prompt is blocked. Every entry's `source` says where
 * its name and its number came from; several are pulled from constants this
 * repository has already reviewed (`DEFAULT_PAGE_SIZE`, `THROTTLE_BUCKETS`, the
 * `--jeiger-*` brand override layer) precisely so the two cannot disagree.
 *
 * Rule 2 at the top of this file still holds, and it is what separates the two
 * halves: a value that is a **product or legal decision** — a tax rate, a
 * ranking weight, a moderation threshold, an AI model — gets no default and
 * stays in `CONFIG_KEYS_WITHOUT_DEFAULT`. A working default there would ship an
 * answer to a question nobody has been asked.
 * ---------------------------------------------------------------------------
 */

/** `#rrggbb`, the form the design system's CSS custom properties take. */
const HexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/iu, 'Expected a #rrggbb colour');

const brandingKeys = [
  define({
    key: 'site.name',
    schema: z.string().min(1).max(64),
    default: 'JEIGER',
    scope: 'brand',
    source: 'Feature map §38 ("Site name"); default is the product name (PRD §1)',
    description: 'Product name shown in navigation, page titles and notification templates.',
  }),
  define({
    key: 'site.logo_url',
    schema: z.url().nullable(),
    default: null,
    scope: 'brand',
    source: 'Feature map §38 ("logo"); `null` falls back to the built-in `Wordmark` (packages/ui)',
    description: 'Absolute URL of the header logo, or `null` to render the built-in wordmark.',
  }),
  define({
    key: 'site.favicon_url',
    schema: z.url().nullable(),
    default: null,
    scope: 'brand',
    source: 'Feature map §38 ("favicon"); `null` falls back to the shipped icon',
    description: 'Absolute URL of the favicon, or `null` to use the shipped icon.',
  }),
  define({
    key: 'site.brand_colors',
    // Keys are the `--jeiger-*` custom properties, without the prefix:
    // `{"brand": "#ff5a1f"}` sets `--jeiger-brand`.
    schema: z.record(z.string().regex(/^[a-z0-9-]+$/u), HexColorSchema),
    default: {},
    scope: 'brand',
    source:
      'Feature map §38 ("brand colors"); the `--jeiger-*` override layer added in TASK-004b (packages/config/src/tailwind-preset.ts) exists for exactly this, and an empty object means "use the theme tokens"',
    description:
      'Per-brand colour overrides, keyed by design-token name without the `--jeiger-` prefix.',
  }),
  define({
    key: 'brand.disabled_features',
    // A brand's feature set (feature map §39 "feature set"): the flags that are
    // off on its storefront whatever their own state says. Meaningful only at
    // `brand:<slug>`; the global row is the core's, and empty.
    schema: z
      .array(FlagKeySchema)
      .max(500)
      .refine((keys) => new Set(keys).size === keys.length, { message: 'A flag is listed twice' }),
    default: [],
    scope: 'brand',
    source:
      'Feature map §39 ("Brand/tenant manager (domain, theme, feature set …)"); TASK-107a working default: nothing is switched off (ADR-011 §4, PRD §12 q1175)',
    description:
      'Feature flags switched off for this brand’s storefront; a brand can only take features away, never add them.',
  }),
] as const;

const localeKeys = [
  define({
    key: 'locale.default_currency',
    schema: CurrencyCodeSchema,
    default: 'USD',
    scope: 'region',
    source: 'Feature map §38 ("currency") — no documented value; ADR-014 working default',
    description: 'Currency prices are quoted in when a region states none of its own.',
  }),
  define({
    key: 'locale.date_format',
    schema: z.string().min(1).max(32),
    default: 'yyyy-MM-dd',
    scope: 'region',
    source:
      'Feature map §38 ("date/time formats") — ADR-014 working default; the ISO-8601 calendar date, matching `IsoDateTimeSchema` on the wire',
    description: 'Display pattern for a date. The API itself always emits ISO-8601 with an offset.',
  }),
  define({
    key: 'locale.time_format',
    schema: z.string().min(1).max(32),
    default: 'HH:mm',
    scope: 'region',
    source: 'Feature map §38 ("date/time formats") — ADR-014 working default (24-hour)',
    description: 'Display pattern for a time of day.',
  }),
  define({
    key: 'locale.default_timezone',
    schema: TimezoneSchema,
    // UTC, and the same argument `quota.reset_timezone` makes: this is the end
    // of the fallback chain, reached only when neither the location nor any of
    // its ancestors states a zone. Guessing a populous one would put every
    // unimported market several hours out; UTC is at least visibly a default.
    default: 'UTC',
    scope: 'region',
    source: 'Feature map §4 ("Timezones … per region"), §38 ("date/time formats") — ADR-022',
    description:
      'Time zone used when neither the resolved location nor any of its ancestors states one.',
  }),
  define({
    key: 'locale.default_language',
    schema: LanguageTagSchema,
    // `en`, matching `notification.default_locale` — two fallbacks that
    // disagreed would render a page in one language and its confirmation email
    // in another.
    default: 'en',
    scope: 'region',
    source: 'Feature map §4 ("… language per region"); mirrors notification.default_locale',
    description:
      'Language used when neither the resolved location nor any of its ancestors states one.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Feature map §4 — Location & Geography (`GEO-1`, `GEO-2`)
 *
 * §4's Super Admin column names five settings by description: "Geolocation & IP
 * provider settings", "Geocoder/map provider config", "Radius values, distance
 * algorithm", the geo database itself and the geo feature flags. The last two
 * are tables rather than settings (`locations`, `geo_feature_rules`), and the
 * radius *values* are already catalogued as `search.default_radius_km` /
 * `search.max_radius_km` above — reused rather than restated, so the search
 * module and the geo module cannot disagree about how far "nearby" is.
 *
 * What is left is here, and **ADR-022** records why each default points the way
 * it does. The short version: the two provider selections behave like
 * `security.captcha_provider` — a vendor is a deployment decision with a
 * credential attached, so the catalogue ships the option that needs neither.
 * ---------------------------------------------------------------------------
 */

const geoKeys = [
  define({
    key: 'geo.geocoder_provider',
    schema: GeocoderProviderSchema,
    // `none`, exactly as `security.captcha_provider` ships `none`. Google and
    // Mapbox need a key in the deployment; Nominatim needs none but its usage
    // policy caps an application at one request a second and requires an
    // identifying User-Agent, so selecting it silently for every JEIGER
    // installation would be using somebody's donated infrastructure without
    // asking. Nothing else degrades: point-in-polygon and radius search read
    // the hierarchy and work with no provider at all. PRD §12 question 37.
    default: 'none' as const,
    scope: 'brand',
    source: 'Feature map §4 ("Geocoder/map provider config"); PRD GEO-2 — ADR-022 default',
    description:
      'Which vendor answers forward and reverse geocoding: Google, Mapbox, Nominatim, or none.',
  }),
  define({
    key: 'geo.geocode_cache_ttl_seconds',
    schema: z.int().min(60).max(31_536_000),
    // Thirty days. An address does not move, so the only thing a long TTL
    // risks is a stale *formatting* — and the thing a short one costs is money,
    // because every provider bills per request. Far above the 60s ceiling the
    // caches that hold *decisions* take (roles, entitlements, eligibility);
    // this one holds a fact about the world.
    default: 30 * 24 * 60 * 60,
    scope: 'global',
    source: 'PRD GEO-2 ("geocoding … Redis-cached", P15 prompt) — ADR-022 default',
    description:
      'How long a forward or reverse geocoding answer is reused before it is re-fetched.',
  }),
  define({
    key: 'geo.geocode_timeout_ms',
    schema: z.int().min(200).max(30_000),
    // Five seconds, the same bound `SITEVERIFY_TIMEOUT_MS` takes and for the
    // same reason: Node's `fetch` has no timeout of its own, so a provider that
    // accepts a connection and never answers would hold a request open until
    // the client gave up.
    default: 5_000,
    scope: 'global',
    source: 'ADR-022; mirrors SITEVERIFY_TIMEOUT_MS (apps/api captcha adapter)',
    description: 'How long a geocoding provider may take before the request is abandoned.',
  }),
  define({
    key: 'geo.nominatim_base_url',
    schema: z.url(),
    default: 'https://nominatim.openstreetmap.org',
    scope: 'global',
    source:
      'Nominatim usage policy (the public endpoint); only read when the provider is nominatim',
    description:
      'Root of the Nominatim instance to query. Point it at a self-hosted instance in production.',
  }),
  define({
    key: 'geo.nominatim_user_agent',
    schema: z.string().min(8).max(200),
    // Nominatim's usage policy requires an identifying User-Agent and refuses
    // requests without one. A default that identifies the product is the only
    // way the shipped adapter can work at all; an operator running their own
    // instance overrides it with their own contact.
    default: 'JEIGER/1.0 (+https://jeiger.com)',
    scope: 'brand',
    source: 'Nominatim usage policy ("provide a valid HTTP Referer or User-Agent")',
    description:
      'User-Agent sent to Nominatim; the policy requires one that identifies the caller.',
  }),
  define({
    key: 'geo.ip_provider',
    schema: IpGeolocationProviderNameSchema,
    // `header`, and unlike the geocoder this one is safe to ship on: it reads
    // request headers an edge already adds, makes no outbound call, needs no
    // credential and costs nothing. When the headers are absent it resolves
    // *nothing* — which the `can()` pipeline treats as an unlocatable caller and
    // therefore denies any geo-restricted capability, the fail-closed direction.
    // No document names an IP-geolocation vendor; PRD §12 question 36.
    default: 'header' as const,
    scope: 'global',
    source: 'Feature map §4 ("Geolocation & IP provider settings"); PRD GEO-2 — ADR-022 default',
    description:
      'How the platform turns a request into a country and city: edge headers, or not at all.',
  }),
  define({
    key: 'geo.ip_headers',
    schema: IpHeaderMapSchema,
    // Cloudflare's names. `CF-IPCountry` is on by default; the other four are
    // the "Add visitor location headers" managed transform. An operator behind
    // a different edge renames all five in one write.
    default: {
      country: 'cf-ipcountry',
      region: 'cf-region-code',
      city: 'cf-ipcity',
      latitude: 'cf-iplatitude',
      longitude: 'cf-iplongitude',
    },
    scope: 'global',
    source:
      'Feature map §4 ("IP provider settings"); Cloudflare visitor-location headers — ADR-022',
    description: 'Request headers the edge geolocation adapter reads, lower-cased.',
  }),
  define({
    key: 'geo.distance_algorithm',
    schema: DistanceAlgorithmSchema,
    // Geodesic — `ST_Distance(…, use_spheroid := true)`, PostGIS's own default.
    // Accurate to millimetres on the WGS-84 ellipsoid; `spherical` is cheaper
    // and wrong by up to ~0.3%, which is 300m over 100km. Nothing documents a
    // choice, so the catalogue takes the correct one and leaves the trade
    // available. PRD §12 question 38.
    default: 'geodesic' as const,
    scope: 'region',
    source: 'Feature map §4 ("Radius values, distance algorithm") — ADR-022 default',
    description: 'How distance between two points is measured: on the ellipsoid, or on a sphere.',
  }),
  define({
    key: 'geo.max_polygon_points',
    schema: z.int().min(4).max(2_000_000),
    // 250k positions — roughly a country boundary at full national-mapping
    // resolution, and well under what would make a GIST index or a JSON parse
    // painful. The guard exists because an administrator uploading an
    // unsimplified coastline is the geo equivalent of the image bomb MED-1
    // guards against: a legitimate file that costs a table scan every query.
    default: 250_000,
    scope: 'global',
    source: 'ADR-022; the polygon analogue of upload.max_image_bytes',
    description: 'Most coordinate positions a single uploaded boundary may contain.',
  }),
  define({
    key: 'geo.import_source_url',
    schema: z.url(),
    // GeoNames' published dump root. The dataset, its licence (CC BY 4.0) and
    // the attribution obligation are recorded in docs/geo/LOCATION_DATASET.md;
    // PRD §12 question 39. A row rather than an environment variable because an
    // operator mirroring the dump internally is changing an operational
    // setting, not deploying a secret.
    default: 'https://download.geonames.org/export/dump',
    scope: 'global',
    source: 'P15 prompt ("import job for an initial country/state/city dataset") — ADR-022',
    description: 'Root URL the location import job downloads the GeoNames dump files from.',
  }),
] as const;

const searchSettingsKeys = [
  define({
    key: 'search.default_radius_km',
    schema: z.int().positive(),
    default: 25,
    scope: 'region',
    source:
      'Feature map §38 ("default radius"), §5 ("Radius values") — no number documented; ADR-014 working default',
    description: 'Radius applied to a geo search when the caller supplies none.',
  }),
  define({
    key: 'search.max_radius_km',
    schema: z.int().positive(),
    default: 160,
    scope: 'region',
    source: 'Feature map §38 — ADR-014 working default (≈100 miles), bounding the PostGIS scan',
    description: 'Largest radius a caller may ask for.',
  }),
  define({
    key: 'search.default_result_count',
    schema: z.int().positive(),
    default: DEFAULT_PAGE_SIZE,
    scope: 'global',
    source: 'Feature map §38 ("result count"); default is `DEFAULT_PAGE_SIZE` (./pagination.ts)',
    description: 'Page size for a result list when the caller supplies none.',
  }),
  define({
    key: 'search.max_result_count',
    schema: z.int().positive(),
    default: MAX_PAGE_SIZE,
    scope: 'global',
    source: 'Feature map §38 ("result count"); default is `MAX_PAGE_SIZE` (./pagination.ts)',
    description: 'Largest page a caller may ask for.',
  }),

  /*
   * Feature map §5's Super Admin column, in the order it lists them:
   * "full-text rules, synonyms, typo tolerance" … "Index rules".
   *
   * Two of them differ in a way worth stating once: **typo tolerance is applied
   * at query time and synonyms are not**. Fuzziness is a `multi_match`
   * parameter, so a change is live on the next search; a `synonym_graph` filter
   * is index *settings*, so a change needs the index rebuilt.
   * `/admin/search/reindex` is what does that, and PRD §12 question 65 records
   * that the asymmetry is inherent to the analyzer rather than a shortcut.
   */
  define({
    key: 'search.synonyms',
    schema: SearchSynonymsSchema,
    // Empty, for the reason `business.highlight_keys` and
    // `ProductUrlPolicy.blockedHosts` are: no document names a single synonym,
    // and seeding "restaurant, eatery" would ship editorial copy as behaviour.
    default: [],
    scope: 'global',
    source:
      'Feature map §5 ("synonyms"), §38 — the gate is documented, the list is an administrator’s',
    description:
      'Solr-format synonym rules applied by the search analyzers. Changing them requires a reindex.',
  }),
  define({
    key: 'search.typo_tolerance',
    schema: TypoToleranceSchema,
    // `AUTO` is OpenSearch's own length-scaled fuzziness and `prefixLength: 1`
    // its documented recommendation for keeping a fuzzy query cheap; the floor
    // of four characters is what stops "bar" matching "car", "bat" and "far".
    default: {
      enabled: true,
      minTermLength: 4,
      fuzziness: 'AUTO',
      prefixLength: 1,
      maxExpansions: 50,
    },
    scope: 'global',
    source:
      'Feature map §5 ("typo tolerance"); values are OpenSearch’s documented defaults — ADR-028',
    description: 'Fuzzy-matching policy applied to free-text search terms at query time.',
  }),
  define({
    key: 'search.index_rules',
    schema: SearchIndexRulesSchema,
    /*
     * `people` on since P65, and it is a *maintenance* switch only: `DATE-2`'s
     * candidate index is not a directory, and `/search` can never return it
     * whatever this row says — `PUBLIC_SEARCH_TYPES` leaves it out in code.
     * Off means the indexer stops writing candidate documents, which is how an
     * operator switches the dating engine's retrieval off without a deploy.
     */
    default: { business: true, product: true, group: true, event: true, people: true },
    scope: 'global',
    source:
      'Feature map §5 ("Index rules", "Search visibility toggles"); `people` per the P21 prompt, on since P65 (ADR-073)',
    description:
      'Which entity types the indexer maintains. The four directory types are also what search will return; `people` is maintained for the dating engine and never searched.',
  }),
  define({
    key: 'search.featured_slots_max',
    schema: z.int().min(0).max(20),
    default: 3,
    scope: 'global',
    source:
      'Feature map §5 ("editorial featured results") — no number documented; ADR-028 working default',
    description:
      'Editorial sponsored results pinned to the first page of a search. 0 disables pinning.',
  }),
  define({
    key: 'search.open_now_horizon_days',
    schema: z.int().min(1).max(60),
    // Fourteen, matching `NEXT_OPENING_HORIZON_DAYS` in the hours engine: the
    // index answers "open now" from expanded windows, and a horizon shorter
    // than the engine's own look-ahead would make the two disagree about a
    // business that reopens in a fortnight.
    default: 14,
    scope: 'global',
    source: 'P21 prompt ("open now via hours engine at index refresh + query time") — ADR-028',
    description:
      'How far ahead opening hours are expanded into the search index, in days. A background job re-expands a document before its windows run out.',
  }),
  define({
    key: 'search.vector',
    schema: SearchVectorSchema,
    // Disabled with no dimension, which is the recorded position of
    // `infra/opensearch/index-template.runner.ts`: a default here would fix an
    // embedding width before the model that produces it has been chosen. P83.
    default: { enabled: false, dimension: null },
    scope: 'global',
    source:
      'PDD §11 (semantic search); ADR-004, ADR-028 — the switch ships, the dimension is P83’s',
    description:
      'Whether search indexes carry a knn_vector field for SRCH-2 hybrid scoring, and how wide it is.',
  }),
  /*
   * `SRCH-2`, P83b. Four rows, and the split between them is the one the
   * synonym/typo asymmetry above already draws: `search.vector` is a **mapping**
   * and needs the index rebuilt, everything here is a **query** and is live on
   * the next search. An operator who wants semantic ranking off now flips
   * `search.hybrid.enabled`; nothing is rebuilt and no document changes.
   */
  define({
    key: 'search.hybrid',
    schema: SearchHybridSchema,
    /*
     * Off, and weighted at the keyword end rather than at a middle nobody
     * chose. Turning semantic ranking on should be a decision an operator makes
     * and then tunes — not one that silently re-ranks a directory the moment a
     * model is configured. `knnK` is OpenSearch's own working default for a
     * `k` over a corpus of this size, and `paginationDepth` is ten pages of the
     * default result count: the hybrid query cannot use a `search_after`
     * cursor, so its paging is an offset and this is the bound on its cost.
     */
    default: {
      enabled: false,
      normalization: 'min_max',
      combination: 'arithmetic_mean',
      weights: { keyword: 0.7, semantic: 0.3 },
      knnK: 100,
      paginationDepth: 200,
      minQueryLength: 3,
    },
    scope: 'global',
    source:
      'PDD §11 ("hybrid BM25 + kNN scoring with admin-tunable blend"); techniques and the sum-to-one rule verified against OpenSearch 3.8 — ADR-092',
    description:
      'Whether a keyword search also runs a kNN clause over document embeddings, and how the two score sets are normalized, weighted and combined. Needs `search.vector` on and an index rebuilt.',
  }),
  define({
    key: 'search.nl',
    schema: SearchNaturalLanguageSchema,
    // On, with a key `ai_prompts` does not carry: the engine refuses at
    // `unknown_prompt` and the phrase is searched as typed, so a fresh
    // deployment behaves exactly as it did before and writing the prompt is
    // the only step. The bound is `qa.rag_timeout_ms`'s magnitude, for its
    // reason — this runs inside a search.
    default: { enabled: true, promptKey: 'search.nl_query', timeoutMs: 3_000 },
    scope: 'global',
    source:
      'Feature map §5 row 3 ("natural-language … search", "Search LLM"); the prompt-key indirection mirrors `qa.rag_prompt_key` — ADR-092',
    description:
      'The `ai_prompts` key that turns a typed phrase into filters, and how long a search will wait for it. Nothing happens until the prompt is registered.',
  }),
  define({
    key: 'search.voice',
    schema: SearchVoiceSchema,
    /*
     * Ten megabytes is roughly ten minutes of the compressed audio a phone
     * recorder writes — far above a spoken search and far below what would let
     * one request cost a transcription of a podcast. No language, because a
     * wrong tag is worse than none: the providers detect, and a market's
     * default is a decision an operator makes with their own users in front
     * of them.
     */
    default: { enabled: true, maxBytes: 10 * 1_024 * 1_024, timeoutMs: 15_000, language: null },
    scope: 'region',
    source:
      'Feature map §5 row 3 ("voice … search", "speech provider"); formats reuse `upload.allowed_audio_mime_types` — ADR-092',
    description:
      'Voice search: the largest recording accepted, how long transcription may take, and the language hint given to the provider. Refuses with no `transcribe` provider configured.',
  }),
  define({
    key: 'search.suggestions',
    schema: SearchSuggestionsSettingsSchema,
    /*
     * The two floors are in the spirit of `rsvp.insights_min_cohort`, and five
     * is that key's own number: `search_query_stats` counts phrases with no
     * account attached, which makes them safe to count and not safe to publish.
     * They bound **searches** rather than searchers — counting people would
     * mean attributing a query to one, which is exactly what the table avoids —
     * so `isPublishableQueryText` is what catches the phrase no count can.
     * Three characters before the panel answers, because a client sends one
     * request per keystroke and a one-letter prefix matches the whole directory.
     */
    default: {
      enabled: true,
      maxResults: 8,
      minPrefixLength: 3,
      minSearches: 5,
      trendingDays: 7,
      trendingMinSearches: 5,
      trendingMax: 10,
    },
    scope: 'global',
    source:
      'Feature map §5 row 2 ("Search suggestions, trending searches", "Suggestion & trending algorithms"); the floors mirror `rsvp.insights_min_cohort` — ADR-092, PRD §12 q127',
    description:
      'The type-ahead panel and the trending list: how many suggestions, the shortest prefix answered, and how many searches a phrase needs before it may be shown to anybody else. A floor on searches rather than on searchers — the aggregate carries no account id, so distinct people cannot be counted.',
  }),
  define({
    key: 'search.time_of_day_bands',
    schema: TimeOfDayBandsSchema,
    // Minutes from local midnight, `[start, end)`. No document states when
    // evening begins; these are the conventional civil boundaries and they are
    // a row so a market can move them. PRD §12 question 64.
    default: {
      morning: [300, 720],
      afternoon: [720, 1020],
      evening: [1020, 1260],
      night: [1260, 300],
    },
    scope: 'region',
    source: 'Feature map §5 ("time of day") — no boundaries documented; ADR-028 working default',
    description:
      'Minute-of-day boundaries for the morning/afternoon/evening/night event filter. The night band may wrap past midnight.',
  }),
] as const;

const reviewKeys = [
  define({
    key: 'review.rating_scale_max',
    schema: z.int().min(2).max(10),
    default: 5,
    scope: 'global',
    source: 'Feature map §38 ("rating scale"); default from §16 ("1–5 star rating")',
    description: 'Top of the rating scale; the bottom is always 1.',
  }),
  define({
    key: 'review.min_length',
    schema: z.int().min(0),
    default: 20,
    scope: 'global',
    source:
      'Feature map §38, §16 ("min length") — no number documented; ADR-014 working default. 0 disables the minimum.',
    /*
     * P22 narrowed the *sentence*, not the number: the minimum applies to a
     * review that carries text, and a rating with no words is not a review
     * whose body is too short. `HOME-3`'s card action sends a bare star, and a
     * minimum that refused it would make the masonry's star icon dead. See
     * `reviews.ts`'s header.
     */
    description:
      'Shortest review body that may be submitted, in characters. Applies only when a review carries text; a rating on its own is not measured against it. 0 disables the minimum.',
  }),

  /*
   * P22 · `REV-1` — the rest of feature map §16's Super Admin column.
   *
   * Every one of these is a *rule* an operator sets (how many reviews before an
   * average is trustworthy, how long an author may edit, whether owners may
   * reply privately), which is what makes them config rows rather than
   * constants. None is a ranking weight or a detector threshold, so each
   * carries a documented working default under rule 2 of this file's header —
   * the two things P22 refused to default are the feedback vocabulary (two
   * empty `CONTENT_CATALOGS`) and the recommendation algorithm (`REV-2`, P85).
   */
  define({
    key: 'review.max_length',
    schema: z.int().positive().max(10_000),
    /*
     * Five thousand characters — roughly a thousand words, which is a long
     * restaurant review and a short essay. Feature map §16 and §38 name "min
     * length" and no maximum at all; `REVIEW_TEXT_CEILING` is the schema's
     * absolute bound and this is the operator's rule inside it.
     */
    default: 5_000,
    scope: 'global',
    source:
      'Feature map §16, §38 (review settings) — no number documented; ADR-029 working default',
    description: 'Longest review body that may be submitted, in characters.',
  }),
  define({
    key: 'review.min_reviews_for_display',
    schema: z.int().min(0).max(1_000),
    /*
     * Three. Feature map §16 asks for a "minimum-threshold before display" and
     * names no number; three is the smallest count at which one outlier does
     * not decide the average, and it is the value `visibleAggregate` is
     * documented against. Below it a card shows the honest review *count* and
     * no star, which is what the rule is for. PRD §12 question 70.
     */
    default: 3,
    scope: 'global',
    source:
      'Feature map §16 ("minimum-threshold before display") — no number documented; ADR-029 working default',
    description:
      'Reviews an entity needs before its average rating is shown. Below it the count is still shown and the average is withheld.',
  }),
  define({
    key: 'review.default_sort',
    schema: z.enum(REVIEW_SORTS),
    default: 'default',
    scope: 'global',
    source: 'Feature map §16 ("Ranking algorithm, sort options")',
    description:
      'Ordering used when a caller names none. `default` is helpful votes, then recency.',
  }),
  /*
   * TASK-241g · `REV-4` (PRD §12 q1348, ADR-180 §7). How long after a booking
   * ends it still verifies a review, and whether business reviews are kept to
   * verified writers. The second decides against people, so it ships off.
   */
  define({
    key: 'review.verified_window_days',
    schema: z.int().min(1).max(3_650),
    default: 365,
    scope: 'global',
    source: 'PRD REV-4, §12 q1348 — working default (ADR-180 §7)',
    description:
      'How many days after a venue booking ends it still labels its guests’ reviews verified.',
  }),
  define({
    key: 'review.business_verified_only',
    schema: z.boolean(),
    default: false,
    scope: 'global',
    source: 'PRD REV-4, §12 q1348 — ships off (ADR-180 §7)',
    description: 'Keep business reviews to writers with a finished booking there.',
  }),
  define({
    key: 'review.edit_window_hours',
    schema: z.int().positive().max(8_760).nullable(),
    /*
     * Null — an author may always edit their own review. No document states a
     * window, and the irreversible direction is the one that locks people out
     * of correcting something they wrote about a named business. An operator
     * who wants a window writes one number. PRD §12 question 71.
     */
    default: null,
    scope: 'global',
    source: 'Feature map §16 ("Public reply / private reply / edit / delete") — ADR-029',
    description:
      'Hours after posting during which an author may still edit their review. Null means always.',
  }),
  define({
    key: 'review.reply_edit_window_hours',
    schema: z.int().positive().max(8_760).nullable(),
    default: null,
    scope: 'global',
    source: 'Feature map §16 ("edit / delete reply") — ADR-029',
    description: 'Hours during which an owner may still edit a reply. Null means always.',
  }),
  define({
    key: 'review.owner_reply_visibilities',
    schema: z.array(z.enum(REPLY_VISIBILITIES)).min(1).max(2),
    /*
     * Both, because feature map §16 names both — "Public reply / private
     * reply". A list rather than two booleans so "private only" is expressible
     * for a market whose regulator dislikes owners answering in public.
     */
    default: ['public', 'private'],
    scope: 'region',
    source:
      'Feature map §16 ("Public reply / private reply"), §38 ("Reply moderation, permissions")',
    description: 'Which reply audiences an entity owner may use.',
  }),
  define({
    key: 'review.replies_per_review',
    schema: z.int().positive().max(50),
    /*
     * Two: one public answer and one private note. Feature map §16 describes a
     * reply as the owner's response, singular, and a thread of twenty from a
     * business under a one-star review is a fight rather than a reply. An
     * operator who wants a conversation raises it.
     */
    default: 2,
    scope: 'global',
    source: 'Feature map §16 ("Reply moderation, permissions") — ADR-029 working default',
    description: 'Replies one owner may leave on one review, across both audiences.',
  }),
  define({
    key: 'review.media_max',
    schema: z.int().min(0).max(50),
    /*
     * Ten. `media.max_images_per_entity` is twenty and governs the *gallery* of
     * a business; a review is one visit and ten photos of it is generous. Zero
     * turns review media off, which is a posture a market may want.
     */
    default: 10,
    scope: 'global',
    source: 'Feature map §16 ("media moderation"), §17 ("limits") — ADR-029 working default',
    description: 'Photos and videos one review may carry. 0 disables review media.',
  }),
  define({
    key: 'review.review_required',
    schema: z.boolean(),
    /*
     * False, for the reason `product.review_required` and
     * `moderation.media_review_required` are both false: this is a **posture**,
     * not a threshold. Holding every review for a human would make the
     * directory silent rather than safe, and P22 ships no automated detector —
     * `REV-2` is P85's.
     */
    default: false,
    scope: 'global',
    source:
      'Feature map §16 (moderation), §31; the `moderation.media_review_required` argument — ADR-029',
    description:
      'When true, every review lands `pending` for the §40 moderation queue rather than publishing.',
  }),
  define({
    key: 'review.helpful_vote_withdrawable',
    schema: z.boolean(),
    /*
     * True. Feature map §16 says "useful/helpful votes" and §38 gives the Super
     * Admin "vote rules" without stating any; a vote that cannot be taken back
     * is a misclick nobody can undo, and the reversible direction is the one to
     * ship. PRD §12 question 72.
     */
    default: true,
    scope: 'global',
    source:
      'Feature map §16 ("useful/helpful votes"), §38 ("vote rules") — ADR-029 working default',
    description: 'Whether a person may take a helpful vote back.',
  }),
  define({
    key: 'review.self_review_allowed',
    schema: z.boolean(),
    /*
     * False, and this one is not a working default — it is the only answer.
     * A business owner rating their own listing, or an organiser their own
     * event, is the failure `REV-2`'s fake-review detection exists to catch,
     * and letting it in through the front door while building a detector for
     * the back one would be incoherent. A key rather than a constant because
     * the *scope* of "self" widens as modules arrive: a team member in P19's
     * sense, a co-organiser in P42's.
     */
    default: false,
    scope: 'global',
    source: 'Feature map §16 ("fake-review detection"), §31 — ADR-029',
    description: 'Whether somebody who can act as an entity’s owner may review it.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P83a · `QA-1` — business Q&A, from feature map §20's Super Admin column
 * ---------------------------------------------------------------------------
 *
 * "Enable by category, permissions, limits, voting, templates, moderation,
 * role labeling" and "RAG settings", verbatim, and not one number. So:
 *
 * - **permissions and role labeling** are not keys at all. Who may answer is
 *   everybody, and what an answer is labelled with is the role the author
 *   holds at the business, read from the RBAC catalogue — a config row naming
 *   labels would be a second, drifting copy of `roleDefinition(key).label`.
 * - **voting** is not a key either: there is one vote, it is "helpful", and
 *   `review.helpful_vote_withdrawable` already decides whether a vote in this
 *   platform can be taken back. A Q&A-only answer to that question would let
 *   one surface disagree with the other for no stated reason.
 * - **moderation** is `permission.content.moderate` and Trust & Safety, which
 *   have their own rows.
 *
 * What is left is below, and every default is a working one: PRD §12 q557
 * (enablement), q559 (limits), q561 (grounding).
 */

const qaKeys = [
  define({
    key: 'qa.enabled_categories',
    schema: z.array(IdSchema).max(500),
    /*
     * Empty is **no rule**, so Q&A is available wherever the `business_qa`
     * flag is on. `qaCategoryAllows` states the rest: a non-empty list is an
     * allow-list matched anywhere on a business's category path, and a
     * business whose category could not be established is refused.
     *
     * This is not `TAX-4`. `CATEGORY_ELIGIBILITY_KEYS` is a closed narrowing
     * of five feature keys and refuses a rule naming any other, and §29 sells
     * no Q&A tier — so a sixth key would refuse every account at `can()`'s
     * `plan` step rather than gate anything by category (q557).
     */
    default: [],
    scope: 'global',
    source:
      'Feature map §20 ("Enable by category") — the control is documented, the list is an administrator’s',
    description:
      'Categories whose businesses have a Q&A section. Empty means every category; a non-empty list is an allow-list matched against a business’s category path.',
  }),
  define({
    key: 'qa.limits',
    schema: QaLimitsSchema,
    /*
     * Ten questions and thirty answers a day is the shape of a person using
     * the feature rather than working it; `questionMax` is deliberately far
     * below `answerMax`, because a question long enough to scroll is a review
     * filed in the wrong place. `answersPerQuestion` is how many answers ride
     * on a question in a *list* — the detail route returns all of them.
     */
    default: {
      questionsPerDay: 10,
      answersPerDay: 30,
      questionMax: 500,
      answerMax: 2000,
      answersPerQuestion: 3,
    },
    scope: 'region',
    source: 'Feature map §20 ("limits") — no numbers documented; ADR-091 working defaults (q559)',
    description:
      'What one account may ask and answer per day, how long a question and an answer may be, and how many answers a question carries in a list.',
  }),
  define({
    key: 'qa.rag_prompt_key',
    schema: z.string().trim().min(1).max(120),
    /*
     * Named for what it answers, not for where a comment once guessed it would
     * live: `packages/contracts/src/ai.ts` predicted `search.rag_answer` when
     * P83 was still one prompt, and this one is asked from `modules/content`
     * about a business (q562). It ships **unregistered**, like every other
     * prompt key — `ai_prompts` is empty on a fresh deployment, so the AI
     * answer is simply unavailable until an operator writes and activates one.
     */
    default: 'qa.business_answer',
    scope: 'global',
    source:
      'Feature map §20 ("AI business Q&A (RAG over business data & reviews)", "RAG settings"); P71 prompt-key pattern',
    description:
      'The `ai_prompts` key the RAG answer runs; must answer {"answer","citations":["<tag>"]} citing only the supplied tags. With no such prompt, no AI answer is offered.',
  }),
  define({
    key: 'qa.rag_timeout_ms',
    schema: z.int().min(100).max(30_000),
    /*
     * Longer than the classifier bounds (1.5–2 s) because this generates prose
     * from a page of grounding, and far below `ai.timeout_ms`'s 60 s because
     * this is a synchronous HTTP handler — the rule `AiEnginePort`'s own
     * header states and every existing caller follows.
     */
    default: 5000,
    scope: 'global',
    source: 'Feature map §20 ("RAG settings"); P71 ("a synchronous caller bounds the wait itself")',
    description:
      'How long the AI answer waits for the model before answering that none is available.',
  }),
  define({
    key: 'qa.rag_grounding',
    schema: QaRagGroundingSchema,
    /*
     * Ten reviews and ten prior answers, excerpted to 400 characters each — a
     * prompt of roughly a page, which `ai.max_input_tokens` bounds above. Set
     * either count to zero and that source is not consulted at all, which is
     * how a deployment that considers review text too sensitive to send to a
     * vendor turns it off without turning the feature off.
     */
    default: { reviews: 10, answers: 10, excerpt: 400 },
    scope: 'global',
    source:
      'Feature map §20 ("RAG over business data & reviews", "RAG settings") — no sizes documented; ADR-091 working defaults (q561)',
    description:
      'How many reviews and prior answers ground the AI answer, and how much of each is quoted to the model. The listing is bounded per line, so a long history cannot push its opening hours out.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P22 · `COL-1` — collections, from feature map §18's Super Admin column
 * ---------------------------------------------------------------------------
 *
 * "Limits, naming rules, privacy, sharing, collaboration limits, moderation",
 * verbatim, and not one number. Every default below is a working one and every
 * one of them is PRD §12 question 73.
 */

const collectionKeys = [
  define({
    key: 'collection.max_per_user',
    schema: z.int().positive().max(10_000),
    /*
     * Two hundred, and **plan-scoped** rather than global: feature map §18's
     * "Limits" sits in the Super Admin column of a consumer feature, and the
     * shape of a limit an operator actually sells is per plan. The number is a
     * ceiling on hoarding, not a tier — nothing in §29's entitlement matrix
     * sells collections, so there is no `FeatureKey` for them and this is the
     * only bound.
     */
    default: 200,
    scope: 'plan',
    source: 'Feature map §18 ("Limits") — no number documented; ADR-029 working default',
    description:
      'Custom collections one account may hold. The two defaults do not count against it.',
  }),
  define({
    key: 'collection.max_items',
    schema: z.int().positive().max(100_000),
    default: 1_000,
    scope: 'plan',
    source: 'Feature map §18 ("Limits") — no number documented; ADR-029 working default',
    description: 'Saved entries one collection may hold.',
  }),
  define({
    key: 'collection.max_collaborators',
    schema: z.int().min(0).max(1_000),
    /*
     * Twenty. Feature map §18 says "collaboration limits" and names none; a
     * collaborative list is a few friends planning a weekend, and zero turns
     * collaboration off, which is the switch a market may want.
     */
    default: 20,
    scope: 'plan',
    source:
      'Feature map §18 ("collaboration limits") — no number documented; ADR-029 working default',
    description: 'Collaborators one collection may have. 0 disables collaboration.',
  }),
  define({
    key: 'collection.name_max_length',
    schema: z.int().positive().max(200),
    default: 100,
    scope: 'global',
    source: 'Feature map §18 ("naming rules") — no number documented; ADR-029 working default',
    description: 'Longest collection name, in characters.',
  }),
  define({
    key: 'collection.note_max_length',
    schema: z.int().positive().max(2_000),
    default: 1_000,
    scope: 'global',
    source: 'Feature map §18 ("notes") — no number documented; ADR-029 working default',
    description: 'Longest note on one saved entry, in characters.',
  }),
  define({
    key: 'collection.default_visibility',
    schema: z.enum(COLLECTION_VISIBILITIES),
    /*
     * `private`. Feature map §18 gives the Super Admin "privacy" and states no
     * default, and a saved-places list that is public the moment it is created
     * is the kind of surprise a privacy default exists to prevent — a person's
     * "Want to go" is a plan, and where somebody plans to be is exactly what
     * `PROF-5` treats carefully everywhere else.
     */
    default: 'private',
    scope: 'region',
    source: 'Feature map §18 ("privacy") — ADR-029; the PROF-5 argument',
    description: 'Visibility a new collection is created with, including the two defaults.',
  }),
  define({
    key: 'collection.sharing_enabled',
    schema: z.boolean(),
    default: true,
    scope: 'region',
    source: 'Feature map §18 ("sharing") — ADR-029',
    description:
      'Whether share links may be issued at all. False makes every collection reachable only by its owner and collaborators.',
  }),
  define({
    key: 'collection.follow_enabled',
    schema: z.boolean(),
    default: true,
    scope: 'region',
    source: 'Feature map §18 ("follow"), §19 ("Follow collections") — ADR-029',
    description: 'Whether a public collection may be followed.',
  }),
] as const;

const mediaKeys = [
  define({
    key: 'media.max_images_per_entity',
    schema: z.int().positive(),
    default: 20,
    scope: 'global',
    source: 'Feature map §38 ("media limits"), §17 ("limits") — ADR-014 working default',
    description: 'Images one business, product, event, group or review may carry.',
  }),
  define({
    key: 'media.max_videos_per_entity',
    schema: z.int().positive(),
    default: 5,
    scope: 'global',
    source: 'Feature map §38 ("media limits"), §17 — ADR-014 working default',
    description: 'Videos one entity may carry.',
  }),
  define({
    key: 'media.max_video_duration_seconds',
    schema: z.int().positive(),
    default: 180,
    scope: 'global',
    source: 'Feature map §38 ("media limits") — ADR-014 working default',
    description: 'Longest video accepted by the transcode worker.',
  }),

  /*
   * P17 · `MED-1` — the pipeline's own knobs.
   *
   * Every one of these is a *shape* decision (which sizes, which formats, how
   * long a link lives), not a ranking weight or a detector threshold, so each
   * carries a documented default under rule 2 of this file's header. The two
   * things P17 refused to default — what makes a photo "popular" beyond raw
   * views, and the label vocabulary — are PRD §12 questions and are not keys.
   */
  define({
    key: 'media.image_variants',
    schema: z
      .array(
        z
          .object({
            name: z.enum(['thumb', 'small', 'medium', 'large']),
            width: z.int().positive().max(8_192),
          })
          .strict(),
      )
      .min(1)
      .max(4)
      .refine(
        (variants) => new Set(variants.map((variant) => variant.name)).size === variants.length,
        'Each variant name may appear once.',
      ),
    default: [
      { name: 'thumb', width: 320 },
      { name: 'small', width: 640 },
      { name: 'medium', width: 1280 },
      { name: 'large', width: 2048 },
    ],
    scope: 'global',
    source:
      'CLAUDE.md (Media & upload safety) — "re-encode to WebP/AVIF" + a thumbnail set; feature map §17 ("compression"), §38 — ADR-024 working default',
    description:
      'The thumbnail ladder produced from every uploaded image, by target width. Images are never upscaled, so a variant wider than the source is skipped.',
  }),
  define({
    key: 'media.image_formats',
    schema: z
      .array(z.enum(['webp', 'avif']))
      .min(1)
      .max(2),
    default: ['webp'],
    scope: 'global',
    source:
      'CLAUDE.md (Media & upload safety) — "re-encode to WebP/AVIF"; ADR-024 explains why the default is WebP alone',
    description:
      'Output formats every image variant is encoded to. AVIF is an order of magnitude more CPU per image, so a deployment opts into it rather than paying for it by default.',
  }),
  define({
    key: 'media.image_quality',
    schema: z.int().min(1).max(100),
    default: 82,
    scope: 'global',
    source: 'Feature map §38 ("compression"), §17 — ADR-024 working default',
    description: 'Encoder quality for every produced image variant.',
  }),
  define({
    key: 'media.max_image_dimension',
    schema: z.int().positive().max(16_384),
    default: 4_096,
    scope: 'global',
    source:
      'CLAUDE.md (Media & upload safety) — "`sharp` with `limitInputPixels` + dimension cap"; ADR-024 working default',
    description:
      'Longest edge any stored image variant may have. Distinct from `upload.max_image_pixels`, which bounds what may be *decoded*; this bounds what is *kept*.',
  }),
  define({
    key: 'media.signed_url_ttl_seconds',
    schema: z.int().positive().max(3_600),
    default: 300,
    scope: 'global',
    source:
      'P17 prompt ("signed URL issuance (short TTL)"); the default is `DEFAULT_SIGNED_URL_TTL_SECONDS` in `apps/api`’s StorageService, and `MAX_SIGNED_URL_TTL_SECONDS` is the ceiling the schema mirrors',
    description:
      'How long a signed media URL stays valid. A bearer token for the object, so the bound is deliberately minutes.',
  }),
  define({
    key: 'media.public_owner_types',
    // P70: a verification selfie is biometric evidence and is never served from
    // the CDN, whatever an operator writes here — the schema refuses it.
    schema: z
      .array(z.enum(MEDIA_OWNER_TYPES))
      .refine((types) => !types.includes('verification'), {
        message: 'Verification selfies are never public.',
      })
      // TASK-295: a permit's proof files are the business's and an administrator's alone.
      .refine((types) => !types.includes('permit'), {
        message: 'Permit proof files are never public.',
      }),
    // P90 added `cms`: a published page is public, and its images with it.
    // `CmsMediaOwner` appends it to a seeded row nobody has edited. P100a added
    // `network` the same way: a network's logo and header are its public page.
    default: ['business', 'product', 'group', 'event', 'review', 'cms', 'network'],
    scope: 'global',
    source:
      'Feature map §17 ("CDN/storage") read against §7, §9 and §16 — a business, product, group, event and review gallery is a public page; §2 puts profile media behind the viewer; §35 (P90) — CMS images are the public site',
    description:
      'Owner types whose **approved** media is copied to the public bucket and served from the CDN. Everything else — profile media included — is served through short-TTL signed URLs only.',
  }),
  define({
    key: 'media.publish_moves_variants',
    schema: z.boolean(),
    // Off until the release that reads both buckets is the rollback floor: a pod
    // from before TASK-117f unpublishes by deleting the public copies, so once
    // a published photo has no private copy, such a pod would delete its only
    // one. Turning this on is the contract step of that expand/contract.
    default: false,
    scope: 'global',
    source:
      'TASK-117f (storage diet, owner 2026-10-18) and the prod review of PR #93 (B1): expand/contract, with the contract a config write rather than a second release',
    description:
      'When true, publishing an item moves its variants to the public bucket (its private copies are dropped) and `media:storage-diet` removes the private copies of items already published. When false, published items keep both copies, as before TASK-117f. Once true, no release older than the one that introduced this key may be rolled back to.',
  }),
  define({
    key: 'media.popular_window_days',
    schema: z.int().positive().max(3_650),
    default: 30,
    scope: 'global',
    source: 'Feature map §17 ("popular photos", "Ranking") — ADR-024 working default',
    description:
      'How far back the popular-photos ranking looks. The ranking itself is view count then recency; PRD §12 records that no document states a weighting.',
  }),
  define({
    key: 'media.video_max_height',
    schema: z.int().positive().max(4_320),
    default: 720,
    scope: 'global',
    source: 'P17 prompt ("config-capped duration/bitrate") — ADR-024 working default',
    description:
      'Tallest transcoded video output. Taller sources are scaled down; shorter are left alone.',
  }),
  define({
    key: 'media.video_max_bitrate_kbps',
    schema: z.int().positive().max(50_000),
    default: 2_500,
    scope: 'global',
    source: 'P17 prompt ("config-capped duration/bitrate") — ADR-024 working default',
    description: 'Video bitrate ceiling handed to the transcoder, in kbit/s.',
  }),
  define({
    key: 'media.video_poster_second',
    schema: z.number().nonnegative().max(600),
    default: 1,
    scope: 'global',
    source: 'P17 prompt ("with poster frame") — ADR-024 working default',
    description:
      'Offset the poster frame is taken from, in seconds. Clamped to the video’s own duration, so a shorter clip still gets one.',
  }),
] as const;

const uploadKeys = [
  define({
    key: 'upload.max_image_bytes',
    schema: z.int().positive(),
    default: 10 * 1024 * 1024,
    scope: 'global',
    source: 'Feature map §38 ("file uploads") — ADR-014 working default',
    description: 'Largest image accepted by the upload endpoint, in bytes.',
  }),
  define({
    key: 'upload.max_video_bytes',
    schema: z.int().positive(),
    default: 512 * 1024 * 1024,
    scope: 'global',
    source: 'Feature map §38 ("file uploads") — ADR-014 working default',
    description: 'Largest video accepted by the upload endpoint, in bytes.',
  }),
  define({
    key: 'upload.allowed_image_mime_types',
    schema: z.array(z.string().min(1)).min(1),
    default: ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'],
    scope: 'global',
    source:
      'Feature map §38 ("file uploads"), §17 ("file types"); CLAUDE.md (Media & upload safety) re-encodes to WebP/AVIF. `image/heic` was in this list until P17 and is not: the libvips `sharp` ships decodes AVIF but not HEIC (h265 is not distributable), so a deployment that accepts it would 415 every iPhone upload it promised to take. ADR-024 records what enabling it costs; `image/gif` replaces it because §17 galleries carry animations.',
    description:
      'Image types accepted on upload. Enforced against the file’s **magic bytes**, never its extension or declared header.',
  }),
  define({
    key: 'upload.allowed_video_mime_types',
    schema: z.array(z.string().min(1)).min(1),
    default: ['video/mp4', 'video/quicktime', 'video/webm'],
    scope: 'global',
    source: 'Feature map §38 ("file uploads"), §17 ("file types")',
    description: 'Video types accepted on upload, checked the same way.',
  }),
  define({
    key: 'upload.max_image_pixels',
    schema: z.int().positive(),
    default: 100_000_000,
    scope: 'global',
    source:
      'CLAUDE.md (Media & upload safety) — `sharp`’s `limitInputPixels` against image bombs; ADR-014 working default, tighter than sharp’s own ~268 MP',
    description: 'Decoded pixel ceiling for an uploaded image (width × height).',
  }),
] as const;

const catalogLimitKeys = [
  define({
    key: 'catalog.max_categories_per_business',
    schema: z.int().positive(),
    default: 3,
    scope: 'global',
    source: 'Feature map §38 ("category/service limits") — ADR-014 working default',
    description: 'Taxonomy categories one business listing may claim.',
  }),
  define({
    key: 'catalog.max_services_per_business',
    schema: z.int().positive(),
    default: 50,
    scope: 'global',
    source: 'Feature map §38 ("category/service limits") — ADR-014 working default',
    description: 'Service entries one business may publish.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Taxonomy — TAX-2 (topic limits and trending), P16
 * ---------------------------------------------------------------------------
 */

const taxonomyKeys = [
  define({
    key: 'taxonomy.max_topics_per_event',
    schema: z.int().positive(),
    // The one number `TAX-2` states outright: "Topics (event max 5)".
    default: 5,
    scope: 'global',
    source: 'PRD TAX-2; feature map §3 ("Topics (event max 5, group topics)")',
    description: 'Topics one event may be tagged with.',
  }),
  define({
    key: 'taxonomy.max_topics_per_group',
    schema: z.int().positive(),
    /*
     * Feature map §3 says "group topics" and gives no number. A group is a
     * standing community rather than one evening, so it describes itself more
     * broadly than an event does; ten is twice the event limit and is a working
     * default (PRD §12 question 40), not a product decision. It is a config row
     * precisely so product can change it without a deploy.
     */
    default: 10,
    scope: 'global',
    source: 'Feature map §3 ("group topics"); no value stated — ADR-023 working default',
    description: 'Topics one group may be tagged with.',
  }),
  define({
    key: 'taxonomy.trending_window_days',
    schema: z.int().min(1).max(365),
    // Seven days: long enough that a quiet Tuesday does not empty the list,
    // short enough that "trending" means this week rather than this quarter.
    default: 7,
    scope: 'global',
    source: 'Feature map §3 ("trending/popular topics", "trending config") — ADR-023',
    description: 'How far back the trending-topic count looks.',
  }),
  define({
    key: 'taxonomy.trending_min_assignments',
    schema: z.int().min(1),
    // Below this a topic is not trending, it is one person's tag. Three is the
    // smallest number that cannot be produced by a single organiser twice.
    default: 3,
    scope: 'global',
    source: 'Feature map §3 ("trending config") — ADR-023 working default',
    description: 'Assignments inside the window before a topic counts as trending.',
  }),
  define({
    key: 'taxonomy.trending_limit',
    schema: z.int().min(1).max(200),
    default: 20,
    scope: 'global',
    source: 'Feature map §3 ("trending config") — ADR-023 working default',
    description: 'How many trending topics are returned.',
  }),
] as const;

const commerceOperationsKeys = [
  define({
    key: 'quote.expiry_days',
    schema: z.int().positive(),
    default: 30,
    scope: 'global',
    source: 'Feature map §38 ("quote expiry"); PRD SVC-1 — no number documented; ADR-014 default',
    description: 'How long a Request-a-Quote response stays valid.',
  }),
  define({
    key: 'reservation.interval_minutes',
    schema: z.int().positive(),
    default: 15,
    scope: 'global',
    source: 'Feature map §38 ("reservation intervals"); PRD RST-1 — ADR-014 working default',
    description: 'Granularity of restaurant reservation slots.',
  }),
  define({
    key: 'reservation.max_party_size',
    schema: z.int().positive(),
    default: 20,
    scope: 'global',
    source: 'Feature map §38 ("reservation intervals"); PRD RST-1 — ADR-014 working default',
    description: 'Largest party a guest may book online without contacting the venue.',
  }),
  define({
    key: 'waitlist.max_parties',
    schema: z.int().positive(),
    default: 100,
    scope: 'global',
    source: 'Feature map §38 ("waitlist limits"); PRD RST-1 — ADR-014 working default',
    description: 'Parties one venue’s remote waitlist may hold at once.',
  }),
  define({
    key: 'waitlist.claim_window_minutes',
    schema: z.int().positive(),
    default: 10,
    scope: 'global',
    source: 'Feature map §38 ("waitlist limits"); PRD RST-1 — ADR-014 working default',
    description: 'How long a notified party has to claim its table before it is passed over.',
  }),
  define({
    key: 'commerce.fee_schedule_ref',
    // A pointer, not an amount: CLAUDE.md forbids a fee living anywhere but
    // `fee_schedule`, so what §38's "commission/fees" can hold in `config` is
    // the resolution order the fee resolver applies — visible and auditable in
    // the admin console without any amount leaving the table that owns it.
    schema: z.strictObject({
      table: z.literal('fee_schedule'),
      resolution_order: z.array(z.enum(['partner', 'plan', 'region', 'global'])).min(1),
    }),
    default: { table: 'fee_schedule', resolution_order: ['partner', 'plan', 'region', 'global'] },
    scope: 'global',
    source:
      'Feature map §38 ("commission/fees"); the order is CLAUDE.md (Money) — "partner > plan > region > global". Amounts stay in `fee_schedule` (MON-1).',
    description: 'Where fees are resolved from, and in what order. Never an amount.',
  }),
] as const;

const messagingKeys = [
  define({
    key: 'messaging.max_message_length',
    schema: z.int().positive(),
    default: 2000,
    scope: 'global',
    source: 'Feature map §38 ("messaging limits") — ADR-014 working default',
    description: 'Longest direct or business-thread message body, in characters.',
  }),
  define({
    key: 'messaging.note_max_length',
    schema: z.int().positive(),
    default: 150,
    scope: 'global',
    source: 'Feature map §38 ("messaging limits"); default from §15 ("Notes … 150 chars")',
    description: 'Longest dating Note (pre-match message), in characters.',
  }),
  define({
    key: 'messaging.max_attachments_per_message',
    schema: z.int().min(0),
    default: 5,
    scope: 'global',
    source: 'Feature map §38 ("messaging limits") — ADR-014 working default',
    description: 'Attachments one message may carry.',
  }),
  /*
   * P24 · `SOC-1`, `INB-1`. Everything below is a rule feature map §19 or §24
   * names in its Super Admin column and gives no number for; each default is
   * ADR-014's working value unless the row says otherwise.
   */
  define({
    key: 'messaging.group_participants_max',
    schema: z.int().min(2),
    // `event.max_participants` (PDD §21) is 50, and a group chat that could not
    // hold the event it is about would be the wrong shape. Same number,
    // separately configurable, because the two limits protect different things.
    default: 50,
    scope: 'global',
    source:
      'Feature map §19 ("group conversations"), §38 ("messaging limits"); PDD §21 `event.max_participants` for the magnitude',
    description: 'People one group conversation may hold, the opener included.',
  }),
  define({
    key: 'messaging.free_dm_daily_limit',
    schema: z.int().min(0),
    /*
     * The cap `dm.unlimited` lifts, and the reason that entitlement is worded
     * "unlimited" rather than "allowed": feature map §29 sells *unlimited* DMs,
     * which means the plan below it has a limit. 0 would mean a free account
     * cannot message at all, which is not what §29 sells.
     */
    default: 30,
    scope: 'plan',
    source:
      'Feature map §29 ("unlimited DM (premium)") — the ceiling the `dm.unlimited` entitlement lifts. ADR-014 working default.',
    description: 'Messages an account without `dm.unlimited` may send per day.',
  }),
  define({
    key: 'messaging.new_conversation_rate',
    schema: z.strictObject({ limit: z.int().positive(), window_seconds: z.int().positive() }),
    default: { limit: 20, window_seconds: 3_600 },
    scope: 'global',
    source: 'Feature map §19 ("spam rate limits"), §24 ("anti-spam")',
    description:
      'How many conversations one account may open per window. The first-contact spam bucket.',
  }),
  define({
    key: 'messaging.message_rate',
    schema: z.strictObject({ limit: z.int().positive(), window_seconds: z.int().positive() }),
    default: { limit: 60, window_seconds: 60 },
    scope: 'global',
    source: 'Feature map §19 ("spam rate limits")',
    description: 'Messages one account may send per window, across all conversations.',
  }),
  define({
    key: 'messaging.retention_days',
    /*
     * No default, deliberately, and this is rule 2 of this file rather than an
     * oversight. Feature map §19 and §24 both list "retention" as an
     * administrator control and neither states a period; a number here would
     * silently start deleting people's messages on a date this repository
     * invented. `ConfigStore` refuses the key until an administrator sets one,
     * and `MessageRetentionProcessor` treats that refusal as "keep everything".
     * PRD §12 question.
     */
    schema: z.int().min(1),
    scope: 'region',
    source: 'Feature map §19, §24 ("retention"); no period is stated anywhere — PRD §12',
    description: 'Days a message is kept before the retention job deletes it. Unset means keep.',
  }),
  define({
    key: 'messaging.retention_cron',
    schema: z.string().min(1),
    default: '0 4 * * *',
    scope: 'global',
    source: 'Feature map §38 ("cron jobs"); the hour matches `privacy.erasure_sweep_cron`',
    description: 'When the message-retention sweep runs.',
  }),
  define({
    key: 'messaging.retention_batch_size',
    schema: z.int().positive().max(10_000),
    default: 500,
    scope: 'global',
    source: 'Feature map §19 ("retention"); mirrors `privacy.erasure_batch_size`',
    description: 'Conversations one retention sweep pass walks.',
  }),
  define({
    key: 'messaging.business_inbox_auto_spam',
    schema: z.strictObject({
      enabled: z.boolean(),
      /** New threads one account may open with businesses per window before the rest land in `spam`. */
      threads_per_day: z.int().positive(),
      min_body_length: z.int().min(0),
    }),
    /*
     * Off by default. §24 asks for "anti-spam" and states no thresholds, and a
     * heuristic that ships on decides, on day one, that some real customer
     * enquiries are spam — with the business never seeing them. Shipping it off
     * makes turning it on a decision somebody made.
     */
    default: { enabled: false, threads_per_day: 5, min_body_length: 0 },
    scope: 'global',
    source:
      'Feature map §24 ("anti-spam"); thresholds are ADR-014 working values, shipped disabled',
    description: 'When a new business-inbox thread is filed as spam on arrival.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * SOC-1 — the social graph's own rules (P24 · TASK-024)
 *
 * Feature map §19's Super Admin column asks for "Enable, connection settings,
 * privacy, geo config" and "Follower limits/rules" and gives no numbers; these
 * are those settings. Whether friends exist *at all* is the `friends_enabled`
 * feature flag rather than a row here — P08 catalogued it for exactly that
 * sentence, and a kill switch belongs where the rollout controls are.
 * ---------------------------------------------------------------------------
 */

const socialKeys = [
  define({
    key: 'social.friends_max',
    schema: z.int().positive(),
    default: 5_000,
    scope: 'plan',
    source: 'Feature map §19 ("connection settings"); no number stated — ADR-014 working default',
    description: 'Accepted friendships one account may hold.',
  }),
  define({
    key: 'social.friend_requests_pending_max',
    schema: z.int().positive(),
    default: 500,
    scope: 'global',
    source: 'Feature map §19 ("connection settings"); the outbound half of the anti-spam control',
    description: 'Friend requests one account may have outstanding at once.',
  }),
  define({
    key: 'social.friend_request_cooloff_hours',
    schema: z.int().min(0),
    default: 24,
    scope: 'global',
    source: 'Feature map §19 ("connection settings"); ADR-014 working default',
    description: 'How long after a decline the same account must wait before asking again.',
  }),
  define({
    key: 'social.follow_limits',
    /*
     * A record keyed by `FOLLOW_TARGET_TYPES` rather than one number, because
     * §19 row 2's "Follower limits/rules" governs three different things: how
     * many people you may follow is a social-graph question, how many
     * businesses is a discovery-feed question, and the two have no reason to
     * share a ceiling. `z.record` rather than a `strictObject` so a target type
     * added later does not need a schema migration; unknown keys are simply
     * never read.
     */
    schema: z.record(z.string().min(1), z.int().positive()),
    default: { user: 7_500, collection: 5_000, business: 5_000 },
    scope: 'plan',
    source:
      'Feature map §19 ("Follower limits/rules"); no numbers stated — ADR-014 working defaults',
    description: 'How many of each target type one account may follow.',
  }),
  define({
    key: 'social.nearby_default_radius_km',
    schema: z.number().positive(),
    // `search.default_radius_km` is the platform's existing answer to "how far
    // is nearby"; a second, different number would make two screens disagree.
    default: 25,
    scope: 'region',
    source:
      'Feature map §19 ("nearby discovery", "geo config"); magnitude from `search.default_radius_km`',
    description: 'Radius the friends nearby-discovery search uses when the caller names none.',
  }),
  define({
    key: 'social.nearby_max_radius_km',
    schema: z.number().positive(),
    default: 100,
    scope: 'region',
    source: 'Feature map §19 ("geo config"); mirrors `search.max_radius_km`',
    description: 'Largest radius nearby discovery will honour.',
  }),
  define({
    key: 'social.nearby_result_limit',
    schema: z.int().positive().max(200),
    default: 50,
    scope: 'global',
    source: 'Feature map §19 ("nearby discovery"); mirrors `search.default_result_count`',
    description: 'People one nearby-discovery page returns.',
  }),
  define({
    key: 'social.report_note_required_for',
    schema: z.array(z.string().min(1)),
    // `other` says nothing on its own, so a moderator cannot action it without
    // the note. The rest carry their meaning in the reason.
    default: ['other'],
    scope: 'global',
    source: 'Feature map §19 ("Block / report users"), §31 (moderation intake)',
    description: 'Report reasons that require a free-text note before the report is accepted.',
  }),
] as const;

const throttleKeys = [
  define({
    key: 'throttle.buckets',
    schema: z.record(
      z.string().min(1),
      z.strictObject({ limit: z.int().positive(), ttl_ms: z.int().positive() }),
    ),
    // Mirrors `THROTTLE_BUCKETS` in apps/api/src/security/throttle-buckets.ts.
    // `apps/api` cannot be imported from here, so a unit test over there
    // asserts the two are equal — the numbers exist twice and may not diverge.
    default: {
      default: { limit: 300, ttl_ms: 60_000 },
      auth: { limit: 20, ttl_ms: 60_000 },
      otp: { limit: 5, ttl_ms: 300_000 },
      invitation: { limit: 120, ttl_ms: 3_600_000 },
      game: { limit: 60, ttl_ms: 60_000 },
      // P83b: a route that runs a model per request. The `otp` argument
      // applied to a different vendor — every call costs money and nothing
      // about a unique recording is cacheable.
      ai: { limit: 10, ttl_ms: 60_000 },
    },
    scope: 'global',
    source:
      'Feature map §38 ("throttling"); defaults are `THROTTLE_BUCKETS` (apps/api/src/security/throttle-buckets.ts, TASK-004). ADR-014: a config row may only *tighten* a bucket — the code constant is the floor.',
    description: 'Rate-limit buckets, as limit per TTL window in milliseconds.',
  }),
] as const;

const aiKeys = [
  define({
    key: 'ai.models',
    schema: z.record(z.string().min(1), z.string().min(1)),
    // No default: PDD names no provider and no model. P27 (`ai` module) owns
    // provider selection, and a model id guessed here would be a purchasing
    // decision shipped as a config row.
    scope: 'global',
    source: 'Feature map §38 ("AI models/prompts"); PRD AI-1 — no documented value',
    description: 'Model id per AI purpose (summaries, moderation, RAG answers, …).',
  }),
  define({
    key: 'ai.prompt_pack_version',
    schema: z.string().min(1).max(64).nullable(),
    default: null,
    scope: 'global',
    source:
      'Feature map §38 ("AI models/prompts"); a pointer at the CMS-managed prompt pack (P90), `null` until one is published',
    description: 'Version of the published prompt pack the AI module renders from.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * The AI runtime (`AI-1`) — P27
 * ---------------------------------------------------------------------------
 *
 * `ai.models` and `ai.prompt_pack_version` above were catalogued by P07 with no
 * reader. These eight are what `modules/ai` actually resolves at call time.
 *
 * Three of them have **no default**, and it is the same argument `ai.models`
 * already makes: which vendor serves which capability and what a model costs
 * are purchasing decisions, and a value guessed here would ship one as
 * behaviour. `ConfigStore` refuses them until an administrator writes one, so
 * on a fresh database every AI call refuses at the provider-resolution step —
 * which is the reversible direction and is asserted by a test.
 */
const aiRuntimeKeys = [
  define({
    key: 'ai.enabled',
    schema: z.boolean(),
    /*
     * **True**, and the direction is deliberate.
     *
     * Feature map §33's last row is "disable AI globally", which is a *switch*
     * rather than a gate: its job is to stop everything during an incident, and
     * a kill switch whose default is "killed" is one nobody exercises until the
     * day they need it and discover it was already on.
     *
     * It is inert on a fresh deployment regardless, which is what makes the
     * default safe rather than merely convenient: `ai_prompts` ships empty,
     * `ai.providers` and `ai.models` have no value, and every AI feature key is
     * behind a flag that ships off. Four gates, and this is the only one that
     * starts open.
     */
    default: true,
    scope: 'global',
    source: 'Feature map §33 ("disable AI globally"); PRD AI-1 — ADR-034',
    description:
      'The global AI kill switch. False short-circuits every call in every module before any provider is reached.',
  }),
  define({
    key: 'ai.providers',
    schema: z.record(AiCapabilitySchema, AiProviderNameSchema),
    // No default. Which vendor sees JEIGER's prompts is a purchasing and
    // data-residency decision, and a capability with no entry refuses rather
    // than falling back — a fallback to another vendor during an outage is that
    // decision being made by an accident.
    scope: 'global',
    source:
      'PRD AI-1 ("single AI administration"); feature map §33 ("Provider/model config") — a purchasing decision; no default',
    description:
      'Which provider answers each capability (chat, embed, vision, transcribe, speak). A capability with no entry is unavailable.',
  }),
  define({
    key: 'ai.model_pricing',
    schema: AiModelPricingSchema,
    // No default: a vendor's price list, which changes without notice. A stale
    // number here would be a cost dashboard that is confidently wrong, which is
    // worse than one that reports zero for an unpriced model and says so.
    scope: 'global',
    source: 'Feature map §33 ("Usage/cost…") — a vendor price list; no default',
    description:
      'Cost per model id, per million tokens, in micro-units of the stated currency — the unit vendors quote in.',
  }),
  define({
    key: 'ai.max_input_tokens',
    schema: z.int().positive().max(2_000_000),
    /*
     * The ceiling a prompt's own `token_limit` narrows.
     *
     * 100 000 is roughly the largest context every current frontier model
     * accepts, so it bounds a runaway interpolation — a template that
     * accidentally embeds a whole review corpus — without refusing a long
     * document somebody meant to send. It is a guardrail against a *bug*, not a
     * cost control; the cost control is the quota.
     */
    default: 100_000,
    scope: 'plan',
    source:
      'P27 prompt ("guardrails … max tokens") — no documented number; ADR-034 working default',
    description: 'Largest rendered prompt, in estimated tokens, any AI call may send.',
  }),
  define({
    key: 'ai.max_output_tokens',
    schema: z.int().positive().max(200_000),
    // Enough for a long-form generated description (P84) and far short of a
    // model's maximum, so a prompt that forgets to bound itself cannot bill for
    // an essay. A prompt may narrow it, never widen it.
    default: 4_096,
    scope: 'plan',
    source:
      'P27 prompt ("guardrails … max tokens") — no documented number; ADR-034 working default',
    description:
      'Most tokens any AI call may generate. A prompt may lower this and never raise it.',
  }),
  define({
    key: 'ai.max_images_per_call',
    schema: z.int().min(0).max(64),
    /*
     * P84c. `ai.max_input_tokens`' sibling for the other thing a call can be
     * too big in — and, unlike it, a **cost control rather than a bug
     * guardrail**: a vision request is billed mostly per image, so this is the
     * one number that decides what a photo-feedback call costs.
     *
     * Eight, because `PROF-2` gives a profile a media library of a handful of
     * photographs and "look at all of them" is the question the feature asks.
     * A caller may lower it (`profile.photo_insights_max`) and never raise it,
     * the rule `timeoutMs` and `token_limit` both state.
     *
     * **Zero switches vision off** without touching `ai.enabled` or any flag —
     * every vision call then refuses `too_long` before a vendor is reached,
     * which is a per-capability incident control the kill switch is too blunt
     * to give.
     */
    default: 8,
    scope: 'plan',
    source: 'Feature map §33 ("vision"), §2 ("Photo ranking model") — ADR-098 working default',
    description:
      'Most images any one vision call may carry. Over it refuses rather than truncating, because the prompt names the images it was promised. Zero refuses every vision call.',
  }),
  define({
    key: 'ai.timeout_ms',
    schema: z.int().min(1_000).max(600_000),
    /*
     * Sixty seconds. Long, and it has to be: a frontier model answering a long
     * prompt takes tens of seconds, and a timeout below that turns a working
     * feature into an intermittent one.
     *
     * It is also why `AiService.run` is unsuitable for a synchronous HTTP
     * handler without a shorter caller-side bound — an API replica holding a
     * request open for a minute is a replica not serving anything else. P84a
     * gave `run()` that bound (`AiRunOptions.timeoutMs`, which may lower this
     * and never raise it) and decided against a queue: its three callers are
     * all somebody waiting on a form. PRD §12 q112.
     */
    default: 60_000,
    scope: 'global',
    source: 'P27 prompt (provider abstraction) — no documented number; ADR-034 working default',
    description: 'How long any single provider call may take before it is abandoned.',
  }),
  define({
    key: 'ai.default_daily_limit',
    schema: z.int().positive().max(100_000).nullable(),
    /*
     * `null` — no per-prompt daily ceiling unless a prompt row states one.
     *
     * The entitlement matrix is where an allowance belongs (`ai.assistant`,
     * `event.ai_generate` are `can()` keys), and a second platform-wide number
     * here would silently cap a plan somebody sold. A prompt that wants a rate
     * limit of its own sets `ai_prompts.daily_limit`.
     */
    default: null,
    scope: 'plan',
    source:
      'Feature map §33 ("token & daily limits") — the per-prompt column is the mechanism; this is the fallback, off by default',
    description:
      'Calls per account per day for a prompt that states no `daily_limit` of its own. Null means only can() bounds it.',
  }),
  define({
    key: 'ai.usage_retention_days',
    schema: z.int().min(0).max(3_650),
    /*
     * How long an `ai_usage_daily` row is kept. Two years: long enough for a
     * year-on-year cost comparison, short enough that a per-account usage
     * history is not indefinite.
     *
     * `0` disables the sweep and keeps rows for ever, which is a legitimate
     * choice for a deployment whose finance team wants the whole history — and
     * is why this is a number rather than a boolean.
     */
    default: 730,
    scope: 'region',
    source:
      'Feature map §33 ("Usage/cost/errors/logs") — no period stated; ADR-034 working default',
    description:
      'How long per-account AI usage aggregates are kept before the nightly sweep removes them.',
  }),
] as const;

const moderationAndWeightKeys = [
  define({
    key: 'moderation.thresholds',
    schema: ModerationThresholdsSchema,
    /*
     * No default: a detector threshold is a safety decision, and P85a's
     * detectors are what it keys on (`MEDIA_DETECTORS`).
     *
     * P85a gave the key its first reader and left its shape alone. Widening it
     * into a banded object would have been the tidier design, but the key has
     * been editable on AI ▸ Safety Models since P84d, so a long-lived
     * deployment may already hold a row written as a flat map — and P75's
     * lesson is that every test database is fresh, so only staging would ever
     * have shown the break. The second band is a second key instead.
     */
    scope: 'global',
    source: 'Feature map §38 ("moderation thresholds"); PRD TS-3, MED-1 — no documented value',
    description:
      'Confidence at or above which each moderation detector holds an item for a human, keyed by detector. Nothing is ever auto-rejected.',
  }),
  define({
    key: 'moderation.blur_thresholds',
    schema: ModerationThresholdsSchema,
    /*
     * No default, for `moderation.thresholds`' reason and one more: this is the
     * Private Detector, and the number at which a platform starts hiding
     * people's photographs from each other is exactly the kind of decision
     * CLAUDE.md forbids shipping as code.
     *
     * Independent of `moderation.thresholds` rather than derived from it,
     * because the two answer different questions — "should somebody look at
     * this?" and "should a viewer choose before seeing it?" — and a deployment
     * may reasonably want either without the other.
     */
    scope: 'global',
    source:
      'Feature map §17 row 4 ("Private Detector (nudity blur w/ view-anyway/delete/block/report)"), §31 row 4; PRD MED-1, TS-3 — no documented value',
    description:
      'Confidence at or above which each detector marks an item sensitive, so it is shown blurred until the viewer asks to see it.',
  }),
  define({
    key: 'moderation.media_prompt_key',
    schema: AiPromptKeySchema,
    default: 'moderation.media_vision',
    scope: 'global',
    source: 'Feature map §17 row 4, §33 ("Vision/OCR models, thresholds") — P85a, ADR-099',
    description:
      'The `ai_prompts` vision key the media detectors run. Ships **unregistered**, so no model is asked until somebody writes the prompt in AI ▸ Models/Prompts. It must answer `{"scores": {"<detector>": 0..1}, "labels": [...]}`.',
  }),
  define({
    key: 'moderation.media_timeout_ms',
    schema: z.int().min(250).max(30_000),
    default: 5_000,
    scope: 'global',
    source: 'ADR-099 working default — P85a',
    description:
      'How long an upload waits for the detectors before the item is held pending instead. Somebody is watching a progress bar, so this is far below `ai.timeout_ms`.',
  }),
  define({
    key: 'moderation.media_vision_image',
    schema: z
      .object({
        maxWidth: z.int().min(64).max(4_096),
        maxBytes: z.int().min(10_000).max(20_000_000),
      })
      .strict(),
    default: { maxWidth: 1_024, maxBytes: 4_000_000 },
    scope: 'global',
    source: 'ADR-098 (`profile.photo_insights_*` precedent), ADR-099 — P85a working defaults',
    description:
      'Which derived variant the detectors are shown. A vision call is billed per pixel, and the original is never sent — it still carries the EXIF the pipeline strips on re-encode.',
  }),
  define({
    key: 'moderation.media_review_required',
    schema: z.boolean(),
    default: false,
    scope: 'global',
    source:
      'Feature map §17 ("Moderation queue"), §38 — ADR-024. Unlike `moderation.thresholds` this is a *posture*, not a threshold, so it has a default: P17 ships with no detectors, and holding every photo for a human would make the product unusable rather than safe.',
    description:
      'When true, every uploaded media item stays `pending` for the moderation queue whatever the automated pipeline concluded. The switch a deployment throws when it wants humans in front of everything.',
  }),
  define({
    key: 'moderation.prohibited_terms',
    schema: z.array(z.string().trim().toLowerCase().min(2).max(120)).max(10_000),
    /*
     * P42 · feature map §10 ("approval workflow … flagged keywords"), §31 row 5.
     *
     * **Empty, and empty is not a missing decision.** `PolicyScanService` has
     * said since P25 that `prohibited_term` is the one finding kind it does not
     * produce, because "a wordlist is a *policy* document that differs by
     * jurisdiction, brand and language — seeding one would be shipping a
     * product decision as code". That argument is about the *contents* of the
     * list, not about whether the mechanism exists; so the mechanism ships and
     * the list starts empty, exactly as `product.url_policy`'s `blockedHosts`
     * and `business.highlight_keys` do. A key with no default would instead
     * make `ConfigStore` refuse to serve it and take the whole policy scan down
     * with it, which is the opposite of what an advisory feature should do.
     *
     * Scoped at `brand` rather than `global` because that is the finest level
     * the difference is real at: one deployment's list is not another's.
     *
     * Matched case-insensitively on a word boundary by the scan, so a term is
     * written here as a word rather than as a pattern.
     */
    default: [],
    scope: 'brand',
    source:
      'Feature map §10 ("approval workflow … flagged keywords"), §31 row 5 ("queues with policy scan"); the list itself is an administrator’s — ADR-050',
    description:
      'Words that make the policy scan raise a `prohibited_term` finding on a group or business submission. Advisory: a finding annotates a queue item, it never refuses one.',
  }),
  define({
    key: 'ranking.weights',
    schema: SearchRankingWeightsSchema,
    /*
     * P83c · `SRCH-4`. **No default, and the six terms are now typed.**
     *
     * P21 catalogued this as `z.record(string, number)` — a placeholder that
     * would have accepted `{ engagemnt: 3 }` and weighed nothing. The terms are
     * feature map §5's list; `search-ranking.ts` says why there are six rather
     * than seven (`engagement` has no signal in any document the indexer
     * writes, and a lever that does nothing is worse than a missing one —
     * PRD §12 q572).
     *
     * The key stays without a default because no document states a number, and
     * the comparison that matters is with `feed.masonry_weights`, which *does*
     * ship one: `HOME-1` fixes the masonry's shipped ordering in words
     * ("featured → random across businesses"), so a default there is a
     * requirement read literally. `SRCH-1` fixes nothing of the kind — it names
     * the sorts a caller may ask for and says nothing about what relevance
     * means — so any number here would be an invented ranking. With no row, no
     * `function_score` is built at all and a search scores exactly as it did
     * before P83c.
     *
     * `region`-scoped, and for `feed.masonry_weights`' reason rather than a new
     * one: a market with fifty listings wants proximity and recency to count
     * for far less than one with fifty thousand, and that is a judgement per
     * market rather than per platform. `/admin/search/settings` writes it at
     * global, which is the fallback every region inherits; a region override is
     * `/admin/config`.
     */
    scope: 'region',
    source:
      'Feature map §5 ("ranking … weights (location, interest, date, popularity, engagement, quality, sponsorship)"), §38; PRD SRCH-4 — no documented value (PRD §12 q571)',
    description:
      'How much each ranking term counts. A result’s score is its relevance multiplied by `1 + Σ weight × term`, each term normalised to 0–1 first, so only the ratios between these numbers affect the order. Unset: results are ranked by relevance alone, which is what search did before SRCH-4.',
  }),
  define({
    key: 'ranking.scales',
    schema: SearchRankingScalesSchema,
    /*
     * P83c · `SRCH-4`. Working defaults, where the weights above have none, and
     * the split is `feed.freshness_half_life_hours`': a scale says *what counts
     * as a full mark* and a weight says how much the mark is worth, so while
     * every weight is zero — which is every deployment until an operator writes
     * `ranking.weights` — no value here can change a single result. They are
     * catalogued and inert until somebody turns a weight up.
     *
     * `region`-scoped for the same reason the weights are, and fifty kilometres
     * is deliberately the same number as `feed.proximity_radius_km`: it is the
     * same judgement about the same markets, and two different answers to "how
     * far is nearby" would be two answers to one question.
     */
    default: DEFAULT_SEARCH_RANKING_SCALES,
    scope: 'region',
    source:
      'Feature map §5 (the "location", "date" and "popularity" ranking terms); PDD §11 — ADR-093 working defaults',
    description:
      'What counts as a full mark for the three ranking terms that have a unit: the distance, the age and the review or member count at which each has halved. Inert while its term’s weight is zero.',
  }),
  define({
    key: 'recommendation.weights',
    schema: RecommendationWeightsSchema,
    /*
     * P83e · `SRCH-4`. **No default, and the six terms are now typed** — the
     * same move P83c made on `ranking.weights`, one key later and for the same
     * two reasons.
     *
     * The P21 placeholder was `z.record(z.string(), z.number())`, which accepts
     * `{ engagemnt: 3 }` and weighs nothing. The schema is now
     * `SearchRankingWeightsSchema` itself, not a copy of its fields: feature
     * map §5 row 6 gives one list of terms for "Ranking/recommendation models &
     * weights" and §38 lists the three weight keys side by side, so a second
     * vocabulary would be an administrator learning two names for one idea —
     * and `engagement` has to be refused in both places for one reason (q572).
     *
     * **No default**, for `ranking.weights`' argument (q571) and q79's rule:
     * `feed.masonry_weights` is the one weight key that may ship numbers,
     * because `HOME-1` states the masonry's shipped ordering in full. Nothing
     * states a discovery shelf's. With no row, a shelf is its pool in a stable
     * per-region daily shuffle — what its name promises and nothing more.
     *
     * **`region`-scoped**, where the P21 placeholder said `global`. A market
     * with fifty listings wants proximity and recency to count for far less
     * than one with fifty thousand, which is exactly why `ranking.weights` and
     * `ranking.scales` are region-scoped — and the pools these weights order
     * are measured against `ranking.scales`, so a global weight over a regional
     * scale would be half a judgement.
     */
    scope: 'region',
    source:
      'Feature map §5 row 6 ("Ranking/recommendation models & weights"), §38 ("ranking/recommendation/ad weights"); PRD SRCH-4 — no documented value (PRD §12 q574)',
    description:
      'How much each term counts when ordering a discovery shelf — the same six terms as `ranking.weights`, each normalised to 0–1 first, so only the ratios between these numbers affect the order. Unset: each shelf is its own pool in a stable daily shuffle.',
  }),
  define({
    key: 'recommendation.related',
    schema: RecommendationRelatedSettingsSchema,
    /*
     * P83e · `SRCH-4`. The bounds the nightly "People also search for" build
     * runs under — and every field is an **operational bound** rather than an
     * ordering, which is why this ships working values beside a weights key
     * that ships none. `search.hybrid`'s `knnK` and `paginationDepth` are the
     * precedent, and `ranking.scales`' argument is the same one: a bound cannot
     * invent an order.
     *
     * `enabled: true` with an empty table is a correct shipped state. The
     * relation is built from public aggregates by a job in the `indexer`
     * deployable, so the route answers no related phrases until it has run
     * once — which is a directory that has not been asked enough questions yet,
     * not a broken feature.
     */
    default: DEFAULT_RECOMMENDATION_RELATED_SETTINGS,
    scope: 'global',
    source:
      'Feature map §5 row 6 ("People also search for"); PDD §11 — ADR-094 working defaults (PRD §12 q574)',
    description:
      'The nightly build of related search phrases: how many published phrases it considers, how many documents it compares per phrase, the smallest overlap that counts as related, and how many related phrases are kept for each one.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P79 · `ADS-1`, `ADS-2` — advertising (feature map §26, §39; ADR-087)
 *
 * Three postures, and each key says which it is:
 *
 * - **no default** where the value is a commercial or ranking decision no
 *   document states — the auction's weights and prior (`ads.weights`, P21's
 *   entry, now typed) and the self-serve budget bounds (`ads.budget_limits`).
 *   An auction nobody has weighted serves nothing; a campaign cannot be
 *   submitted where nobody has said what a day's budget may be (q500, q506);
 * - **closed** where the default is "nobody decided to sell this": every
 *   placement in `ads.inventory` ships disabled with no slots (q504);
 * - **working defaults** for the operational rules, each erring toward the
 *   advertiser — an invalid-click rule that fires too often costs JEIGER an
 *   unbilled click, never costs a business a charge it did not owe (q509).
 * ---------------------------------------------------------------------------
 */
const adsKeys = [
  define({
    key: 'ads.weights',
    schema: AdWeightsSchema,
    scope: 'global',
    source:
      'Feature map §38 ("ad weights"), §39 ("bid × quality × relevance"); PDD §13 — no documented value (PRD §12 q500)',
    description:
      'The auction’s relevance weights (keyword, category, geo, interest) and the click-through prior a CPC bid is valued with. Unset: no auction ads are served.',
  }),
  define({
    key: 'ads.inventory',
    schema: AdInventorySchema,
    default: CLOSED_AD_INVENTORY,
    scope: 'region',
    source:
      'Feature map §26 ("ad inventory manager", "impression/click limits"), §39 ("placement inventory") — closed until opened (PRD §12 q504)',
    description:
      'Per placement: whether it sells, how many sponsored units one response may carry, a per-viewer daily frequency cap, and which bid models it takes.',
  }),
  define({
    key: 'ads.budget_limits',
    schema: AdBudgetLimitsSchema,
    scope: 'region',
    source:
      'Feature map §26 ("budget limits"), §39 ("self-service from a low daily minimum") — no documented value (PRD §12 q506)',
    description:
      'The currency campaigns in this region are priced in, and the smallest and largest daily budget a self-serve campaign may set. Unset: campaigns cannot be submitted.',
  }),
  define({
    key: 'ads.invalid_click_rules',
    schema: InvalidClickRulesSchema,
    /*
     * A served unit is clickable for an hour; a click inside half a second of
     * the page arriving is not a person; three clicks by one viewer on one
     * campaign in a day and twenty from one network in an hour are the points
     * past which JEIGER stops charging. Each errs toward not billing.
     */
    default: {
      clickWindowMinutes: 60,
      minMsAfterServe: 500,
      maxClicksPerViewerPerCampaignPerDay: 3,
      maxClicksPerIpPerHour: 20,
    },
    scope: 'global',
    source:
      'PDD §13 ("invalid-click filtering by device/IP heuristics") — ADR-087 working default (PRD §12 q509)',
    description:
      'When a click is not billed: outside the click window, sooner than the minimum after serving, or past the per-viewer and per-network limits.',
  }),
  define({
    key: 'ads.attribution_window_hours',
    schema: z
      .int()
      .min(1)
      .max(24 * 30),
    default: 24,
    scope: 'global',
    source:
      'Feature map §26 ("click/lead/… conversion reports"), §40 ("Attribution") — ADR-087 working default (PRD §12 q511)',
    description:
      'How long after a valid click a lead (a message to the business) or a conversion (an RSVP to the promoted event) is credited to the campaign.',
  }),
  define({
    key: 'ads.offline_attribution',
    schema: AdsOfflineAttributionRulesSchema,
    /*
     * P101d. Working defaults, none stated anywhere (PRD §12 q983): three days
     * for a store's batch upload to arrive after the window, two keys so a
     * rotation overlaps, and thirty seconds of ringing — a carrier's usual
     * no-answer time.
     */
    default: DEFAULT_OFFLINE_ATTRIBUTION_RULES,
    scope: 'global',
    source:
      'Feature map §26 row 4 ("Conversion API, Store Visits, call tracking") — TASK-101d working default (PRD §12 q983)',
    description:
      'Offline attribution: how long after the attribution window a conversion may still be reported, how many conversion keys an organization may hold, and how long a tracked call rings the location.',
  }),
  define({
    key: 'ads.audiences',
    schema: AdsAudienceRulesSchema,
    /*
     * P101g. Working defaults, none stated anywhere (PRD §12 q995): fifty
     * audiences an organization, thirty days of retargeting (the longest a
     * Redis list is kept), five variants a campaign rotates.
     */
    default: DEFAULT_AD_AUDIENCE_RULES,
    scope: 'global',
    source:
      'Feature map §26 row 4 ("Audiences, retargeting, co-branded, dynamic content ads") — TASK-101g working default (PRD §12 q995)',
    description:
      'Enterprise audiences and creatives: how many audiences an organization may keep, how many days retargeting remembers a viewer, and how many creative variants a campaign may rotate.',
  }),
  define({
    key: 'ads.email.frequency_cap',
    schema: EmailAdFrequencyCapSchema,
    // P106e. No document states either number, so an unset cap fills no email (PRD §12 q1124).
    scope: 'region',
    source:
      'Feature map §39 ("Email & newsletter advertising": "frequency caps") — no default; unset fills nothing (PRD §12 q1124)',
    description:
      'The most email ad units one person receives in a rolling window of days. Unset: no email carries an ad.',
  }),
  define({
    key: 'ads.auction_pricing',
    schema: AdAuctionPricingSchema,
    default: 'first',
    scope: 'global',
    source:
      'Feature map §39 ("Ad auction & CPC engine"); PRD §12 q508, q1515 — first price is the rule since P79, second price is the owner’s to switch on',
    description:
      'What an auction winner pays: its own bid (first), or the least that still beats the bidder ranked below it, never under the fee row’s minimum nor over the bid (second).',
  }),
  define({
    key: 'ads.restricted_category_ids',
    schema: AdRestrictedCategoriesSchema,
    default: [],
    scope: 'global',
    source:
      'Feature map §26 ("moderation"); PRD §12 q1515 — no document names a restricted trade, so the list ships empty and is the owner’s to fill',
    description:
      'Categories whose listings may not advertise: a campaign is refused at submission when what it promotes is filed under one of them or under anything below it. Empty: none.',
  }),
  define({
    key: 'ads.card_retry_days',
    schema: AdCardRetryDaysSchema,
    default: [],
    scope: 'global',
    source:
      'PRD §12 q516 ("no automatic re-charge of a declined card") — empty keeps that rule; the days are the owner’s to set (q1515)',
    description:
      'Days after each declined advertising charge on which the daily run tries the saved card again, in order. Empty: never; the billing member pays the invoice by hand.',
  }),
  define({
    key: 'ads.review_mode',
    schema: AdReviewModeSchema,
    default: 'manual',
    scope: 'global',
    source:
      'Feature map §26 ("moderation"), "Promotion products, approval" — ADR-087 working default (PRD §12 q510)',
    description:
      'Whether a submitted campaign or paid promotion waits for an administrator (manual) or goes live on submission (auto).',
  }),
  define({
    key: 'ads.billing_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Daily, after every campaign zone's midnight has passed for the day being billed.
    default: '30 14 * * *',
    scope: 'global',
    source: 'ADR-087 working default (PRD §12 q501)',
    description:
      'When each advertiser’s completed days of auction spend are invoiced and charged (UTC).',
  }),
  define({
    key: 'ads.flush_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    default: '* * * * *',
    scope: 'global',
    source: 'ADR-087 working default',
    description:
      'How often the Redis pacing counters are copied into the daily statistics the reports and invoices read (UTC).',
  }),
  define({
    key: 'ads.cache_seconds',
    schema: z.int().min(1).max(600),
    default: 30,
    scope: 'global',
    source:
      'PDD §13 ("computed at query time from cached campaign state") — ADR-087 working default',
    description:
      'How long the auction’s cached campaign state lives. A pause or a suspension reaches serving within this many seconds.',
  }),
  define({
    key: 'ads.organizer_boosts_max',
    schema: z.int().min(1).max(100),
    /*
     * P87a. An anti-spam bound rather than a commercial number, which is why it
     * ships with a value where `ads.weights` and `ads.budget_limits` do not: it
     * decides nothing about price, ranking or eligibility, only how many
     * campaigns one person may have in flight at once. Three is the smallest
     * number that lets an organizer run a series' next few dates without
     * letting one account fill a placement — and `selectAdWinners` already
     * refuses a second slot to one advertiser in one response, so this is about
     * the queue, not the rail.
     */
    default: 3,
    scope: 'region',
    source:
      'Feature map §11 ("Promotion product, **limits**, approval, featured override") — ADR-106 working default',
    description:
      'How many Event Boosts one organizer may have awaiting payment, in review or running at once.',
  }),
  define({
    key: 'ads.upgrade_prompt_hours',
    schema: z
      .int()
      .min(1)
      .max(24 * 30),
    /*
     * TASK-092g. An attribution window, not a commercial number: it decides
     * which serve an upgrade is credited to, never whether anybody may buy or
     * what they pay. 24 hours restates `ads.attribution_window_hours`, the
     * window P79 already credits a click's lead in (PRD §12 q818).
     */
    default: 24,
    scope: 'global',
    source:
      'Feature map §39 ("Pay-to-remove-ads conversion … conversion analytics") — TASK-092g working default (PRD §12 q818)',
    description:
      'How long after a "remove ads" prompt is served a checkout carrying it is credited to that serve.',
  }),
  define({
    key: 'support.response_sla_hours',
    schema: SupportSlaSchema,
    /*
     * TASK-092g · feature map §39 names a "priority queue SLA" and states no
     * hours. A promise to a customer is not a number to invent, so neither tier
     * has one until an operator writes it: requests are still ordered priority
     * first, and carry no deadline (PRD §12 q820).
     */
    default: { priority: null, standard: null },
    scope: 'region',
    source:
      'Feature map §39 ("support-tier routing (priority queue SLA)") — no documented value (PRD §12 q820)',
    description:
      'Hours to a first answer for a support request, per tier. Unset: the queue is ordered but promises no deadline.',
  }),
  define({
    key: 'support.open_requests_max',
    schema: z.int().min(1).max(100),
    /*
     * TASK-092g. An anti-spam bound rather than a commercial number, which is
     * why it ships with a value (the `ads.organizer_boosts_max` argument): it
     * decides nothing about who is answered first, only how many requests one
     * account may hold open at once — a queue, not a chat.
     */
    default: 5,
    scope: 'global',
    source: 'Feature map §39 ("support-tier routing") — TASK-092g working default (PRD §12 q821)',
    description: 'How many support requests one account may have open at once.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P80 · `SVC-1` — Request a Quote, leads, metrics, appointments (ADR-088)
 * ---------------------------------------------------------------------------
 */

const servicesKeys = [
  define({
    key: 'services.lead_rules',
    schema: ServiceLeadRulesSchema,
    default: DEFAULT_SERVICE_LEAD_RULES,
    scope: 'region',
    source:
      'Feature map §21 ("Matching & lead-distribution rules", "Nearby Jobs") — ADR-088 working default (PRD §12 q520)',
    description:
      'How many businesses one project may be sent to, how far Nearby Jobs reaches and how many leads it may add, how long a sent project stays open, and how many projects one account may hold and send a day.',
  }),
  define({
    key: 'services.lead_credit_rules',
    schema: ServiceLeadCreditRulesSchema,
    scope: 'region',
    source:
      'PRD §12 q1516 — no documented value (Yelp’s terms say 15 days, Google re-assesses over 30, Angi allows 45)',
    description:
      'How many days after a sponsored lead is delivered its business may ask for the click back as ad credit. Unset: nothing may be asked for.',
  }),
  define({
    key: 'services.metrics_rules',
    schema: ServiceMetricsRulesSchema,
    default: DEFAULT_SERVICE_METRICS_RULES,
    scope: 'global',
    source:
      'Feature map §21 ("Response time/rate/quality metrics … Calculation") — ADR-088 working default (PRD §12 q523)',
    description:
      'The trailing window response time and rate are measured over, the grace period before an unanswered lead counts as unanswered, and the fewest counted leads before any figure is shown.',
  }),
  define({
    key: 'services.guarantee_rules',
    schema: ServiceGuaranteeRulesSchema,
    scope: 'region',
    source:
      'Feature map §21 ("Guaranteed program", "guarantee rules") — no documented value (PRD §12 q524)',
    description:
      'What a business must meet to be Guaranteed: the fewest counted leads, the lowest response rate and the slowest median response. Unset: nobody qualifies.',
  }),
  define({
    key: 'services.appointment_rules',
    schema: AppointmentRulesSchema,
    default: DEFAULT_APPOINTMENT_RULES,
    scope: 'region',
    source:
      'Feature map §21 ("Appointment scheduling / booking") — ADR-088 working default (PRD §12 q527)',
    description:
      'The soonest an appointment may start after it is requested, and the furthest ahead one may be requested.',
  }),
  define({
    key: 'services.suggest_prompt_key',
    schema: z.string().trim().min(1).max(120),
    default: 'services.suggest',
    scope: 'global',
    source:
      'Feature map §21 ("AI photo recognition & service suggestion", "classifier"); P71 prompt-key pattern',
    description:
      'The `ai_prompts` key the service suggestion runs; must answer {"suggestions":[{"categoryId","confidence"}]}. With no such prompt, suggestions come from category names and synonyms.',
  }),
  define({
    key: 'services.suggest_timeout_ms',
    schema: z.int().min(100).max(30_000),
    default: 2000,
    scope: 'global',
    source:
      'Feature map §21 (service suggestion); P71 ("a synchronous caller bounds the wait itself")',
    description:
      'How long the suggestion waits for the model before answering from the taxonomy instead.',
  }),
  /*
   * P84b · `AI-1`, `INB-1` — the lead summary (ADR-097).
   *
   * Feature map §24 lists "AI lead summary" in the unified inbox and gives the
   * Super Admin "AI model" as its only control. It is written into
   * `conversations.ai_summary`, a column P24 created for this and left empty.
   */
  define({
    key: 'services.lead_summary_prompt_key',
    schema: AiPromptKeySchema,
    default: 'services.lead_summary',
    scope: 'global',
    source: 'Feature map §24 ("AI lead summary", "AI model"); PRD INB-1; P71 prompt-key pattern',
    description:
      'The `ai_prompts` key that summarises a quote request for the business inbox; must answer {"summary":"…"}. With no such prompt, a lead thread has no summary and the inbox renders without one.',
  }),
  define({
    key: 'services.lead_summary_timeout_ms',
    schema: z.int().min(100).max(120_000),
    // A worker's bound, like the business digest's, and for the same reason:
    // nobody is waiting on it. A lead thread gains its summary moments after
    // it opens, or on the next delivery attempt.
    default: 20_000,
    scope: 'global',
    source: 'Feature map §24 ("AI model") — no number documented; ADR-097 working default',
    description: 'How long one lead-summary job waits for the model before it gives up.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Restaurant Suite (`RST-1`) — feature map §22, §38 (P81 · TASK-081)
 * ---------------------------------------------------------------------------
 *
 * Beside the four P07 rows (`reservation.interval_minutes`,
 * `reservation.max_party_size`, `waitlist.max_parties`,
 * `waitlist.claim_window_minutes`). No document states any of these numbers;
 * each is an ADR-089 working default recorded in PRD §12. A business's own
 * party sizes, durations and cancellation policy are its settings, not rows.
 */
const restaurantKeys = [
  define({
    key: 'reservation.booking_rules',
    schema: ReservationBookingRulesSchema,
    default: DEFAULT_RESERVATION_BOOKING_RULES,
    scope: 'region',
    source:
      'Feature map §22 ("availability", "holds"), §38 — ADR-089 working default (PRD §12 q532)',
    description:
      'The soonest and furthest ahead a table may be booked (a business may narrow both), and how many unconfirmed holds and upcoming reservations one account may have.',
  }),
  define({
    key: 'reservation.hold_minutes',
    schema: z.int().min(1).max(60),
    default: 5,
    scope: 'global',
    source: 'Feature map §22 ("holds"); PRD RST-1 — ADR-089 working default (PRD §12 q532)',
    description:
      'How long a table is held for a guest filling in their details before it is released.',
  }),
  define({
    key: 'reservation.reminder_offsets_minutes',
    schema: z
      .array(
        z
          .int()
          .min(5)
          .max(60 * 24 * 7),
      )
      .max(4),
    default: [1440, 120],
    scope: 'global',
    source:
      'Feature map §22 ("reminders"), §32; PRD RST-1 — ADR-089 working default (PRD §12 q533)',
    description:
      'Minutes before a reservation its guest is reminded; one reminder per offset. Empty sends none.',
  }),
  define({
    key: 'voucher.rules',
    schema: VoucherRulesSchema,
    // No default: the limits on what a merchant may sell are the owner's, and
    // until they are set no offer can be written and no voucher sold.
    scope: 'region',
    source: 'PRD PAY-4; §12 q1517; TASK-338',
    description:
      'The limits on merchant vouchers (deals and gift certificates): the most one may be worth, the largest discount, and how soon and how late a deal’s promotional value may end. `refundRequestDays` is for how many days after buying a buyer may ask for a refund of unspent paid value, which an administrator then decides; without it buyers cannot ask. Unset, vouchers are closed.',
  }),
  define({
    key: 'inbox.reply_draft_prompt_key',
    schema: AiPromptKeySchema,
    default: 'inbox.reply_draft',
    scope: 'global',
    source: 'PRD INB-2, AI-1; TASK-333; P71 prompt-key pattern',
    description:
      'The `ai_prompts` key that drafts a business reply to a customer thread from {{title}} and {{conversation}} (a JSON list of {from, text}). With no such prompt, no draft is offered. A draft is never sent: it fills the reply box for a person to send.',
  }),
  define({
    key: 'review.reply_draft_prompt_key',
    schema: AiPromptKeySchema,
    default: 'review.reply_draft',
    scope: 'global',
    source: 'PRD INB-2, AI-1; TASK-333; P71 prompt-key pattern',
    description:
      'The `ai_prompts` key that drafts an owner reply to a review from {{rating}} and {{review}}. With no such prompt, no draft is offered. A draft is never posted: it fills the reply box for a person to post.',
  }),
  define({
    key: 'inbox.reply_draft_timeout_ms',
    schema: z.int().min(100).max(60_000),
    // A person is waiting on a form, so shorter than a worker's bound.
    default: 15_000,
    scope: 'global',
    source: 'PRD INB-2; TASK-333 working default',
    description:
      'How long a reply draft waits for the model before it answers that none is available.',
  }),
  define({
    key: 'inbox.automation_sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Every ten minutes: a follow-up is set in hours, so ten minutes late is
    // on time, and a sweep that finds nothing due is one indexed read.
    default: '*/10 * * * *',
    scope: 'global',
    source: 'PRD INB-2; TASK-332 working default',
    description:
      'When the inbox automation sweep runs (UTC): it sends the follow-ups that have fallen due and stops the ones a reply, an opt-out or a closed thread ended.',
  }),
  define({
    key: 'inbox.automation_rules',
    schema: InboxAutomationRulesSchema,
    // No default (PRD §12 q1520, "Still open: sequence limits"): how many
    // automatic messages a business may send a customer, and how soon, is the
    // platform's decision about people's inboxes. Unset, inbox automation is
    // closed: nothing can be saved and nothing is sent.
    // Global: the inbox module knows a thread's business by id, not where it is.
    scope: 'global',
    source: 'PRD INB-2, §12 q1520; TASK-332',
    description:
      'The limits on a business’s inbox automation: saved replies, follow-ups per sequence, how soon and how late a follow-up may be sent, and the longest automatic message. Unset, the feature is closed.',
  }),
  define({
    key: 'reservation.fee_charge_rules',
    schema: ReservationFeeRulesSchema,
    // No default (PRD §12 q1518): how long a venue has to charge a guest is a
    // number that decides against a person, and no document states it. Unset,
    // no no-show or late-cancellation fee can be charged or waived.
    scope: 'region',
    source: 'PRD RST-8, §12 q1518 ("inside a configured number of days"); TASK-330',
    description:
      'How many days after a no-show or a late cancellation a venue may still charge or waive the fee its policy fixed. Unset, no fee can be decided.',
  }),
  define({
    key: 'reservation.no_show_grace_minutes',
    schema: z.int().min(0).max(240),
    default: 15,
    scope: 'global',
    source:
      'Feature map §22 ("no-show tracking"); PRD RST-1 — ADR-089 working default (PRD §12 q534)',
    description:
      'How long after the start a booking may be marked a no-show — by the host, or by a Guest Manager’s auto-remove, which is never sooner.',
  }),
  define({
    key: 'guest_manager.course_statuses',
    schema: z
      .array(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u))
      .max(12)
      .refine((keys) => new Set(keys).size === keys.length, {
        message: 'A course is listed twice.',
      }),
    default: ['ordered', 'starters', 'mains', 'dessert', 'check', 'paid'],
    scope: 'global',
    source: 'Feature map §22 ("course status"); PRD RST-2 — ADR-130 working default (PRD §12 q866)',
    description:
      'The courses a seated table moves through, in order. Empty: the floor tracks no course.',
  }),
  define({
    key: 'guest_manager.texting',
    schema: GuestTextingRulesSchema,
    default: DEFAULT_GUEST_TEXTING_RULES,
    scope: 'global',
    source:
      'Feature map §22 ("two-way texting"); PRD RST-2 — ADR-131 working default (PRD §12 q869)',
    description:
      'Two-way texting from the Guest Manager: how long after a booking, party or to-go order closes it may still be texted, how long a reply is threaded onto the last text sent to its number, and how many texts one business may send a day.',
  }),
  define({
    key: 'guest_manager.pos_providers',
    schema: z.array(PosProviderKeySchema).min(1).max(10),
    default: [NO_POS_PROVIDER],
    scope: 'global',
    source:
      'Feature map §22 ("POS integrations", Super Admin column) — no POS documented; ADR-131 (PRD §12 q871)',
    description:
      'Which POS adapters a business may choose for its floor. `none` is the only one that ships; it tells no till anything.',
  }),
  define({
    key: 'kiosk.request_options',
    schema: z
      .array(GuestRequestKeySchema)
      .max(12)
      .refine((keys) => new Set(keys).size === keys.length, {
        message: 'A request is listed twice.',
      }),
    default: [
      'high_chair',
      'booster_seat',
      'wheelchair_access',
      'quiet_table',
      'outdoor_seating',
      'bar_seating',
    ],
    scope: 'global',
    source:
      'Feature map §22 row 4 ("requests") — no list documented; ADR-131 working default (PRD §12 q870)',
    description:
      'The requests a guest may tap at a kiosk. Keys, so the host reads them in their own language whatever the guest’s. Empty: the kiosk offers none.',
  }),
  define({
    key: 'kiosk.free_table_horizon_minutes',
    schema: z.int().min(0).max(240),
    default: 30,
    scope: 'global',
    source: 'Feature map §22 row 4 ("sync with host") — ADR-131 working default (PRD §12 q870)',
    description:
      'A free table the kiosk counts must not be set aside for a booking starting within this many minutes.',
  }),
  /*
   * P98a · `RST-3` (ADR-132). Menu Vision's three rows, in the
   * `profile.photo_insights_*` shape: a vision prompt that ships unregistered,
   * a bound, and which derived variant the model is shown — a larger one than
   * the detectors see, because small print is the whole of a menu.
   */
  define({
    key: 'menu.vision_prompt_key',
    schema: AiPromptKeySchema,
    default: 'restaurant.menu_vision',
    scope: 'global',
    source: 'Feature map §22 ("Menu Vision"), §33 — ADR-132 working default (PRD §12 q883)',
    description:
      'The `ai_prompts` key, of capability `vision`, that reads a photographed menu; must answer {"name":…,"sections":[{"name":…,"items":[{"name":…,"description":…,"price":"<as printed>","dietary":[…]}]}]} with `{{currency}}` and `{{dietary}}` offered. Ships unregistered.',
  }),
  define({
    key: 'menu.vision_timeout_ms',
    schema: z.int().min(100).max(30_000),
    default: 20_000,
    scope: 'global',
    source:
      'Feature map §22 ("Menu Vision") — `profile.photo_insights_timeout_ms` precedent; ADR-132',
    description: 'How long a Menu Vision import waits for the model before it is refused.',
  }),
  define({
    key: 'menu.vision_image',
    schema: z
      .object({
        maxWidth: z.int().min(256).max(4_096),
        maxBytes: z.int().min(10_000).max(20_000_000),
      })
      .strict(),
    default: { maxWidth: 2_048, maxBytes: 4_000_000 },
    scope: 'global',
    source: 'ADR-098, ADR-099 (`moderation.media_vision_image`) — ADR-132 working default',
    description:
      'Which derived variant of the menu photograph the model is shown. Never the original: it still carries the EXIF.',
  }),
  /*
   * P98a · `RST-3`. The ordering integration registry (§22's Super Admin
   * column): which adapters a business may link, and how long after an Order
   * tap a provider's order still counts as JEIGER's.
   */
  define({
    key: 'ordering.providers',
    schema: z
      .array(OrderingProviderKeySchema)
      .max(10)
      .refine((keys) => new Set(keys).size === keys.length, {
        message: 'A provider is listed twice.',
      }),
    default: [DIRECT_ORDERING_PROVIDER],
    scope: 'global',
    source:
      'Feature map §22 ("ordering integration registry"), §36 ("reservation & ordering providers") — no provider documented; ADR-132 (PRD §12 q883)',
    description:
      'Which ordering adapters a restaurant may link for delivery, takeout or catering. `direct` — its own ordering page — is the only one that ships, and it reports no orders, so it earns no commission. Empty: no Order button anywhere.',
  }),
  define({
    key: 'ordering.attribution_window_hours',
    schema: z.int().min(1).max(720),
    default: 24,
    scope: 'global',
    source:
      'Feature map §39 ("attribution (originating surface)") — no window documented; ADR-132 working default (PRD §12 q884)',
    description:
      'How long after an Order tap a provider-reported order is still credited to JEIGER, and so earns `commission_ordering`.',
  }),
  define({
    key: 'reservation.partner_providers',
    schema: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u)).max(10),
    default: [],
    scope: 'global',
    source:
      'Feature map §22 ("partner APIs", "Google/Apple Maps/social booking"), §36 ("reservation & ordering providers") — no partner documented (PRD §12 q538)',
    description:
      'Which reservation partner adapters receive booking changes. Empty: none — no partner adapter ships yet.',
  }),
  define({
    key: 'reservation.sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Every ten minutes. A hold past its expiry holds nothing whatever this
    // says — every count reads `hold_expires_at > now()` — so the sweep only
    // makes the status column say so.
    default: '*/10 * * * *',
    scope: 'global',
    source: 'ADR-089; mirrors gift.expiry_sweep_cron',
    description: 'When lapsed reservation holds are marked expired (UTC cron). Bookkeeping only.',
  }),
  define({
    key: 'waitlist.status_link_hours',
    schema: z.int().min(1).max(72),
    default: 12,
    scope: 'global',
    source:
      'Feature map §22 ("live status"); ADR-054 token recipe — ADR-089 working default (PRD §12 q540)',
    description:
      'How long a waitlist party’s status link works after it joined — for a party with no account.',
  }),
  define({
    key: 'waitlist.estimate_rules',
    schema: WaitEstimateRulesSchema,
    default: DEFAULT_WAIT_ESTIMATE_RULES,
    scope: 'global',
    source:
      'Feature map §22 ("AI estimated wait", "AI wait model") — ADR-089 working default (PRD §12 q539)',
    description:
      'The fallback wait estimate: the pace assumed with too little history, how far back seatings are measured, how many are needed, and the longest estimate given.',
  }),
  define({
    key: 'waitlist.estimate_prompt_key',
    schema: z.string().trim().min(1).max(120),
    default: 'restaurant.wait_estimate',
    scope: 'global',
    source: 'Feature map §22 ("AI wait model"); P71 prompt-key pattern',
    description:
      'The `ai_prompts` key the wait estimate runs; must answer {"minutes": n}. With no such prompt, the estimate is the heuristic.',
  }),
  define({
    key: 'waitlist.estimate_timeout_ms',
    schema: z.int().min(100).max(30_000),
    default: 1500,
    scope: 'global',
    source:
      'Feature map §22 (AI wait estimate); P71 ("a synchronous caller bounds the wait itself")',
    description: 'How long joining waits for the model before quoting the heuristic instead.',
  }),

  /*
   * -------------------------------------------------------------------------
   * The guest experience survey (`REV-3`) — feature map §16 row 8 (P85d, ADR-102)
   * -------------------------------------------------------------------------
   *
   * §16's Super Admin column is "Survey templates, question library, model
   * settings", and its Business column is "View dashboard" — so the questions
   * are **here**, resolved through the config ladder, and not a per-business
   * setting. Both prompt keys ship pointing at prompts nobody has written, which
   * is what keeps a guest's words inside the platform until an operator decides
   * otherwise (PRD §12 q625).
   */
  define({
    key: 'survey.template',
    schema: GuestSurveyTemplateSchema,
    default: DEFAULT_GUEST_SURVEY_TEMPLATE,
    // A question a market may not ask — and the language it is asked in — is a
    // regional decision, which is the same argument `messaging.review_rules`
    // makes for its own scope.
    scope: 'region',
    source: 'Feature map §16 row 8 ("Survey templates, question library"); PRD REV-3 — ADR-102',
    description:
      'The survey a guest is asked after a visit: which of food/drinks/service/staff are rated, whether the Net Promoter question is asked, and the custom questions. Ships with the four aspects, the NPS question, and no custom questions.',
  }),
  define({
    key: 'survey.delay_minutes',
    schema: z
      .int()
      .min(0)
      .max(60 * 24 * 7),
    // Two hours: long enough that the table has turned over and the guest has
    // left, short enough that the meal is still the thing they remember.
    default: 120,
    scope: 'global',
    source: 'Feature map §16 row 8 ("SMS delivery") — ADR-102 working default (PRD §12 q624)',
    description:
      'How long after a visit is completed its survey is sent. Zero sends as soon as the host closes the table.',
  }),
  define({
    key: 'survey.expiry_hours',
    schema: z
      .int()
      .min(1)
      .max(24 * 30),
    default: 168,
    scope: 'global',
    source: 'ADR-054 token recipe — ADR-102 working default (PRD §12 q624)',
    description: 'How long a survey link works after it is sent. After that it answers 410.',
  }),
  define({
    key: 'survey.sentiment_prompt_key',
    schema: AiPromptKeySchema,
    default: 'restaurant.survey_sentiment',
    scope: 'global',
    source: 'Feature map §16 row 8 ("AI sentiment"), §33 — P85d, ADR-102',
    description:
      'The `ai_prompts` chat key one answer’s comment is labelled by. Ships **unregistered**, so no comment is sent to a model until somebody writes the prompt in AI ▸ Models/Prompts. It must answer `{"sentiment": "positive|neutral|negative", "score": 0..1}`.',
  }),
  define({
    key: 'survey.summary_prompt_key',
    schema: AiPromptKeySchema,
    default: 'restaurant.survey_summary',
    scope: 'global',
    source: 'Feature map §16 row 8 ("AI … summary"), §33 — P85d, ADR-102',
    description:
      'The `ai_prompts` chat key the dashboard’s written summary runs. Ships **unregistered**. A summary quoting words no guest wrote is refused whole.',
  }),
  define({
    key: 'survey.ai_timeout_ms',
    schema: z.int().min(250).max(60_000),
    // Nobody is waiting on a screen — this runs in `api-worker` — so it is well
    // above the interactive bounds and still far below `ai.timeout_ms`.
    default: 10_000,
    scope: 'global',
    source: 'ADR-102; the `trust.detector_timeout_ms` shape',
    description:
      'How long the survey’s sentiment and summary calls wait for a model before giving up and recording nothing.',
  }),
  define({
    key: 'survey.summary_window_days',
    schema: z.int().min(1).max(365),
    default: 30,
    scope: 'global',
    source: 'ADR-102 working default (PRD §12 q624)',
    description:
      'How far back the dashboard’s figures and written summary reach. A summary older than this window is not shown.',
  }),
  define({
    key: 'survey.summary_min_responses',
    schema: z.int().min(1).max(1_000),
    // Below this a "summary" would be the comments retyped — no aggregation to
    // gain, and somebody's words sent to a vendor for nothing.
    default: 5,
    scope: 'global',
    source: 'ADR-102 working default (PRD §12 q624)',
    description:
      'How many answered surveys a venue needs inside the window before a written summary is asked for at all.',
  }),
  define({
    key: 'survey.summary_min_interval_minutes',
    schema: z
      .int()
      .min(5)
      .max(60 * 24 * 7),
    default: 360,
    scope: 'global',
    source: 'ADR-102 — the cost ceiling on a model call nothing else bounds',
    description:
      'The shortest gap between two written summaries for one venue. Every answer asks; one inside the gap is a no-op.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Trust & Safety (`TS-1`, `TS-2`) — feature map §31, §38 (P25 · TASK-025)
 * ---------------------------------------------------------------------------
 *
 * Feature map §38's central-settings row names "moderation thresholds" and
 * nothing else about cases, so every number below is an ADR-032 working
 * default and each says which way it errs. Two of them are postures rather
 * than numbers — `trust.routing_rules` ships empty, `trust.restriction_default_days`
 * is null for indefinite — and both are chosen so that the platform *as
 * shipped* does the least surprising thing: no rule reroutes anything, and a
 * restriction a moderator did not put an end date on does not quietly expire.
 */
const trustKeys = [
  /*
   * P70 · `GEO-3`, `TS-3` ("location spoofing … with tunable thresholds").
   * Working defaults with the `rps.cheat_rules` argument: a flag opens a case
   * for a person and never acts, and velocity is physics — nothing a dater does
   * is faster than a jet. The two IP signals flag only together, so a VPN alone
   * never does (PRD §12 q412).
   */
  define({
    key: 'trust.location_spoof_rules',
    schema: LocationSpoofRulesSchema,
    default: DEFAULT_LOCATION_SPOOF_RULES,
    scope: 'global',
    source:
      'Feature map §4 (Travel Mode: "spoof detection"), §31; PRD GEO-3, TS-3; P70 prompt ("GPS vs IP vs velocity → T&S flag") — ADR-078 working default, PRD §12 q412',
    description:
      'Signals and weights for a reported GPS fix: an impossible speed since the previous fix, a country other than the connection’s, and a distance from the connection’s point. A fix whose weights reach flagAt opens a Trust & Safety case.',
  }),
  /*
   * P85b · `TS-3` ("Automated detection … with tunable thresholds"), ADR-100.
   *
   * Eight keys, and the shape is `moderation.*`'s from P85a because the
   * argument is the same one, sharpened: these detectors read **what people
   * wrote to each other and about each other**. So the two that decide have no
   * default and the six that describe *how* do, and a fresh deployment sends
   * nothing to a vendor whatever anybody has enabled.
   */
  define({
    key: 'trust.detector_thresholds',
    schema: TrustDetectorThresholdsSchema,
    /*
     * No default. This is the number at which the platform opens a Trust &
     * Safety case about somebody on a machine's say-so, which is exactly the
     * kind of decision CLAUDE.md forbids shipping as code — and it is
     * `moderation.thresholds`' argument one step further along, because a case
     * has a subject who can be actioned where a held photograph does not.
     *
     * A key with no default makes `ConfigStore.get` refuse rather than invent,
     * and the detectors read that refusal as "no detector acts". The five text
     * detectors are then never asked at all (`trustDetectorsActive`), so this
     * is also what keeps somebody's review out of a vendor's logs.
     */
    scope: 'global',
    source:
      'Feature map §31 row 4 ("Model config, thresholds"), §38; PRD TS-3 ("with tunable thresholds") — no documented value',
    description:
      'Confidence at or above which each detector opens a Trust & Safety case, keyed by detector. Nothing is ever enforced automatically — a case is a moderator’s to decide.',
  }),
  define({
    key: 'trust.detector_flag_thresholds',
    schema: TrustDetectorThresholdsSchema,
    /*
     * No default, and independent of the key above rather than derived from
     * it — `moderation.blur_thresholds`' arrangement. The two answer different
     * questions: "should somebody open a case about this account?" and "should
     * the reviewer already looking at this queue item look harder?". A
     * deployment may reasonably want either without the other, and a submission
     * queue is the cheaper place to start.
     */
    scope: 'global',
    source:
      'Feature map §31 row 4, row 5 ("Queues with policy scan"); PRD TS-3 — no documented value',
    description:
      'Confidence at or above which each detector annotates a queue item as a policy finding, without opening a case.',
  }),
  define({
    key: 'trust.detector_prompt_key',
    schema: AiPromptKeySchema,
    default: 'trust.detectors',
    scope: 'global',
    source: 'Feature map §31 row 4, §33 ("Model config, thresholds") — P85b, ADR-100',
    description:
      'The `ai_prompts` chat key the five text detectors run as one call. Ships **unregistered**, so no model is asked until somebody writes the prompt in AI ▸ Models/Prompts. It must answer `{"scores": {"<detector>": 0..1}, "evidence": {"<detector>": "<verbatim quotation>"}}`.',
  }),
  define({
    key: 'trust.detector_timeout_ms',
    schema: z.int().min(250).max(30_000),
    // Somebody is waiting on a submit button, so this is far below
    // `ai.timeout_ms`, exactly as `moderation.media_timeout_ms` is.
    default: 4_000,
    scope: 'global',
    source: 'ADR-100 working default — mirrors moderation.media_timeout_ms (P85a)',
    description:
      'How long a submission waits for the text detectors before it is written with no findings. A scan that timed out never blocks.',
  }),
  define({
    key: 'trust.detector_max_chars',
    schema: z.int().min(200).max(50_000),
    /*
     * A ceiling on what *leaves the building*, not on what a model can read: a
     * bio is capped by `profile.bio_max_length` and a review by
     * `review.max_length`, and this is the one number that bounds all of them
     * at once whatever a later caller hands over. Four thousand characters is a
     * long review and several bios.
     */
    default: 4_000,
    scope: 'global',
    source: 'ADR-100 §6 — no documented value; bounds a per-call vendor bill',
    description:
      'The most text, across all of a submission’s fields, that is sent to the detector model in one call. A field past the ceiling is truncated, and the truncation is logged.',
  }),
  define({
    key: 'trust.detector_reasons',
    schema: z.record(z.string().min(1).max(64), z.string().min(1).max(64)),
    default: DEFAULT_TRUST_DETECTOR_REASONS,
    scope: 'global',
    source:
      'Feature map §31 row 1 ("Report-reason CMS"); mirrors rps.cheat_report_reason (P64) — P85b',
    description:
      'The `report_reasons` key each detector opens its case under. `trust.routing_rules` matches on the reason, so this is how a detector’s cases are routed to a particular desk.',
  }),
  define({
    key: 'trust.deception_scan_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Nightly, well away from the other aggregation passes.
    default: '25 3 * * *',
    scope: 'global',
    source: 'ADR-100 working default — mirrors rps.stats_cron (P64)',
    description: 'When the Deception Detector re-scores recently active accounts (UTC).',
  }),
  define({
    key: 'trust.deception_lookback_days',
    schema: z.int().min(1).max(365),
    /*
     * Thirty days is the window the *facts* are counted over — reports
     * received, cases actioned, spoof findings — and therefore also how far
     * back the nightly scan looks for an account worth scoring at all. Longer
     * would make a score that never falls; shorter would miss a slow campaign.
     */
    default: 30,
    scope: 'global',
    source: 'Feature map §31 row 4 ("behavior/device risk scoring") — ADR-100 working default',
    description:
      'The window the Deception Detector counts reports, actioned cases and location findings over, and how far back the nightly scan looks for accounts to score — the union of the three.',
  }),
  define({
    key: 'trust.routing_rules',
    schema: CaseRoutingRulesSchema,
    /*
     * Empty, and it is a posture rather than an omission: with no rules a case
     * lands on the desk its entity implies (`DEFAULT_QUEUE_FOR_ENTITY`) at the
     * priority its reason states. A seeded rule would be a moderation policy
     * shipped as code, which is exactly what this key exists to prevent.
     */
    default: [],
    scope: 'global',
    source:
      'Feature map §31 ("Moderation queue, routing, escalation, tiered review") — ADR-032; the vocabulary is `CaseRoutingRuleSchema`',
    description:
      'Ordered routing rules. The first enabled rule whose conditions all match sets a case’s queue, priority and opening tier; an empty list leaves routing to the entity type and the reason’s catalogue metadata.',
  }),
  define({
    key: 'trust.case_max_tier',
    schema: z.int().min(1).max(10),
    /*
     * Three: front-line, senior, and the person who owns the policy. Feature
     * map §31 says "tiered review" and names no depth; three is the shallowest
     * ladder in which escalating twice still means something, and the ceiling
     * matters because an unbounded tier is a case that can be escalated for
     * ever instead of decided.
     */
    default: 3,
    scope: 'global',
    source: 'Feature map §31 ("tiered review") — ADR-032 working default',
    description:
      'Highest review tier a case can be escalated to. Escalating at the top is refused.',
  }),
  define({
    key: 'trust.auto_escalate_report_count',
    schema: z.int().min(2).nullable(),
    /*
     * Null — nothing escalates itself. A number here would mean a brigade of
     * reporters can move a case up the ladder, which is the failure mode
     * co-ordinated reporting exploits. An administrator who wants it can write
     * a `trust.routing_rules` entry with `minReports`, which is visible and
     * per-reason rather than global.
     */
    default: null,
    scope: 'global',
    source: 'Feature map §31 ("escalation") — ADR-032; deliberately off by default',
    description:
      'Reports on one case that raise its priority to `urgent` automatically. Null disables it; `trust.routing_rules[].minReports` is the finer-grained form.',
  }),
  define({
    key: 'trust.appeal_window_days',
    schema: z.int().min(1).max(365),
    /*
     * Thirty. It is the same order as `privacy.deletion_restore_window_days`
     * (28) for the same reason — it is the window in which a person who was
     * away for a fortnight can still object — and it is stated in days rather
     * than derived from that key because the two answer to different laws.
     */
    default: 30,
    scope: 'region',
    source:
      'Feature map §31 ("appeals") — ADR-032 working default; region-scoped for local appeal rights',
    description: 'Days after a case is decided in which its subject may still appeal.',
  }),
  define({
    key: 'trust.appeal_max_per_case',
    schema: z.int().min(1).max(10),
    /*
     * One. An appeal that can be filed repeatedly is not an appeal, it is a
     * denial-of-service against the reviewers; a withdrawn appeal counts, so
     * withdrawing is declining to use it rather than a way to get another.
     */
    default: 1,
    scope: 'global',
    source: 'Feature map §31 ("appeals") — ADR-032 working default',
    description: 'How many times one case may be appealed, withdrawn attempts included.',
  }),
  define({
    key: 'trust.restriction_default_days',
    schema: z.int().min(1).max(3650).nullable(),
    /*
     * Null — indefinite. The direction is deliberate: a restriction that
     * expired on its own because nobody typed a number would be an enforcement
     * decision made by a default. A moderator who wants it time-boxed says so.
     */
    default: null,
    scope: 'global',
    source:
      'Feature map §31 ("restrict messaging/event creation") — ADR-032; indefinite unless stated',
    description:
      'Days a restriction lasts when the moderator names no expiry. Null means it stands until it is lifted.',
  }),
  define({
    key: 'trust.report_rate_per_day',
    schema: z.int().min(1).max(1000),
    /*
     * Twenty. Reporting must never be hard — a safety control a plan or a
     * counter can withhold is not one — so this is set where a person acting
     * in good faith will not meet it and a script will. It is a *daily* count
     * rather than one of `throttle.buckets` because the abuse it answers is
     * mass-reporting one account over hours, which a per-minute bucket does
     * not see.
     */
    default: 20,
    scope: 'global',
    source: 'Feature map §31 (report intake), §38 ("throttling") — ADR-032 working default',
    description: 'Reports one account may file per day before further ones are refused.',
  }),
  define({
    key: 'trust.evidence_max_items',
    schema: z.int().min(1).max(100),
    default: 20,
    scope: 'global',
    source: 'Feature map §31 ("Case model: … evidence") — ADR-032; mirrors the DTO ceiling',
    description: 'Evidence entries one case may hold, across the reporters and the moderators.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Billing and payouts (`PAY-1`, `PLAN-3`) — P26
 * ---------------------------------------------------------------------------
 *
 * Feature map §29's lifecycle row names "failed-payment recovery", "grace
 * period" and "snooze keeps subscription" and gives a number for none of them;
 * §28 names "connected accounts, country restrictions, currencies" and lists
 * no countries. So the rule this catalogue opened with applies twice over
 * here: a cadence is an operational decision and a country list is a
 * *regulatory* one, and the two that are genuinely legal — which countries
 * JEIGER may onboard payout accounts in, and which currencies it settles in —
 * ship with **no default at all**.
 *
 * The consequence is deliberate and is asserted by a test: on a freshly
 * migrated database `POST /connect/accounts` answers 503 rather than creating
 * a Stripe account in a country nobody has cleared. That is the reversible
 * direction. `security.captcha_provider = 'none'` and
 * `geo.geocoder_provider = 'none'` are the same shape.
 */
const billingKeys = [
  define({
    key: 'billing.default_currency',
    schema: CurrencyCodeSchema,
    /*
     * Not a commercial decision — it is the fallback used when a payer's
     * country resolves to nothing, and every plan carries its own `price_json`
     * currency and `geo_pricing_json` overrides regardless. `locale.default_currency`
     * already ships `USD` on the same reasoning, and the two must not disagree
     * about what an unlocatable payer sees.
     */
    default: 'USD',
    scope: 'region',
    source:
      'Feature map §28 ("currencies"); mirrors the existing `locale.default_currency` default — ADR-033',
    description:
      'The currency a payer is billed in when neither their country nor the plan states one.',
  }),
  define({
    key: 'billing.proration_behavior',
    schema: ProrationBehaviorSchema,
    /*
     * `create_prorations`: a mid-period upgrade is credited for the unused part
     * of the old plan and charged for the new one, settled on the next invoice.
     *
     * The direction matters. `none` means an upgrade charges nothing until the
     * period turns — the subscriber gets the capability free for up to a month
     * — and `always_invoice` bills the difference immediately, which is a
     * surprise card charge minutes after somebody clicked "upgrade". The
     * middle one is what feature map §29's "upgrades/downgrades" ordinarily
     * means, and one config write reaches either other behaviour.
     */
    default: 'create_prorations',
    scope: 'plan',
    source:
      'Feature map §29 ("upgrades/downgrades") — no behaviour stated; ADR-033 working default',
    description: 'How a mid-period plan change is billed.',
  }),
  define({
    key: 'billing.organizer_seat_sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    /*
     * TASK-092f · daily. Each group change recounts its organizer's per-group
     * subscription as it happens; the sweep is bookkeeping for the one change
     * the event cannot name — the organizer a transfer took a group *from* —
     * and for an event that was lost. Daily bounds how long that organizer is
     * over-billed; a proration makes the correction exact from the moment it
     * lands, not from the transfer (PRD §12 q810).
     */
    default: '40 3 * * *',
    scope: 'global',
    source:
      'Feature map §39 ("group count drives price") — no cadence stated; TASK-092f working default',
    description:
      'When per-group organizer subscriptions are recounted against the groups each subscriber runs (UTC cron).',
  }),
  define({
    key: 'billing.dunning_schedule_hours',
    schema: z
      .array(
        z
          .int()
          .min(1)
          .max(24 * 30),
      )
      .min(1)
      .max(10),
    /*
     * Feature map §29's "failed-payment recovery", as offsets from the failure:
     * a day, three days, a week.
     *
     * Hours rather than days so a market that wants a same-day retry can have
     * one without a schema change, and a list rather than a count + interval
     * because the useful schedules are not evenly spaced — the second attempt
     * wants to be soon (a card that was momentarily over its limit) and the
     * last one wants to be late (a card that was replaced).
     *
     * The length of the list is *not* the number of attempts; see
     * `billing.dunning_max_attempts`, which bounds it. A schedule shorter than
     * the maximum repeats its last offset.
     */
    default: [24, 72, 168],
    scope: 'region',
    source:
      'Feature map §29 ("failed-payment recovery") — no cadence stated; ADR-033 working default',
    description: 'Hours after a failed renewal at which each dunning retry is attempted, in order.',
  }),
  define({
    key: 'billing.dunning_max_attempts',
    schema: z.int().min(0).max(10),
    /*
     * Three, matching the schedule above. Zero is meaningful and supported: a
     * deployment that leaves recovery entirely to Stripe's own Smart Retries
     * sets it, and JEIGER then only records the outcome.
     */
    default: 3,
    scope: 'region',
    source: 'Feature map §29 ("failed-payment recovery") — ADR-033 working default',
    description:
      'How many times a failed renewal is retried before the subscription is left to lapse.',
  }),
  define({
    key: 'billing.snooze_max_days',
    schema: z.int().min(1).max(365),
    /*
     * Feature map §29: "snooze keeps subscription". Ninety days is long enough
     * to cover a season away and short enough that a snoozed account is not
     * indefinitely entitled to a plan it has stopped paying for — a snooze
     * pauses billing, so an unbounded one is a free plan with extra steps.
     */
    default: 90,
    scope: 'plan',
    source:
      'Feature map §29 ("snooze keeps subscription") — no bound stated; ADR-033 working default',
    description: 'The longest a subscriber may pause billing while keeping their entitlements.',
  }),
  define({
    key: 'billing.store_sandbox_accepted',
    schema: z.boolean(),
    /*
     * P78 · ADR-086 §4. Apple reviews an app's purchases in the **sandbox
     * against the production server**, and TestFlight testers buy there too;
     * a production server that refused sandbox receipts would fail App Review.
     * Only a developer-created sandbox account can buy in the sandbox, so the
     * exposure is the team's own testers. A sandbox purchase is recorded with a
     * zero amount (no money moved) and its environment on the row. PRD §12 q493.
     */
    default: true,
    scope: 'global',
    source:
      "No document states it; Apple's App Review guidance (sandbox receipts against production) — ADR-086 working default, PRD §12 q493",
    description:
      'Whether App Store and Play sandbox (test) purchases grant what they bought. Off refuses them with sandbox_refused.',
  }),
  define({
    key: 'billing.refund_window_days',
    schema: z.int().min(0).max(365),
    /*
     * How far back the *self-service* refund path reaches. It bounds nothing a
     * Finance/Billing administrator does — `permission.refund.issue` can refund
     * any transaction the processor still holds, because a statutory or
     * goodwill refund is exactly the case a window would get in the way of.
     *
     * Fourteen days is the EU distance-selling cooling-off period, which is the
     * only number any document in this repository is downstream of. **Still a
     * legal question per market**, so it is region-scoped.
     */
    default: 14,
    scope: 'region',
    source:
      'Feature map §28 ("refunds"); PRD PLAN-3 — no period stated; ADR-033 working default (EU cooling-off period)',
    description: 'How long after a charge a subscriber may refund it themselves.',
  }),
  define({
    key: 'billing.lifetime_refund_policy',
    schema: LifetimeRefundPolicySchema,
    /*
     * TASK-092b · feature map §39's "lifetime plan (… refund policy)", beside
     * `billing.refund_window_days` and for the same reason region-scoped: it is
     * a legal question per market. A separate row because a lifetime refund is
     * everything the account will ever pay for the plan, not one period.
     *
     * `windowDays: 14` is the EU distance-selling cooling-off period — the one
     * number any document here is downstream of, and the recurring window's
     * default. `revokeOn: 'full_refund'` keeps the plan after a goodwill
     * partial refund; a full refund or a lost dispute always ends it (the
     * money is back), which is `lifetimePurchaseEntitles`' fixed half.
     */
    default: { windowDays: 14, revokeOn: 'full_refund' },
    scope: 'region',
    source:
      'Feature map §39 ("lifetime plan (non-renewing, perpetual entitlement, refund policy)") — no period stated; ADR-122 working default (EU cooling-off period), PRD §12 q791',
    description:
      'How long after buying a lifetime plan its buyer may refund it themselves, and whether a partial refund ends the plan.',
  }),
  define({
    key: 'billing.store_price_parity_tolerance_bps',
    schema: z.int().min(0).max(5_000),
    /*
     * TASK-092c · feature map §39's "store-price parity rules". App Store and
     * Play prices come from price tiers that rarely land on the catalogue's
     * exact amount; a store charge (and the book's store price) within this
     * share of the catalogue price is parity. `0` — exact — is the shipped
     * rule because it reports every difference and hides none; a market that
     * tolerates tier rounding raises it. Global rather than region-scoped: the
     * tolerance is a property of how stores price, not of a market.
     */
    default: 0,
    scope: 'global',
    source:
      'Feature map §39 ("store-price parity rules") — no tolerance stated; ADR-123 working default (exact), PRD §12 q803',
    description:
      'How far, in basis points of the catalogue price, a store price may differ and still count as parity.',
  }),
  define({
    key: 'billing.connect_countries',
    schema: z.array(CountryCodeSchema).max(250),
    // No default. Feature map §28 says "country restrictions" and names no
    // country; which markets JEIGER may onboard a payout account in is a
    // licensing question per jurisdiction, and an empty array here would read
    // as "every country" to the resolver. `ConfigStore` refuses the key until
    // an administrator answers, and `POST /connect/accounts` answers 503.
    scope: 'global',
    source:
      'Feature map §28 ("connected accounts, country restrictions") — a licensing determination; no default',
    description:
      'The ISO-3166-1 alpha-2 countries a Stripe Connect Express payout account may be opened in.',
  }),
  define({
    key: 'billing.connect_currencies',
    schema: z.array(CurrencyCodeSchema).max(200),
    // No default, for the same reason and one more: a currency JEIGER settles
    // in is a currency it holds a balance in.
    scope: 'global',
    source: 'Feature map §28 ("currencies") — a treasury determination; no default',
    description: 'The currencies a connected account may be paid out in.',
  }),
  define({
    key: 'billing.statement_descriptor',
    schema: z
      .string()
      .trim()
      .min(5)
      .max(22)
      .regex(
        /^[A-Za-z0-9 .\-*]+$/u,
        'Card networks accept letters, digits, space, `.`, `-` and `*`.',
      ),
    /*
     * What a cardholder sees on their statement. The brand name, because the
     * single most common cause of a chargeback marked "unrecognised" is a
     * descriptor the payer does not recognise.
     *
     * Twenty-two characters and that character set are the card networks'
     * limits, not a preference — a longer or odd-charactered descriptor is
     * rejected by Stripe at charge time, which would fail a payment rather than
     * a config write.
     */
    default: 'JEIGER',
    scope: 'brand',
    source:
      'Card-network statement-descriptor limits (22 chars); feature map §28 — ADR-033. `brand` scope because a white-label tenant (MON-4) bills under its own name.',
    description: 'The text a cardholder sees on their bank statement for a JEIGER charge.',
  }),
  define({
    key: 'billing.invoice_pdf_retention_days',
    schema: z.int().min(0).max(3_650),
    /*
     * How long an archived invoice PDF is kept in the private bucket. Seven
     * years is the shortest statutory retention among the jurisdictions JEIGER
     * is documented for, so it is the floor rather than a preference; `0`
     * disables archiving entirely and leaves the document at Stripe.
     *
     * This is a retention *floor* an operator raises, never a deletion an
     * erasure overrides: an invoice is a tax record, and `AUTH-6` erasure
     * detaches the account rather than destroying the document. Recorded in
     * ADR-033 alongside PRD §12's question about it.
     */
    default: 2_555,
    scope: 'region',
    source:
      'Feature map §28 ("invoices (PDF)") — no period stated; ADR-033 working default (7 years, the common statutory floor)',
    description: 'How long an archived invoice PDF is kept in the private bucket.',
  }),
] as const;

const taxKeys = [
  define({
    key: 'tax.default_rate_bps',
    schema: z.int().min(0).max(10_000),
    // No default: a tax rate is a legal determination per jurisdiction.
    scope: 'region',
    source: 'Feature map §38 ("tax") — a legal determination per region; no default',
    description: 'Sales/VAT rate in basis points, applied when a region states no finer rule.',
  }),
  define({
    key: 'tax.prices_include_tax',
    schema: z.boolean(),
    default: false,
    scope: 'region',
    source: 'Feature map §38 ("tax") — ADR-014 working default (prices entered tax-exclusive)',
    description: 'Whether product and venue prices are entered inclusive of tax.',
  }),
] as const;

const platformOperationsKeys = [
  define({
    key: 'maintenance.enabled',
    schema: z.boolean(),
    default: false,
    scope: 'brand',
    source: 'Feature map §38 ("maintenance mode")',
    description: 'Serve the maintenance response to everyone outside `maintenance.allowed_roles`.',
  }),
  define({
    key: 'maintenance.message',
    schema: z.string().min(1).max(500),
    default: 'JEIGER is briefly unavailable for maintenance. Please try again shortly.',
    scope: 'brand',
    source: 'Feature map §38 ("maintenance mode") — ADR-014 working default',
    description: 'Copy shown while maintenance mode is on.',
  }),
  define({
    key: 'maintenance.allowed_roles',
    schema: z.array(z.string().min(1)),
    default: ['super_admin'],
    scope: 'global',
    source:
      'Feature map §38 ("maintenance mode"); the role name is §38’s own internal-roles list, and P13 owns the enum',
    description: 'Internal roles that keep full access while maintenance mode is on.',
  }),
  define({
    key: 'api.supported_versions',
    schema: z.array(z.string().min(1)).min(1),
    default: ['1'],
    scope: 'global',
    source: 'Feature map §38 ("API versions"); default is PDD §14’s URI versioning (`/api/v1`)',
    description: 'API versions currently served.',
  }),
  define({
    key: 'api.deprecated_versions',
    schema: z.array(z.string().min(1)),
    default: [],
    scope: 'global',
    source: 'Feature map §38 ("API versions")',
    description:
      'Served versions announced as deprecated, so clients can be warned before removal.',
  }),
  define({
    key: 'cron.schedules',
    // Empty by design: a schedule belongs to the job, and the jobs arrive with
    // the workers that own them (P09 onward). The key ships so those prompts
    // have somewhere to put a schedule that is not a constant in code.
    schema: z.record(z.string().min(1), z.string().min(1)),
    default: {},
    scope: 'global',
    source: 'Feature map §38 ("cron jobs")',
    description: 'Cron expression per background job, keyed by job name.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * NOT-1 — the notification engine's own rules (P09 · TASK-009)
 *
 * Everything here is a *product* rule an operator changes without a deploy;
 * the provider credentials themselves are environment variables
 * (`messagingEnv` in `@jeiger/config`) and never config rows.
 * ---------------------------------------------------------------------------
 */

const notificationKeys = [
  define({
    key: 'notification.email_provider_order',
    schema: z.array(z.enum(['smtp', 'sendgrid', 'brevo'])).min(1),
    // `smtp` first since TASK-112 (PRD §12 q1222): production and staging send
    // through Amazon SES's SMTP interface, and locally the same adapter is the
    // Mailpit sink. SendGrid and Brevo stay behind it as unconfigured fallbacks
    // — an adapter with no credential is skipped — so a key sealed for either
    // later is a failover, never a silent change of primary.
    default: ['smtp', 'sendgrid', 'brevo'],
    scope: 'brand',
    source:
      'P09 prompt ("SendGrid and Brevo (failover order in config)"); feature map §36; PRD §12 q1222 (SES over SMTP)',
    description:
      'Email providers in the order they are tried; the next one is used when the previous fails.',
  }),
  define({
    key: 'notification.default_locale',
    schema: z.string().min(2).max(35),
    default: 'en',
    scope: 'brand',
    source:
      'Feature map §32 ("localization"); the P09 prompt seeds the Account family in `en`, which is what makes `en` the fallback',
    description:
      'Locale a template falls back to when none exists for the recipient’s own language.',
  }),
  define({
    key: 'notification.deep_link_scheme',
    schema: z
      .string()
      .min(1)
      .max(32)
      .regex(/^[a-z][a-z0-9+.-]*$/u, 'Expected an RFC 3986 URI scheme, lower-case'),
    default: 'jeiger',
    scope: 'brand',
    source: 'PDD §12 ("deep links follow `jeiger://`"); CLAUDE.md (Mobile)',
    description: 'URI scheme for mobile deep links, without the "://".',
  }),
  define({
    key: 'notification.web_base_url',
    schema: z.url(),
    default: 'https://jeiger.com',
    scope: 'brand',
    source: 'PDD §12 ("universal `https://jeiger.com/…`"); CLAUDE.md (Mobile)',
    description: 'Origin every universal link and unsubscribe link is built on.',
  }),
  define({
    key: 'notification.business_base_url',
    schema: z.url(),
    default: 'https://business.jeiger.com',
    scope: 'brand',
    source: 'PRD BIZ-2; PRD §12 q1487 — TASK-267',
    description:
      'Origin of the business dashboard, for links in business notices (a decision on a submission).',
  }),
  define({
    key: 'notification.ses_event_topic_arns',
    schema: z
      .array(z.string().regex(/^arn:aws(?:-[a-z]+)?:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/u))
      .max(10),
    default: [],
    scope: 'global',
    source: 'PRD NOT-3; PRD §12 q1279 — TASK-174 (TASK-112 scope 3)',
    description:
      'The SNS topics whose SES bounce and complaint notifications are accepted; empty refuses every message.',
  }),
  define({
    key: 'notification.inbox_retention_days',
    schema: z.int().positive().max(3_650),
    // 365 is ADR-016's working default: long enough that a user scrolling back
    // a year still finds their invitation history, short enough that the table
    // does not grow without bound. Feature map §32 names no retention.
    default: 365,
    scope: 'brand',
    source: 'Feature map §32 (in-app inbox) — ADR-016 working default; no documented value',
    description: 'How long a read in-app inbox item is kept before the sweep removes it.',
  }),
  define({
    key: 'notification.voice_otp_ring_seconds',
    // Telnyx's `Timeout` on the account-scoped TeXML call: 5 to 120, default
    // 30. Sixty, on Telnyx support's advice (2026-10-29, TASK-111c): the first
    // carrier on a route can spend ~26 s failing, and at 30 s the failover to
    // the next one is cancelled before it rings.
    schema: z.int().min(5).max(120),
    default: 60,
    scope: 'global',
    source:
      'PRD AUTH-2 (voice fallback); TASK-111c (prod operator, 2026-10-29); developers.telnyx.com/api-reference/texml-rest-commands/initiate-an-outbound-call',
    description: 'How long the voice OTP call rings before Telnyx gives up, in seconds.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Registration availability — feature map §1, row 1:
 * "Enable/disable registration by country & platform; registration config"
 * ---------------------------------------------------------------------------
 */

/**
 * One social provider's editable configuration (`oauth.providers`).
 *
 * Two ways to describe a provider, because the three PRD `AUTH-1` names are not
 * the same kind of server:
 *
 *  - `issuerUrl` — a real OpenID Provider, discovered at
 *    `<issuer>/.well-known/openid-configuration`. Google and Apple.
 *  - `endpoints` — a plain OAuth 2.0 server, written out. **Facebook**, whose
 *    discovery document advertises only `id_token` response types and carries
 *    no `token_endpoint` at all, so the authorization-code flow cannot be
 *    driven from it. Its Graph API version lives here rather than in code
 *    precisely so that bumping it is a config write, not a deploy.
 *
 * `redirectUri` is optional; when absent the server derives it from
 * `notification.web_base_url`, which is the origin every other user-facing link
 * is built against.
 */
const OauthProviderConfigSchema = z
  .object({
    enabled: z.boolean(),
    /** Public by design — it appears in the authorization URL. */
    clientId: z.string().max(400),
    issuerUrl: z.url().optional(),
    endpoints: z
      .object({
        authorization: z.url(),
        token: z.url(),
        /** Where the account's profile is read when there is no ID token. */
        userinfo: z.url().optional(),
      })
      .strict()
      .optional(),
    scopes: z.array(z.string().min(1).max(100)).min(1).max(20),
    redirectUri: z.url().optional(),
  })
  .strict()
  .refine(
    (provider) => provider.issuerUrl !== undefined || provider.endpoints !== undefined,
    'A provider needs either an issuerUrl to discover or explicit endpoints.',
  );

const OauthProvidersSchema = z
  .object({
    google: OauthProviderConfigSchema,
    apple: OauthProviderConfigSchema,
    facebook: OauthProviderConfigSchema,
  })
  .strict();

/**
 * The shipped row: every provider off, every endpoint the one its own
 * documentation publishes, and no client id — that is per deployment.
 */
const OAUTH_PROVIDER_DEFAULTS = {
  google: {
    enabled: false,
    clientId: '',
    issuerUrl: 'https://accounts.google.com',
    scopes: ['openid', 'email', 'profile'],
  },
  apple: {
    enabled: false,
    clientId: '',
    issuerUrl: 'https://appleid.apple.com',
    // Exactly the three `scopes_supported` of Apple's discovery document.
    scopes: ['openid', 'email', 'name'],
  },
  facebook: {
    enabled: false,
    clientId: '',
    endpoints: {
      authorization: 'https://www.facebook.com/v26.0/dialog/oauth',
      token: 'https://graph.facebook.com/v26.0/oauth/access_token',
      userinfo: 'https://graph.facebook.com/v26.0/me?fields=id,name,email',
    },
    scopes: ['email', 'public_profile'],
  },
} as const satisfies z.infer<typeof OauthProvidersSchema>;

const authKeys = [
  define({
    key: 'auth.registration_enabled',
    schema: z.boolean(),
    // On. A platform that ships with registration closed is a platform nobody
    // can join; the row exists so it can be closed during an incident.
    default: true,
    scope: 'brand',
    source: 'Feature map §1 ("Enable/disable registration by country & platform")',
    description: 'Master switch for self-service account registration.',
  }),
  define({
    key: 'auth.registration_countries',
    schema: RegistrationCountryRuleSchema,
    // `all`, because the alternative is guessing a launch market list. P15
    // brings the geo rules engine and P13 the eligibility rules; both write
    // this row rather than replacing it.
    default: { mode: 'all' as const, countries: [] },
    scope: 'region',
    source: 'Feature map §1 ("by country"); PRD AUTH-7 (country restrictions)',
    description:
      'Which countries may register: every country, an allow-list, or a deny-list. ' +
      'A caller whose country cannot be determined is treated as not matching the list.',
  }),
  define({
    key: 'auth.registration_platforms',
    schema: z.array(ClientPlatformSchema).min(1).max(FLAG_PLATFORMS.length),
    // All three. Same reasoning as the country rule, and `min(1)` because a
    // platform list of zero is `auth.registration_enabled = false` written in a
    // way nobody would find.
    default: [...FLAG_PLATFORMS],
    scope: 'brand',
    source: 'Feature map §1 ("by platform"); platform values from FLAG_PLATFORMS',
    description: 'Which client platforms may register. A caller stating no platform is allowed.',
  }),
  /*
   * `AUTH-2` / feature map §1: "OTP length/expiry/retries/resend limits,
   * voice-call fallback". Six of the seven rows below are that sentence read
   * word by word; the two throttle ceilings are PDD §15's "OTP rate-limited per
   * phone/IP". None of the numbers is documented anywhere, so each is an
   * ADR-018 working default (PRD §12 question 19) chosen against one criterion:
   * an SMS costs real money and a six-digit code is guessable in a million
   * tries, so the defaults are the tightest that a person entering a code they
   * actually received will never notice.
   */
  define({
    key: 'auth.otp_length',
    schema: z.int().min(4).max(10),
    default: 6,
    scope: 'brand',
    source: 'PRD AUTH-2, feature map §1 ("OTP length") — ADR-018 working default',
    description: 'How many digits a one-time passcode has.',
  }),
  define({
    key: 'auth.otp_expiry_minutes',
    schema: z.int().positive().max(60),
    // Ten minutes: long enough for a delayed carrier queue and a person
    // switching apps, short enough that a code read off a lock screen an hour
    // later is useless. Capped at an hour so "one-time" keeps meaning something.
    default: 10,
    scope: 'brand',
    source: 'PRD AUTH-2, feature map §1 ("expiry") — ADR-018 working default',
    description: 'How long a one-time passcode stays valid.',
  }),
  define({
    key: 'auth.otp_max_attempts',
    schema: z.int().min(1).max(10),
    // Five wrong guesses against a six-digit code is a 1-in-200,000 chance of a
    // hit, and it is well above what a person mistyping a code will ever need.
    default: 5,
    scope: 'brand',
    source: 'PRD AUTH-2, feature map §1 ("retries") — ADR-018 working default',
    description: 'Wrong submissions accepted before a code is destroyed.',
  }),
  define({
    key: 'auth.otp_resend_limit',
    schema: z.int().min(1).max(10),
    default: 3,
    scope: 'brand',
    source: 'PRD AUTH-2, feature map §1 ("resend limits") — ADR-018 working default',
    description: 'How many times one challenge may be re-sent before it must be started again.',
  }),
  define({
    key: 'auth.otp_resend_cooldown_seconds',
    schema: z.int().min(1).max(600),
    // A minute. Below that the second message routinely arrives before the
    // first, and a user who sees two codes cannot tell which one is live.
    default: 60,
    scope: 'brand',
    source: 'PRD AUTH-2, feature map §1 ("resend limits") — ADR-018 working default',
    description: 'Minimum gap between two sends of the same challenge.',
  }),
  define({
    key: 'auth.otp_max_per_phone_per_hour',
    schema: z.int().min(1).max(100),
    default: 5,
    scope: 'brand',
    source: 'PDD §15 ("OTP rate-limited per phone/IP") — ADR-018 working default',
    description: 'Ceiling on messages sent to one number in a rolling hour, across challenges.',
  }),
  define({
    key: 'auth.otp_max_per_email_per_hour',
    schema: z.int().min(1).max(100),
    default: 5,
    scope: 'brand',
    source: 'PRD RSVP-7; PRD §12 q1262, q1275 — TASK-173, the per-phone ceiling for an address',
    description:
      'Email codes one address may be sent per hour, across challenges (a Meetup guest proving an address).',
  }),
  define({
    key: 'auth.otp_max_per_ip_per_hour',
    schema: z.int().min(1).max(1_000),
    // Higher than the per-phone limit because one NAT or one office egress is
    // many legitimate people, and lower than anything an SMS-pumping script
    // needs to be profitable.
    default: 20,
    scope: 'brand',
    source: 'PDD §15 ("OTP rate-limited per phone/IP") — ADR-018 working default',
    description: 'Ceiling on OTP messages requested from one IP address in a rolling hour.',
  }),
  define({
    key: 'auth.otp_voice_fallback_enabled',
    schema: z.boolean(),
    // On: `AUTH-2` names the fallback, and a deployment without the Telnyx
    // voice connection and caller id reports it unavailable on its own, so this row
    // is the product switch rather than the deployment one.
    default: true,
    scope: 'brand',
    source: 'PRD AUTH-2 ("voice fallback"), feature map §1 ("voice-call fallback")',
    description: 'Offer a spoken one-time passcode when the SMS did not arrive.',
  }),
  /*
   * Feature map §1: "OAuth provider config (keys, enable/disable)".
   *
   * The **client secret is deliberately absent.** CLAUDE.md admits no
   * exception — "No hardcoded secrets — env/`ConfigService` only" — and this
   * table is admin-editable and API-readable, so it holds the half an
   * administrator legitimately edits (on/off, client id, endpoints, scopes) and
   * the deployment supplies the other half through the environment. A provider
   * whose secret is not deployed resolves *disabled*, so a half-configured
   * environment cannot render a button that cannot work.
   *
   * Every provider ships **off**, for the reason every feature flag does: an
   * enabled provider with no credentials is a broken sign-in path, and the
   * OAuth applications are created per deployment (P11 prerequisite in
   * `docs/IMPLEMENTATION_PLAN.md` §0.5).
   */
  define({
    key: 'oauth.providers',
    schema: OauthProvidersSchema,
    default: OAUTH_PROVIDER_DEFAULTS,
    scope: 'brand',
    source:
      'PRD AUTH-1; feature map §1 ("OAuth provider config (keys, enable/disable)"); ' +
      'issuers and endpoints from each provider’s published discovery document',
    description:
      'Per-provider social-login configuration: enabled, client id, issuer or explicit ' +
      'endpoints, scopes and redirect URI. Client secrets are environment values, never rows.',
  }),
  define({
    key: 'auth.require_verified_email_for_login',
    schema: z.boolean(),
    // Off — ADR-017 working default, recorded as PRD §12 question 17. Neither
    // the PRD nor feature map §1 says whether an unverified address may sign
    // in. Off is the reversible choice: turning it on later locks out accounts
    // whose verification mail bounced, and until P12 ships support-assisted
    // recovery there is no way back for them.
    default: false,
    scope: 'brand',
    source: 'PRD AUTH-3 (email verification) — ADR-017 working default; no documented rule',
    description: 'Refuse login until the account email address has been verified.',
  }),
] as const;

const securityKeys = [
  define({
    key: 'security.password_min_length',
    schema: z.int().min(PASSWORD_MIN_LENGTH_FLOOR),
    default: 12,
    scope: 'global',
    source:
      'Feature map §38 ("security"); the schema floor of 8 is NIST SP 800-63B §5.1.1.2, the default of 12 is ADR-014. A config row may only tighten it.',
    description: 'Shortest password accepted at registration and reset.',
  }),
  define({
    key: 'security.access_token_ttl_minutes',
    schema: z.int().positive().max(60),
    default: 15,
    scope: 'global',
    source:
      'Feature map §38 ("security"); PDD §15 ("short-lived access tokens") — ADR-014 working default, capped so "short-lived" stays true',
    description: 'Lifetime of an access token.',
  }),
  define({
    key: 'security.room_token_ttl_minutes',
    schema: z.int().positive().max(60),
    default: 5,
    scope: 'global',
    source:
      'PDD §9.2 ("clients join with a short-lived JWT"); P58 · TASK-058, ADR-066 — the PDD calls it short-lived and names no number',
    description:
      'Lifetime of the Colyseus room JWT — long enough to get from a push notification into a room, and no longer.',
  }),
  define({
    key: 'security.refresh_token_ttl_days',
    schema: z.int().positive().max(365),
    default: 30,
    scope: 'global',
    source: 'Feature map §38 ("security"); PDD §15 (rotating refresh tokens) — ADR-014 default',
    description: 'Lifetime of a refresh-token family before re-authentication is required.',
  }),
  define({
    key: 'security.mfa_required_for_internal_roles',
    schema: z.boolean(),
    default: true,
    scope: 'global',
    source:
      'Feature map §38 ("security"); PRD AUTH-4 — ADR-014 working default, on, because the admin surface reaches every user record',
    description: 'Require second-factor authentication for anyone holding an internal admin role.',
  }),
  define({
    key: 'security.email_verification_ttl_hours',
    schema: z.int().positive().max(168),
    // 24. The `account.verification` template already promises the reader an
    // `expiresInHours`, so the number has to exist somewhere; a day is long
    // enough to survive a delayed mail queue and short enough that a link left
    // in an inbox is not a standing credential. Capped at a week for the same
    // reason `security.access_token_ttl_minutes` is capped at an hour: the word
    // "expiring" in PDD §15 has to keep meaning something.
    default: 24,
    scope: 'brand',
    source:
      'PRD AUTH-3; the `expiresInHours` variable of the `account.verification` template ' +
      '(NOTIFICATION_TEMPLATES) — ADR-017 working default',
    description: 'How long an email-verification link stays valid.',
  }),
  define({
    key: 'security.captcha_provider',
    schema: CaptchaProviderSchema,
    // `none`. A CAPTCHA needs a site key in the client bundle and a secret in
    // the deployment; shipping a provider selected with neither present would
    // make every registration fail closed on the first request. Turning it on
    // is one config write once the keys are deployed.
    default: 'none' as const,
    scope: 'brand',
    source: 'PRD AUTH-4; feature map §1 ("CAPTCHA provider/settings") — ADR-018 working default',
    description:
      'Which bot-check provider verifies tokens: Turnstile, hCaptcha, reCAPTCHA, or none.',
  }),
  define({
    key: 'security.captcha_required_on',
    schema: z.array(CaptchaActionSchema).max(CAPTCHA_ACTIONS.length),
    // The two the P11 prompt names. The list is a row rather than a decorator
    // argument so that an administrator can add `login` during a credential-
    // stuffing run without waiting for a deploy — and remove it afterwards.
    default: ['registration', 'otp_resend'] as const,
    scope: 'brand',
    source: 'P11 prompt ("CAPTCHA … on registration and OTP resend"); PRD AUTH-4',
    description:
      'Which actions demand a CAPTCHA solution. Empty means none, whatever the provider.',
  }),
  define({
    key: 'security.password_reset_ttl_minutes',
    schema: z.int().positive().max(1_440),
    // 60. Shorter than verification by an order of magnitude and deliberately:
    // a reset link is a full account takeover if it is intercepted, whereas a
    // verification link only confirms an address its holder already receives.
    default: 60,
    scope: 'brand',
    source: 'PRD AUTH-3 (password reset); PDD §15 (single-use, expiring) — ADR-017 working default',
    description: 'How long a password-reset link stays valid.',
  }),
  define({
    key: 'security.impersonation_ttl_minutes',
    schema: z.int().positive().max(120),
    // 15. Long enough for a support agent to reproduce what a caller is seeing,
    // short enough that a window left open on a shared desk closes itself. It
    // is not the operator's to choose — an agent asked how long they need will
    // always answer "longer" — which is why it is a row rather than a request
    // field. Capped at two hours so no administrator can turn an impersonation
    // into a standing session.
    default: 15,
    scope: 'brand',
    source:
      'PRD AUTH-7 ("impersonate (audited)"); feature map §1 ("Secure admin impersonation with audit") — ADR-020 working default',
    description: 'How long an administrative impersonation session lasts before it expires.',
  }),
  define({
    key: 'security.impersonation_reason_min_length',
    schema: z.int().min(ADMIN_REASON_MIN_LENGTH).max(200),
    // The schema floor is `ADMIN_REASON_MIN_LENGTH` and the row may only raise
    // it — the same "a config row may tighten a control, never loosen it" rule
    // `security.password_min_length` follows (ADR-014, PRD §12 question 9). So
    // the 400 that P13's acceptance criterion demands cannot be configured away.
    default: ADMIN_REASON_MIN_LENGTH,
    scope: 'brand',
    source: 'PRD AUTH-7; P13 acceptance ("impersonation without reason → 400") — ADR-020',
    description:
      'Minimum length of the reason an administrator must give for an impersonation or an ' +
      'enforcement action. May be raised above the schema floor, never lowered.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Second factors — `AUTH-4`, feature map §1 ("Two-factor authentication",
 * "Passkeys / biometric"). P12.
 * ---------------------------------------------------------------------------
 */

/**
 * The WebAuthn relying party.
 *
 * Three values, and every one of them has to match what the browser sees.
 * `rpId` is the *registrable domain* a passkey is scoped to; `origins` is the
 * exact set of origins an assertion may come from. Both are left **empty by
 * default and derived from `notification.web_base_url`**, which is the origin
 * every other user-facing link is already built on — so a fresh deployment and
 * a preview environment work with no extra configuration, and a deployment that
 * serves the app from a second domain (or from a mobile app with an
 * `android:apk-key-hash:` origin) states it here.
 *
 * Changing `rpId` after passkeys exist **invalidates every one of them** — a
 * credential is bound to the domain that created it and no authenticator will
 * release it to another. That is why it is one field with one meaning rather
 * than something inferred per request, and why the description says so out loud.
 */
const WebAuthnConfigSchema = z
  .object({
    /** What the authenticator's prompt calls this site. Empty → `site.name`. */
    rpName: z.string().max(100),
    /** Registrable domain, no scheme and no port. Empty → derived. */
    rpId: z.string().max(253),
    /** Exact origins an assertion may come from. Empty → derived. */
    origins: z.array(z.string().min(1).max(2_048)).max(20),
  })
  .strict();

const mfaKeys = [
  define({
    key: 'auth.business_2fa',
    schema: TwoFactorPolicySchema,
    // `optional`. PRD AUTH-4 offers both and names neither as the default, and
    // this is the reversible one: turning it on later prompts every business
    // account to enrol at its next sign-in, while shipping `required` would
    // lock out every business account created before anyone could enrol.
    // Recorded as PRD §12 question 24.
    default: 'optional' as const,
    scope: 'brand',
    source:
      'PRD AUTH-4 ("optional or enforced for business accounts"); P12 prompt names the key — ADR-019 working default',
    description:
      'Whether business and organizer accounts must hold a second factor. Consumer accounts ' +
      'are always optional (PRD AUTH-4); internal admin roles are governed by ' +
      'security.mfa_required_for_internal_roles.',
  }),
  define({
    key: 'auth.passkeys_enabled',
    schema: z.boolean(),
    // On. Unlike a CAPTCHA or an OAuth provider, a passkey needs no key
    // material, no vendor account and no client-side secret — the relying party
    // below is derived — so an enabled default is a capability that works, not
    // a broken button. Feature map §1's "Enable passkey providers" is the
    // switch that turns it *off*, which is what this row is for.
    default: true,
    scope: 'brand',
    source: 'PRD AUTH-4 ("passkeys/biometrics"); feature map §1 ("Enable passkey providers")',
    description: 'Offer WebAuthn passkeys for sign-in and as a second factor.',
  }),
  define({
    key: 'auth.webauthn',
    schema: WebAuthnConfigSchema,
    default: { rpName: '', rpId: '', origins: [] },
    scope: 'brand',
    source: 'PRD AUTH-4; W3C WebAuthn Level 3 §5.4.2 (relying-party identifier)',
    description:
      'WebAuthn relying-party identity. Empty values are derived from notification.web_base_url ' +
      'and site.name. Changing rpId invalidates every passkey already registered.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Privacy, retention and erasure — `AUTH-6`, `AUTH-8`, PDD §15 Compliance.
 * Feature map §1 ("Deletion queue, retention config, erasure console"). P12.
 * ---------------------------------------------------------------------------
 */

const privacyKeys = [
  define({
    key: 'privacy.deletion_restore_window_days',
    schema: z.int().positive().max(90),
    // 28, which is the one number in this group the documents actually state
    // (PRD AUTH-6, PDD §15, CLAUDE.md). It is a row rather than a constant
    // because retention periods are the thing a regulator changes, and capped
    // at 90 because "deleted" has to keep meaning something.
    default: 28,
    scope: 'region',
    source: 'PRD AUTH-6 ("28-day restore window"); PDD §15; CLAUDE.md (28-day soft-delete job)',
    description:
      'How long a deleted account can still be restored before it is erased from every store.',
  }),
  define({
    key: 'privacy.erasure_sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // 03:00 UTC daily. "Nightly" is what CLAUDE.md says and no document gives
    // an hour; three in the morning is the quietest part of the day in every
    // region JEIGER launches in and does not collide with the notification
    // engine's own digest windows. Recorded as PRD §12 question 25.
    default: '0 3 * * *',
    scope: 'global',
    source: 'CLAUDE.md (Background work: nightly soft-delete → hard erasure) — ADR-019 default',
    description:
      'When the erasure sweep runs, as a cron pattern in privacy.erasure_sweep_timezone.',
  }),
  define({
    key: 'privacy.erasure_sweep_timezone',
    schema: z.string().min(3).max(64),
    default: 'UTC',
    scope: 'global',
    source: 'ADR-019; the timezone half of privacy.erasure_sweep_cron',
    description: 'IANA timezone the erasure sweep pattern is interpreted in.',
  }),
  define({
    key: 'privacy.erasure_batch_size',
    schema: z.int().min(1).max(1_000),
    // 100 accounts per sweep run. An erasure touches four stores per account,
    // so an unbounded batch is a job that holds a Cassandra and an OpenSearch
    // connection for as long as the backlog takes; the sweep re-enqueues
    // itself while there is more, so the only thing this bounds is one run.
    default: 100,
    scope: 'global',
    source: 'ADR-019; PDD §15 (erasure across four stores)',
    description: 'How many past-window accounts one erasure sweep run erases before rescheduling.',
  }),
  define({
    key: 'privacy.export_download_ttl_hours',
    schema: z.int().positive().max(720),
    // 72. The export is the whole account in one file, so its link is the most
    // valuable URL JEIGER ever emails; three days is long enough to survive a
    // weekend and a delayed mail queue, and short enough that a link left in an
    // inbox is not a standing copy of somebody's life. Recorded as PRD §12
    // question 25.
    default: 72,
    scope: 'region',
    source: 'PRD AUTH-6 ("signed, expiring download") — ADR-019 working default',
    description: 'How long a completed data export stays downloadable before it is deleted.',
  }),
  define({
    key: 'privacy.export_cooldown_hours',
    schema: z.int().nonnegative().max(8_760),
    // 24. GDPR Art. 12(5) permits refusing "manifestly unfounded or excessive"
    // repeat requests, and an export is a full read of every store for one
    // account — cheap to ask for, expensive to serve. A day between requests
    // is invisible to a real subject-access request and stops the endpoint
    // being an amplifier. Zero disables it.
    default: 24,
    scope: 'region',
    source: 'GDPR Art. 12(5) (repetitive requests); PRD AUTH-6 — ADR-019 working default',
    description: 'Minimum gap between two data-export requests from one account. 0 means none.',
  }),
  define({
    key: 'privacy.location_history_lawful_basis',
    schema: z.boolean(),
    // **False, and this is the important default in this file.** PRD AUTH-8 is
    // "login/device/location history *where lawful*" and PDD §15 makes it a
    // per-country flag. Off is the only safe starting point: a country whose
    // rules nobody has checked yet must not have its users' locations recorded
    // while somebody checks. It is region-scoped, so enabling it is a decision
    // taken one jurisdiction at a time — which is what "lawful basis" means.
    default: false,
    scope: 'region',
    source: 'PRD AUTH-8 ("where lawful"); PDD §15 ("lawful-basis flags for location history")',
    description:
      'Whether an approximate location (country, region, city) may be stored on this country’s ' +
      'activity-trail rows. Off means no location is recorded at all, and the row says so.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * PLAN-2 — the entitlement pipeline's own rules (P14 · TASK-014)
 *
 * None of these is a *product* decision: they are the operational knobs of the
 * PDD §6 pipeline — how long a resolved matrix may be stale, when the quota
 * period boundary falls, and when the two maintenance jobs run. The product
 * decisions (which plan grants what, how many SuperSwipes a week) are
 * `entitlements` rows an administrator writes, not keys, which is why nothing
 * of that kind appears here. See PRD §12 question 33.
 * ---------------------------------------------------------------------------
 */

const entitlementKeys = [
  define({
    key: 'entitlement.cache_ttl_seconds',
    schema: z.int().min(1).max(60),
    // PDD §6 says the resolved entitlement is "cached in Redis, invalidated on
    // plan change", and the P14 prompt caps it at 60 seconds. The cap is in the
    // *schema* rather than only in the default: invalidation on
    // `subscription.changed` is the mechanism that matters, and this TTL is the
    // bound on how wrong the cache can be when that message is lost. An
    // administrator may shorten it; nobody may lengthen it past the ceiling the
    // design document sets.
    default: 60,
    scope: 'global',
    source: 'PDD §6 ("cached in Redis, invalidated on plan change"); P14 prompt ("TTL ≤60s")',
    description:
      'How long a resolved entitlement matrix is reused before it is read again. The ceiling on ' +
      'how stale a capability can be when a subscription.changed message is lost.',
  }),
  define({
    key: 'quota.week_starts_on',
    schema: z.enum(['monday', 'sunday']),
    // Monday. ISO-8601 says so, `date_format` already defaults to the ISO form,
    // and a "SuperSwipes/wk" allowance has to refill on a day both the server
    // and the screen that shows "resets Monday" agree on. Region-scoped,
    // because the answer genuinely differs by market. Recorded as PRD §12
    // question 34.
    default: 'monday',
    scope: 'region',
    source: 'Feature map §29 ("SuperSwipes/wk"); ISO-8601 — ADR-021 default',
    description: 'Which day a weekly quota period begins on, in the account’s region.',
  }),
  define({
    key: 'quota.reset_timezone',
    schema: z.string().min(3).max(64),
    // UTC, and it is the *boundary* timezone rather than a display one: two
    // replicas computing a period start must agree to the second, and the
    // account's local midnight is not something the resolver can know without
    // a profile read on every gated action.
    default: 'UTC',
    scope: 'region',
    source: 'ADR-021; the timezone half of every quota period boundary',
    description: 'IANA timezone the daily, weekly and monthly quota boundaries are computed in.',
  }),
  define({
    key: 'quota.reset_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Ten past midnight, so the sweep runs *after* the boundary it is rolling
    // rather than racing it. It rolls the durable `quotas` rows; the Redis
    // counters need no sweep at all, because their key embeds the period start
    // and a new period is a key that does not exist yet. This job is therefore
    // never on the correctness path — which is the property that lets it run
    // once a day rather than at every timezone's midnight.
    default: '10 0 * * *',
    scope: 'global',
    source: 'PDD §6 ("quotas live in Redis with a weekly/daily reset scheduler") — ADR-021 default',
    description:
      'When the quota reset sweep rolls expired quotas rows to the next period, as a cron ' +
      'pattern in quota.reset_timezone.',
  }),
  define({
    key: 'quota.reconcile_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // 03:30 UTC — nightly, as CLAUDE.md requires, and half an hour after the
    // erasure sweep so the two heaviest scheduled jobs do not contend for the
    // same connections.
    default: '30 3 * * *',
    scope: 'global',
    source: 'PDD §6 ("the durable copy in quotas is reconciled nightly"); CLAUDE.md — ADR-021',
    description:
      'When the nightly reconciliation copies Redis quota counters into the quotas table.',
  }),
  define({
    key: 'quota.reconcile_batch_size',
    schema: z.int().min(1).max(10_000),
    // 500 rows per run, re-enqueuing while there is more — the shape
    // `privacy.erasure_batch_size` uses, at a larger number because a
    // reconciliation row is one Redis GET and one upsert rather than a delete
    // across four stores.
    default: 500,
    scope: 'global',
    source: 'ADR-021; mirrors privacy.erasure_batch_size',
    description: 'How many quotas rows one reconciliation run processes before re-enqueuing.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Feature map §2 — User Profiles (`PROF-1`, `PROF-3`, `PROF-5`), P18
 *
 * §2's Super Admin column names five settings by description and no value:
 * "naming/bio rules", "Completion rules engine", "Visibility of activity
 * stats", "Third-party integration, display limits" (Spotify) and "Privacy
 * defaults & rule config". The last is `DEFAULT_PROFILE_PRIVACY` in
 * `profile.ts` rather than a row, because a privacy default that an
 * administrator could loosen platform-wide would re-publish, retroactively,
 * what every user who never touched the setting chose by not touching it.
 *
 * The rest are here, on ADR-014 rule 8's terms: keys derived from the
 * description, working defaults given, each sourced.
 * ---------------------------------------------------------------------------
 */

/**
 * The Spotify profile integration (`PROF-2`, feature map §2, §36).
 *
 * Shaped like `OauthProviderConfigSchema` above and deliberately not merged
 * with it: `oauth.providers` is how somebody **signs in**, and this is a
 * display list attached to a profile that is already signed in. Merging them
 * would put a provider in the sign-in picker the moment it was enabled for a
 * profile field.
 *
 * `clientSecret` is absent for the same reason it is absent there — it is an
 * environment value (`SPOTIFY_CLIENT_SECRET`), and a provider whose secret is
 * not deployed resolves **disabled** rather than broken. `apiBaseUrl` is
 * additional because, unlike a sign-in, this integration reads a resource
 * after the exchange.
 *
 * There is no `maxArtists` key: `PROF-2`'s limit of ten is `maxSelections` on
 * the `spotify_artists` catalogue row, and a second place to write it is a
 * second answer waiting to disagree.
 */
const SpotifyIntegrationSchema = z
  .object({
    enabled: z.boolean(),
    /** Public by design — it appears in the authorization URL. */
    clientId: z.string().max(400),
    endpoints: z.object({ authorization: z.url(), token: z.url() }).strict(),
    apiBaseUrl: z.url(),
    scopes: z.array(z.string().min(1).max(100)).min(1).max(20),
    redirectUri: z.url().optional(),
  })
  .strict();

/** Off, with the endpoints Spotify's Web API documentation publishes. */
const SPOTIFY_INTEGRATION_DEFAULT = {
  enabled: false,
  clientId: '',
  endpoints: {
    authorization: 'https://accounts.spotify.com/authorize',
    token: 'https://accounts.spotify.com/api/token',
  },
  apiBaseUrl: 'https://api.spotify.com/v1',
  // The one scope `GET /me/top/artists` documents. Asking for more would be
  // asking a user to grant access this platform has no use for.
  scopes: ['user-top-read'],
} as const satisfies z.infer<typeof SpotifyIntegrationSchema>;

const profileKeys = [
  define({
    key: 'profile.display_name_min_length',
    schema: z.int().min(1).max(100),
    // Two. One character is a name in several scripts and refusing it would be
    // a rule about alphabets rather than about names; zero is the empty string,
    // which `null` already says.
    default: 2,
    scope: 'brand',
    source: 'Feature map §2 ("naming/bio rules") — ADR-025 working default',
    description: 'Shortest display name a profile may carry.',
  }),
  define({
    key: 'profile.display_name_max_length',
    schema: z.int().min(1).max(200),
    // Fifty. Long enough for a full name with honorifics in any script the
    // platform serves, short enough that a masonry card and a message header
    // do not have to truncate every name they render.
    default: 50,
    scope: 'brand',
    source: 'Feature map §2 ("naming/bio rules") — ADR-025 working default',
    description: 'Longest display name a profile may carry.',
  }),
  define({
    key: 'profile.display_name_pattern',
    schema: z.string().min(1).max(500),
    /*
     * What a name may be *made of*, as a JavaScript regular expression source
     * compiled with the `u` flag (`checkDisplayName`).
     *
     * Letters, marks, digits, spaces and the four punctuation characters names
     * actually contain — `'` (O'Neill), `-` (Anne-Marie), `.` (Jr.) and `_`.
     * It is a **shape**, not a wordlist: display-name moderation is Trust &
     * Safety's (P25), and a config row is the wrong place to keep one.
     *
     * `\p{M}` is not decoration: without it every Devanagari and Thai name is
     * refused, because their vowel signs are combining marks rather than
     * letters.
     */
    default: "^[\\p{L}\\p{M}\\p{N} '\\-._]+$",
    scope: 'brand',
    source: 'Feature map §2 ("naming/bio rules") — ADR-025 working default',
    description:
      'Characters a display name may contain, as a JavaScript regular expression compiled with ' +
      'the unicode flag. A shape, not a wordlist — banned words are Trust & Safety.',
  }),
  define({
    key: 'profile.bio_max_length',
    schema: z.int().min(1).max(10_000),
    // Five hundred. The same order as a prompt answer (`PromptAnswerSchema`),
    // which is the other free-text field a profile carries, so the two do not
    // imply different amounts of writing.
    default: 500,
    scope: 'brand',
    source: 'Feature map §2 ("naming/bio rules") — ADR-025 working default',
    description: 'Longest bio a profile may carry.',
  }),
  define({
    key: 'profile.field_text_max_length',
    schema: z.int().min(1).max(2_000),
    // Two hundred, for a `text` catalogue field — occupation, education. A
    // fifth of the bio, because these are labels rather than prose.
    default: 200,
    scope: 'brand',
    source: 'Feature map §2 ("Profile field manager") — ADR-025 working default',
    description: 'Longest answer a free-text profile field accepts.',
  }),
  define({
    key: 'profile.field_number_range',
    schema: z
      .object({ min: z.int(), max: z.int() })
      .strict()
      .refine((value) => value.min < value.max, {
        message: 'min must be below max',
        path: ['min'],
      }),
    /*
     * The bounds a `number` catalogue field accepts. One row rather than two,
     * because the two are only meaningful together and a pair of keys can be
     * written into an order that refuses everything.
     *
     * `0` to `500` is a range, not a claim about height: the only `number`
     * field the catalogue ships is height in centimetres, and this is wide
     * enough that the *field's* plausible values are a question for whoever
     * writes its options rather than a limit hidden in a shared key.
     */
    default: { min: 0, max: 500 },
    scope: 'global',
    source: 'Feature map §2 ("Profile field manager", height in cm) — ADR-025 working default',
    description: 'Inclusive bounds a numeric profile field answer must fall within.',
  }),
  define({
    key: 'profile.completion_weights',
    schema: z.record(z.string().min(1).max(100), z.number().min(0).max(100)),
    /*
     * Empty, and that is not the same as having no answer.
     *
     * An element with no weight weighs **one** (`computeProfileCompletion`), so
     * an empty map means every applicable element counts the same — the only
     * weighting that expresses no product preference, which is why this key is
     * not in `CONFIG_KEYS_WITHOUT_DEFAULT` beside the ranking weights of PRD
     * §12 question 8. Writing `{"photo": 3}` makes a photo worth three
     * ordinary elements; writing `{"language": 0}` stops language counting.
     */
    default: {},
    scope: 'brand',
    source: 'Feature map §2 ("Completion rules engine") — ADR-025',
    description:
      'Per-element weights for the profile completion percentage. An element with no entry ' +
      'weighs one; an element weighted zero does not count.',
  }),
  define({
    key: 'profile.visible_stats',
    schema: z.array(z.string().min(1).max(60)).max(20),
    // The three feature map §2 names, in the order it names them. A stat listed
    // here that no module contributed is simply absent — the registry decides
    // what exists, this decides what is shown.
    default: ['member_since', 'rsvp_count', 'review_count'],
    scope: 'brand',
    source:
      'Feature map §2 ("Member-since, RSVP count, review count … Visibility of activity stats")',
    description: 'Which contributed activity statistics a profile displays, in display order.',
  }),
  define({
    key: 'profile.recommendation_rules',
    schema: ProfileRecommendationRulesSchema,
    /*
     * P87d · `PROF-6`. Feature map §2 row 22's Super Admin column is "Sharing
     * flag, **deep-link security**, referral analytics"; the middle of those
     * three is a link's lifetime and how many of them one account may have
     * outstanding, and no document gives a number for either (PRD §12 q673).
     *
     * A working default rather than none, because both numbers are
     * *restrictions*: with no row a link would never expire and an account
     * could mint without bound, which is wider than anything an administrator
     * would have chosen. `dating.instant_match_rules`' posture, and the
     * opposite of `moderation.thresholds`', which decides *against* somebody.
     *
     * `global` rather than `region`: a link's lifetime is not a fact about a
     * market. What a market decides is whether `PROF-6` runs there at all, and
     * that is the `profile_recommendations` flag's country targeting.
     */
    default: DEFAULT_PROFILE_RECOMMENDATION_RULES,
    scope: 'global',
    source:
      'Feature map §2 row 22 ("deep-link security") — no documented lifetime and no documented ' +
      'cap (PRD §12 q673)',
    description:
      'Recommend-a-profile links: how many hours one lives, and how many unaccepted links one ' +
      'account may have open at a time.',
  }),
  /*
   * P84c · `PROF-4`'s AI half and feature map §2's "Photo ranking model, AI
   * feedback flags, guidance prompts, cohorts" (ADR-098).
   *
   * Of those four administrator controls, two already exist and need no key:
   * the **flag** is `ai_photo_feedback` and the **cohorts** are its `beta`
   * state plus `targeting.cohort` (ADR-015). So what is left here is the same
   * three things every AI family holds — which prompt, how long a person waits,
   * and how much is shown to the model.
   *
   * Both prompt keys ship **named but unregistered** (q586's posture): a fresh
   * deployment refuses at `unknown_prompt`, before `can()` and before a vendor,
   * and an administrator reading the key knows what to call the prompt they
   * write. Both prompts should name `photo.insights` as their `feature_key` —
   * unlike P84b's two, which name none, because these are triggered by a person
   * with an account and §29 sells exactly this capability.
   */
  define({
    key: 'profile.guidance_prompt_key',
    schema: AiPromptKeySchema,
    default: 'profile.guidance',
    scope: 'global',
    source: 'Feature map §2 ("guidance prompts"), §33; PRD PROF-4 — ADR-098',
    description:
      'The `ai_prompts` key that advises somebody on their own profile; must answer {"tips":[{"area":"<a completion element key it was offered>","text":…}]}. Ships unregistered, so no guidance is offered until an administrator writes one.',
  }),
  define({
    key: 'profile.guidance_timeout_ms',
    schema: z.int().min(100).max(30_000),
    /*
     * Twelve seconds. Between the drafter's ten and the planner's fifteen, and
     * for the drafter's reason: somebody is looking at a spinner, and the
     * answer is a handful of short sentences rather than a page of prose.
     */
    default: 12_000,
    scope: 'global',
    source: 'Feature map §2 ("guidance prompts") — no documented number; ADR-098 working default',
    description:
      'How long profile guidance waits for the model before it answers `available: false`.',
  }),
  define({
    key: 'profile.photo_insights_prompt_key',
    schema: AiPromptKeySchema,
    // A **vision** prompt: `AiService.vision` refuses a row whose `capability`
    // is anything else, because the row's capability is what picks the provider
    // and a chat row here would send somebody's photographs to whichever vendor
    // this deployment chose for text.
    default: 'profile.photo_insights',
    scope: 'global',
    source: 'Feature map §2 ("Photo ranking model"), §33 ("photo feedback, Best Photo") — ADR-098',
    description:
      'The `ai_prompts` key, of capability `vision`, that reviews somebody’s own photographs; must answer {"best":"<a tag it was offered>","why":…,"notes":[{"photo":"<tag>","text":…}]}. Ships unregistered.',
  }),
  define({
    key: 'profile.photo_insights_timeout_ms',
    schema: z.int().min(100).max(30_000),
    /*
     * Twenty seconds, the longest synchronous bound in the codebase — and the
     * reason is the images. A vision call over half a dozen photographs is
     * genuinely slower than any text prompt, and a bound below what the work
     * takes turns a working feature into an intermittent one that has already
     * been paid for.
     */
    default: 20_000,
    scope: 'global',
    source:
      'Feature map §2 ("Photo ranking model") — no documented number; ADR-098 working default',
    description:
      'How long photo feedback waits for the model before it answers `available: false`.',
  }),
  define({
    key: 'profile.photo_insights_max',
    schema: z.int().min(0).max(24),
    /*
     * The cost lever, and for a vision call it is nearly the whole cost: what
     * one of these bills is mostly how many pictures went out.
     *
     * Six, because `PROF-2` gives a profile a handful of photographs and "rank
     * all of mine" is the question the feature asks. It is bounded above by
     * `ai.max_images_per_call`, which the engine refuses over rather than
     * truncating — so raising this alone does not raise the spend.
     *
     * **Zero answers `available: false` without touching the flag**, which is
     * how a deployment offers written guidance and not photo feedback.
     */
    default: 6,
    scope: 'region',
    source:
      'Feature map §2 ("Photo ranking model") — no documented number; ADR-098 working default',
    description:
      'How many of somebody’s own photographs a Best Photo call shows the model. Zero offers no photo feedback at all. Bounded above by `ai.max_images_per_call`.',
  }),
  define({
    key: 'spotify.integration',
    schema: SpotifyIntegrationSchema,
    default: SPOTIFY_INTEGRATION_DEFAULT,
    scope: 'brand',
    source:
      'Feature map §2 ("Spotify artists (max 10) … Third-party integration, display limits"), ' +
      '§36 (Integrations); endpoints from Spotify’s published Web API documentation',
    description:
      'Spotify profile integration: enabled, client id, endpoints and scopes. The client secret ' +
      'is an environment value, never a row — a provider whose secret is not deployed resolves ' +
      'disabled. How many artists are stored is the catalogue’s maxSelections, not a key here.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Business listings — BIZ-1, BIZ-2, BIZ-4, BIZ-7, P19
 * ---------------------------------------------------------------------------
 */

const businessKeys = [
  define({
    key: 'business.slug_max_length',
    schema: z.int().min(8).max(200),
    // Eighty. Long enough for "joes-artisan-coffee-roasters-shoreditch", short
    // enough to stay a URL a person can read out.
    default: 80,
    scope: 'brand',
    source:
      'Feature map §7 ("Business name, slug/URL … slug management") — ADR-026 working default',
    description: 'Longest slug a business URL may carry.',
  }),
  define({
    key: 'business.description_max_length',
    schema: z.int().min(100).max(100_000),
    // Five thousand. Ten times a profile bio, because §7 puts "description,
    // specialties, history, meet-the-owner" on one page and a business page is
    // the long-form surface a profile is not.
    default: 5_000,
    scope: 'brand',
    source: 'Feature map §7 ("description, specialties, history") — ADR-026 working default',
    description: 'Longest description, history or meet-the-owner biography a listing may carry.',
  }),
  define({
    key: 'business.specialties_max',
    schema: z.int().min(1).max(100),
    // Ten. §7 calls specialties a list beside the description; more than ten
    // stops being a list and starts being the description again.
    default: 10,
    scope: 'brand',
    source: 'Feature map §7 ("specialties") — ADR-026 working default',
    description: 'How many specialties a listing may name.',
  }),
  define({
    key: 'business.max_attributes_per_business',
    schema: z.int().min(1).max(500),
    // A hundred, which is the eleven `TAX-3` families several times over. It is
    // a ceiling against a scripted write, not a curation rule: which attributes
    // a category offers is the taxonomy's decision.
    default: 100,
    scope: 'global',
    source:
      'Feature map §7 ("amenities, services (unlimited) … Taxonomy & validation"); §38 limits — ADR-026',
    description: 'How many attribute answers one listing may store.',
  }),
  define({
    key: 'business.hot_and_new_days',
    schema: z.int().min(1).max(365),
    // Ninety. Feature map §7 names the badge and gives no window; a quarter is
    // long enough that a seasonal business is still "new" when its season
    // starts, short enough that the badge means something.
    default: 90,
    scope: 'region',
    source: 'Feature map §7 ("Hot & New … Badge engine") — ADR-026 working default',
    description: 'How long after creation a listing carries the Hot & New badge.',
  }),
  define({
    key: 'business.duplicate_thresholds',
    schema: DuplicateThresholdsSchema,
    /*
     * Feature map §8 names a "duplicate-detection engine" and gives no numbers.
     * These four have a default rather than sitting in
     * `CONFIG_KEYS_WITHOUT_DEFAULT` because, unlike a tax rate or a ranking
     * weight, the *consequence* of getting them wrong is a queue item rather
     * than a wrong charge or a shipped ranking: too loose sends a real listing
     * to a human, too tight lets a duplicate through to be merged later. Both
     * are recoverable, and refusing to detect duplicates until somebody picks a
     * number would be worse than either.
     *
     * 0.85 similarity is roughly "one typo in a short name"; 150 m is the same
     * building or the one next door; 0.9 auto-rejects only a near-identical
     * name at that distance; 0.6 sends the rest to review.
     */
    default: { nameSimilarity: 0.85, distanceM: 150, autoRejectScore: 0.9, reviewScore: 0.6 },
    scope: 'region',
    source: 'Feature map §8 ("duplicate-detection engine") — ADR-026 working default',
    description:
      'Name similarity, proximity and the two score cut-offs the duplicate-detection engine ' +
      'uses to send an add-a-business submission through, to review, or back.',
  }),
  define({
    key: 'business.submission_verify_ttl_hours',
    schema: z.int().min(1).max(720),
    // Forty-eight, the same order as `security.email_verification_ttl_hours`:
    // it is the same kind of proof about the same kind of address, and two
    // different windows would be two different answers to one question.
    default: 48,
    scope: 'global',
    source: 'Feature map §8 ("email verify") — ADR-026 working default',
    description: 'How long the email-verification link on a business submission stays valid.',
  }),
  define({
    key: 'business.claim_auto_approve',
    schema: z.boolean(),
    /*
     * **False, and this is the one default here that is a safety decision.**
     * A claim hands somebody the dashboard, the inbox and eventually the
     * billing relationship of a business they may not own. Feature map §8 puts
     * "Claim approval, ownership review" in the Super Admin column, so a human
     * decides; the key exists because an operator running a verified-domain
     * market may reasonably automate it later.
     */
    default: false,
    scope: 'region',
    source: 'Feature map §8 ("Claim approval, ownership review") — ADR-026 working default',
    description:
      'Whether a claim whose email verification passed is approved without a human. Off: a ' +
      'claim transfers control of a listing, and §8 puts that decision with an administrator.',
  }),
  define({
    key: 'business.venue_capacity_max',
    schema: z.int().min(1).max(1_000_000),
    // Fifty thousand — a stadium. A ceiling against a typo, not a statement
    // about what a venue may be.
    default: 50_000,
    scope: 'global',
    source: 'Feature map §7 ("Mark available as venue, capacity") — ADR-026 working default',
    description: 'Largest capacity a venue-capable listing may declare.',
  }),
  define({
    key: 'business.highlight_keys',
    schema: z.array(z.string().trim().min(1).max(60)).max(100),
    /*
     * **Empty, and that is the answer rather than the absence of one.**
     * Feature map §7 gives the Super Admin "highlight definitions" and names
     * not one highlight. An empty list means the *feature* is live — the
     * column, the `@Requires('highlights')` gate and the editor all exist — and
     * nothing is selectable until an administrator writes the vocabulary.
     * Seeding "Free Wi-Fi" here would be this repository inventing a product
     * decision and then enforcing it.
     */
    default: [],
    scope: 'brand',
    source: 'Feature map §7 ("Business Highlights … highlight definitions") — ADR-026',
    description:
      'The highlight keys a business may select. Empty until an administrator defines the ' +
      'vocabulary — the gate is real, the list is theirs.',
  }),
  define({
    key: 'business.response_quality',
    schema: z
      .object({
        minRatePct: z.int().min(0).max(100),
        maxMedianMinutes: z.int().min(1).max(10_080),
      })
      .strict(),
    // The thresholds feature map §7's response-quality badge would use. They
    // have a default because they are only ever read once P24 supplies the
    // inbox statistics, and until then no listing has a response rate at all —
    // so nothing is awarded or withheld on the strength of this number.
    default: { minRatePct: 90, maxMedianMinutes: 240 },
    scope: 'brand',
    source: 'Feature map §7 ("response-quality badge … AI scoring") — ADR-026 working default',
    description:
      'Reply rate and median reply time a listing must reach for the response-quality badge. ' +
      'Unused until P24’s business inbox measures either.',
  }),
  define({
    key: 'business.api_fields',
    schema: z.array(z.string().trim().min(1).max(60)).max(200),
    /*
     * **Empty, for the reason `business.highlight_keys` is.** Feature map §7's
     * last row is "Public Places-style API exposure … API field config" with no
     * field list, and P91 builds the public API. An empty list means nothing is
     * exposed — the safe end of a decision about what leaves the platform.
     */
    default: [],
    scope: 'global',
    source: 'Feature map §7 ("Public Places-style API exposure … API field config"); P91 — ADR-026',
    description:
      'Which listing fields the public Places-style API exposes. Empty until P91 builds that ' +
      'API and an administrator opts fields into it.',
  }),

  /*
   * -------------------------------------------------------------------------
   * P82 · `PAGE-1` — page upgrades, posts and the portfolio (feature map §25)
   *
   * §25's Super Admin column is the shopping list: "Badge creation,
   * subscription rules, CTA templates, limits, plan mgmt" for the upgrades,
   * "Moderation, scheduling, distribution, campaign engine" for the posts, and
   * "Category eligibility, limits, labels" for the portfolio.
   *
   * **Not one number below comes from a requirement.** No document says how far
   * ahead a post may be scheduled, how long it may stay up, how many a business
   * may keep or how many photos an album holds — so every default is an ADR-090
   * working value and each says which way it errs. `business.post_review_mode`
   * is the one setting with an argument rather than a number, and it is the
   * only one that differs from its obvious sibling (`ads.review_mode`): see its
   * note. PRD §12 q547 records the lot.
   * -------------------------------------------------------------------------
   */
  define({
    key: 'business.post_max_schedule_days',
    schema: z.int().min(1).max(730),
    // Ninety days. A seasonal post is the long case — a restaurant queues its
    // December menu in October — and a horizon measured in years would be a
    // queue of delayed jobs nobody remembers writing.
    default: 90,
    scope: 'brand',
    source: 'Feature map §25 ("schedule") — ADR-090 working default (PRD §12 q547)',
    description: 'How far ahead a business post may be scheduled.',
  }),
  define({
    key: 'business.post_max_live_days',
    schema: z.int().min(1).max(730),
    // A year. Long enough that "no expiry" is the ordinary choice, short enough
    // that a promotion cannot outlive the thing it promotes by default.
    default: 365,
    scope: 'brand',
    source: 'Feature map §25 ("expiry") — ADR-090 working default (PRD §12 q547)',
    description: 'How long a published business post may stay up before it expires.',
  }),
  define({
    key: 'business.posts_max_live',
    schema: z.int().min(1).max(1_000),
    // Fifty live at once. A ceiling on a page, not on a year: an expired post
    // does not count, so a business that posts weekly never meets it.
    default: 50,
    scope: 'brand',
    source: 'Feature map §25 ("limits") — ADR-090 working default (PRD §12 q547)',
    description: 'Published or scheduled posts one business may hold at once.',
  }),
  define({
    key: 'business.post_review_mode',
    schema: BusinessPostReviewModeSchema,
    /*
     * **`auto`, and it differs from `ads.review_mode` on purpose.** An
     * advertisement is placed on other people's surfaces, so `manual` is the
     * right posture there. A business post appears on the business's own page
     * and in the inboxes of accounts that chose to follow it; its photos
     * already pass the `MED-1` moderation pipeline before they persist, and a
     * `remove_content` decision takes one down. Shipping `manual` would put
     * every daily special behind a queue nobody staffs — the feature would be
     * live and unusable. One config write is the other posture.
     */
    default: 'auto',
    scope: 'region',
    source:
      'Feature map §25 ("Moderation") — ADR-090 (PRD §12 q547); `ads.review_mode` for the shape',
    description:
      'Whether a business post waits for an administrator before it may publish (manual) or is ' +
      'approved on submission (auto).',
  }),
  define({
    key: 'business.post_sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Every ten minutes. The delayed jobs do the work; this only catches a post
    // whose job was lost, and nobody is watching a screen for it — which is
    // exactly why the sweep exists at all.
    default: '*/10 * * * *',
    scope: 'global',
    source: 'Feature map §25 ("scheduling") — ADR-090 working default',
    description:
      'How often the bookkeeping sweep looks for a post due to publish or expire whose delayed job never arrived.',
  }),
  define({
    key: 'business.post_promotion_page_size',
    schema: z.int().min(1).max(1_000),
    // Two hundred recipients per trigger — the `EventService.announce` batch
    // size, for the same reason: one trigger per follower would be one job per
    // follower, and the sentence is identical for all of them.
    default: 200,
    scope: 'global',
    source: 'Feature map §25 ("feed reach, email promotion") — ADR-090 working default',
    description: 'Followers addressed by one notification trigger when a post is promoted.',
  }),
  define({
    key: 'business.post_promotion_max_recipients',
    schema: z.int().min(0).max(1_000_000),
    // Ten thousand. A ceiling per post rather than per business, so a listing
    // with half a million followers cannot enqueue half a million sends from
    // one click; the cap is written to the log rather than silently applied.
    default: 10_000,
    scope: 'brand',
    source: 'Feature map §25 ("feed reach") — ADR-090 working default (PRD §12 q547)',
    description: 'Followers one promoted post may reach. The rest are recorded, not notified.',
  }),
  define({
    key: 'business.portfolio_max_albums',
    schema: z.int().min(1).max(500),
    // Fifty albums. The §25 row says "limits" and names no number.
    default: 50,
    scope: 'brand',
    source: 'Feature map §25 ("Category eligibility, limits, labels") — ADR-090 working default',
    description: 'Portfolio albums one business may hold.',
  }),
  define({
    key: 'business.portfolio_max_items_per_album',
    schema: z.int().min(2).max(200),
    // Thirty photos. Two is the floor because a before/after pair is the
    // smallest album §25 describes.
    default: 30,
    scope: 'brand',
    source: 'Feature map §25 ("albums … photos, before/after") — ADR-090 working default',
    description: 'Photos one portfolio album may hold.',
  }),
  define({
    key: 'business.portfolio_labels',
    schema: z.array(z.string().trim().min(1).max(60)).max(100),
    /*
     * **Empty, for the reason `business.highlight_keys` is.** §25 gives the
     * Super Admin "labels" and names not one. An empty list means the feature
     * is live and nothing is selectable until an administrator writes the
     * vocabulary.
     */
    default: [],
    scope: 'brand',
    source: 'Feature map §25 ("Category eligibility, limits, labels") — ADR-026’s argument',
    description:
      'Labels a portfolio album may carry. Empty until an administrator defines the vocabulary.',
  }),
  define({
    key: 'business.portfolio_ai_prompt_key',
    schema: z.string().trim().min(1).max(120).nullable(),
    /*
     * **`null`, so the model is never asked.** §25's row ends with "AI
     * organization" and no document says what it should do, what it should be
     * shown or what it should cost. The P71 posture: a capability whose
     * threshold ships unset is a capability that is *never invoked*, so a fresh
     * deployment sends no portfolio copy to a vendor. An administrator naming a
     * catalogued `ai_prompts` key turns it on.
     */
    default: null,
    scope: 'global',
    source: 'Feature map §25 ("AI organization") — ADR-090 (PRD §12 q549)',
    description:
      'The `ai_prompts` key that suggests an order for a portfolio album’s photos. Unset means the model is never asked.',
  }),

  /*
   * -------------------------------------------------------------------------
   * P82 · `PAGE-1` — sponsors (feature map §25 row 5)
   *
   * §25 gives the Super Admin "Approve, file validation, URL policy, visibility
   * rules". Approval is the row's own `status`, file validation is the `MED-1`
   * pipeline a logo already passes, and visibility is "approved, in the owner's
   * order" — which leaves two settings.
   * -------------------------------------------------------------------------
   */
  define({
    key: 'sponsor.max_per_scope',
    schema: z.int().min(1).max(200),
    // Twenty logos on one page. §25 names no number; past this a sponsor strip
    // stops being a credit and becomes a directory.
    default: 20,
    scope: 'brand',
    source: 'Feature map §25 ("Sponsors … order") — ADR-090 working default (PRD §12 q547)',
    description: 'Sponsors one group, network or the platform may hold at once.',
  }),
  define({
    key: 'sponsor.url_policy',
    schema: ProductUrlPolicySchema,
    /*
     * The same shipped posture `product.url_policy` takes, and deliberately its
     * own row rather than a second reader of that one: a sponsor's link and a
     * product's Visit Site link are different editorial decisions, and an
     * operator blocking a host on one has not said anything about the other.
     * The *rule* is shared — `isProductUrlAllowed` is the only URL check either
     * uses — which is the half that must not drift.
     */
    default: { allowedSchemes: ['https'], blockedHosts: [] },
    scope: 'global',
    source: 'Feature map §25 ("URL policy") — ADR-027’s argument, ADR-090',
    description:
      'Schemes a sponsor’s link may use, and the hosts it may not point at. A blocked host blocks its subdomains too.',
  }),
  /*
   * P84b · `AI-1`, `BIZ-6` — the business digest (ADR-097).
   *
   * Feature map §33 gives "business summaries, review highlights & insights,
   * Popular Offerings/dishes" one administrator control, "Prompts", and §9
   * gives the card "AI config". So: a prompt key, a bound, what the model is
   * shown, and when it is rebuilt. Nothing here prices the feature — §29 sells
   * no tier of it, which is why the prompt carries **no feature key** and the
   * whole cost lever is `ai_prompts.daily_limit` plus the refresh rule.
   */
  define({
    key: 'business.ai_digest_prompt_key',
    schema: AiPromptKeySchema,
    // Named but unregistered, like every prompt key since P71: `ai_prompts` is
    // empty, so gate 2 refuses at `unknown_prompt` before anything is spent,
    // and an administrator reading the key knows what to call the row.
    default: 'business.digest',
    scope: 'global',
    source:
      'Feature map §33 ("business summaries, review highlights…", "Prompts"); §9 ("AI config")',
    description:
      'The `ai_prompts` key that writes a business digest; must answer {"summary","summaryCitations","highlights":[{"text","source"}],"offerings":[{"product","why"}]} naming only the tags it was offered. With no such prompt, no business has a digest.',
  }),
  define({
    key: 'business.ai_digest_timeout_ms',
    schema: z.int().min(100).max(120_000),
    /*
     * Thirty seconds, which is *longer* than every P84a bound rather than
     * shorter — and that is the whole difference between the two families.
     * Nobody is holding an HTTP request open for this: it runs in
     * `api-worker`, so the bound exists to stop one business's job occupying a
     * worker slot, not to answer a person.
     */
    default: 30_000,
    scope: 'global',
    source: 'Feature map §33 ("Prompts") — no number documented; ADR-097 working default',
    description: 'How long one business-digest job waits for the model before it gives up.',
  }),
  define({
    key: 'business.ai_digest_grounding',
    schema: z
      .object({
        reviews: z.int().min(0).max(200),
        products: z.int().min(0).max(100),
        excerpt: z.int().min(80).max(2_000),
      })
      .strict(),
    /*
     * The `qa.rag_grounding` shape and its argument: how much of the page the
     * model is shown, bounded per line rather than per block. `reviews: 0`
     * starves the digest — there is nothing to cite — which is a second,
     * narrower switch than the flag and deliberately not the one to reach for.
     */
    default: { reviews: 40, products: 30, excerpt: 400 },
    scope: 'region',
    source: 'Feature map §33 ("Prompts") — mirrors qa.rag_grounding; ADR-097',
    description:
      'How many reviews and how many of the listing’s own products a business digest is grounded in, and how long each excerpt may be.',
  }),
  define({
    key: 'business.ai_digest_refresh',
    schema: z
      .object({
        minReviews: z.int().min(1).max(1_000),
        minIntervalHours: z.int().min(1).max(8_760),
        reviewDelta: z.int().min(1).max(1_000),
      })
      .strict(),
    /*
     * Five reviews before there is anything worth summarising, a week between
     * rebuilds, and five reviews of movement to earn one. `minIntervalHours`
     * is the real cost control: without it a popular listing would pay for a
     * model call every time somebody wrote a sentence about it.
     *
     * `minReviews` also takes a digest **down** when moderation or an erasure
     * drops a listing below it — see `businessDigestAction`.
     */
    default: { minReviews: 5, minIntervalHours: 168, reviewDelta: 5 },
    scope: 'region',
    source: 'Feature map §33 — no numbers documented; ADR-097 working defaults',
    description:
      'When a business digest is (re)written: the fewest reviews worth summarising, the shortest gap between rebuilds, and how much the review count must move to earn one.',
  }),
  define({
    key: 'business.ai_digest_sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Nightly, off-peak. `review.created` fires only on somebody's *first*
    // review of an entity, so edits, deletions and moderation never enqueue
    // anything — this is what carries them in.
    default: '20 4 * * *',
    scope: 'global',
    source: 'ADR-097; mirrors business.post_sweep_cron',
    description:
      'When the business-digest sweep looks for listings whose reviews have moved (UTC).',
  }),
  define({
    key: 'business.ai_digest_sweep_max',
    schema: z.int().min(0).max(5_000),
    /*
     * A ceiling on a *vendor bill*, not on a database read: two hundred
     * rebuilds is the most one night can cost, and the rest wait for the next.
     * Zero switches the sweep off without touching the flag.
     */
    default: 200,
    scope: 'global',
    source: 'ADR-097 — no number documented; the business.post_sweep batch shape',
    description: 'The most business digests one sweep rebuilds before it stops until tomorrow.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Products — BIZ-3, and the data half of HOME-3 and HOME-6, P20
 *
 * Feature map §6 and §7 give the Super Admin "Product catalog moderation,
 * image policies", "Product moderation, limits", "Like CRUD, visualization,
 * limits" and "URL moderation, click tracking". Four settings, none of them
 * with a number attached anywhere in the design documents — so the ceilings
 * below are *working defaults* in the sense `catalog.max_categories_per_business`
 * already is, and PRD §12 question 59 records that nobody has chosen them yet.
 *
 * The two that are **not** working defaults are the ones with an argument:
 * `product.review_required` is a posture (the `moderation.media_review_required`
 * case), and `product.url_policy` ships a security default for the scheme and
 * an **empty** block-list (the `business.highlight_keys` case).
 *
 * Product *images* are not here. `media.max_images_per_entity` already reads
 * "Images one business, product, event, group or review may carry", and a
 * second key for the same limit is how two limits end up disagreeing.
 * ---------------------------------------------------------------------------
 */

const productKeys = [
  define({
    key: 'product.max_per_business',
    schema: z.int().positive(),
    /*
     * Five hundred. Far above what a restaurant or a salon lists and far below
     * what would make the masonry one business's feed; a catalogue that needs
     * more is an inventory system rather than a discovery card.
     *
     * `plan`-scoped, because it is the ceiling a business plan would raise —
     * unlike the *featured* count, which is a plan **entitlement**
     * (`masonry.featured.buy`, a `limit` key) because feature map §6 sells it.
     */
    default: 500,
    scope: 'plan',
    source: 'Feature map §7 ("Product moderation, limits"), §6 — ADR-027 working default',
    description: 'Products one business listing may hold, in any status but archived.',
  }),
  define({
    key: 'product.name_max_length',
    schema: z.int().min(20).max(2_000),
    default: 200,
    scope: 'brand',
    source: 'Feature map §6 ("Product CRUD (name, …)") — ADR-027 working default',
    description: 'Longest product name.',
  }),
  define({
    key: 'product.description_max_length',
    schema: z.int().min(100).max(100_000),
    // Four thousand: a product description is a card and a detail panel, not
    // the listing's own history, so it is deliberately below
    // `business.description_max_length`.
    default: 4_000,
    scope: 'brand',
    source: 'Feature map §6 ("… description …") — ADR-027 working default',
    description: 'Longest product description.',
  }),
  define({
    key: 'product.max_tags',
    schema: z.int().positive().max(100),
    default: 20,
    scope: 'global',
    source: 'Feature map §6 ("… tags …"), §7 ("limits") — ADR-027 working default',
    description: 'Tags one product may carry. Tags feed the Theme search, not the taxonomy.',
  }),
  define({
    key: 'product.review_required',
    schema: z.boolean(),
    /*
     * False, and for the reason `moderation.media_review_required` is: this is
     * a **posture**, not a threshold. P20 ships no automated product detectors,
     * and holding every price edit for a human would make the dashboard
     * unusable rather than safe. The switch a deployment throws when it wants
     * humans in front of the catalogue.
     */
    default: false,
    scope: 'global',
    source:
      'Feature map §6 ("Product catalog moderation"), §7 ("Product moderation") — ADR-027; the `moderation.media_review_required` argument',
    description:
      'When true, every product create and edit lands `pending` for the §40 Products queue rather than going live.',
  }),
  define({
    key: 'product.permit_sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Daily, off-peak, after midnight UTC so a permit expiring "today" is judged
    // on the new day. Mirrors `business.ai_digest_sweep_cron`'s shape.
    default: '40 0 * * *',
    scope: 'global',
    source:
      'PDD §8.15 D ("A daily job moves a product whose required permit has expired back to draft"); TASK-295',
    description:
      'When the permit sweep runs (UTC): it moves live products whose required permit expired back to draft and tells the business, and warns of permits about to expire.',
  }),
  define({
    key: 'product.permit_expiry_notice_days',
    schema: z.int().min(0).max(120),
    // Thirty days: a renewal at the FDA or DTI takes weeks, and Shopee's review
    // alone takes about five business days (research §7). Zero sends no warning.
    default: 30,
    scope: 'global',
    source: 'PDD §8.15 D; TASK-295 working default (Shopee review ~5 business days, research §7)',
    description:
      'How many days before an approved permit expires the business is told it is expiring soon. 0 sends no warning.',
  }),
  define({
    key: 'verification.license_expiry_notice_days',
    schema: z.int().min(0).max(120),
    // Thirty days, the permit warning's working default: a trade licence is
    // renewed with an authority, and that takes weeks. Zero sends no warning.
    default: 30,
    scope: 'global',
    source:
      'PRD PAGE-2 ("removed automatically when it lapses"); TASK-327 working default, mirroring `product.permit_expiry_notice_days`',
    description:
      'How many days before an approved licence expires the business is told it is expiring soon. 0 sends no warning.',
  }),
  define({
    key: 'verification.license_requires_plan',
    schema: z.boolean(),
    // Off: licence verification stays open to every listing, as it was, until
    // a plan actually grants `licenses`. Turned on with no such plan it would
    // close the badge to everybody.
    default: false,
    scope: 'region',
    source:
      'PRD PAGE-2 ("Verified licence as a paid right"); §12 q1513. Off until the owner prices the add-on (TASK-327)',
    description:
      'When on, a licence verification can be submitted only for a listing whose plan or add-ons grant `licenses`.',
  }),
  define({
    key: 'product.likes_per_user_per_day',
    schema: z.int().positive(),
    /*
     * Five hundred. An anti-spam ceiling rather than a product rule — feature
     * map §6's Super Admin column says "Like CRUD, visualization, **limits**"
     * and names no number — set well above a person scrolling a feed all
     * evening and well below a script farming a counter.
     *
     * A `config` row rather than a constant because the prompt asks for it and
     * because the right value is a thing an operator learns from traffic; the
     * *other* six card actions are bounded by `THROTTLE_BUCKETS.default`.
     */
    default: 500,
    scope: 'global',
    source: 'Feature map §6 ("Like CRUD, visualization, limits") — ADR-027 working default',
    description: 'Likes one account may record in a day, across every product.',
  }),
  define({
    key: 'product.url_policy',
    schema: ProductUrlPolicySchema,
    /*
     * `https` only, and an empty block-list. The scheme is a security decision
     * this repository is entitled to make — an `http` link on a public card is
     * a downgrade, and `javascript:` is an attack — while *which hosts* are
     * unwelcome is an editorial decision no document has made. See
     * `isProductUrlAllowed`, which both this and the admin console apply.
     */
    default: { allowedSchemes: ['https'], blockedHosts: [] },
    scope: 'global',
    source: 'Feature map §6 ("URL moderation, click tracking"), §7 — ADR-027',
    description:
      'Schemes a product’s Visit Site link may use, and the hosts it may not point at. A blocked host blocks its subdomains too.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P42 · `GRP-1`, `GRP-2` — groups and communities (feature map §10)
 *
 * §10's Super Admin column is the shopping list: "Enable creation, validation,
 * slug rules, approval queue, force transfer, close/restore/delete, allowed
 * domains" and "Membership rules, question limits".
 *
 * **Exactly one number below comes from a requirement rather than from a
 * judgement**: `group.membership_questions_max` is 5, because `GRP-2` says "up
 * to 5 membership questions" in as many words. Every other default is an
 * ADR-050 working value, and each says which way it errs. Two ship *empty* on
 * purpose — the reserved-slug list and the allowed-domain list are editorial
 * decisions, and the argument is the one `product.url_policy` records above.
 * ---------------------------------------------------------------------------
 */

const groupKeys = [
  define({
    key: 'group.approval_required',
    schema: z.boolean(),
    /*
     * True, and this is a *posture* rather than a threshold — the same kind of
     * key as `moderation.media_review_required`. Feature map §10 states the
     * workflow as "pending → approved/rejected" and gives the Super Admin a
     * "Group approval queue", so a group that went live unreviewed would be a
     * queue with nothing in it. An operator running an invite-only or
     * single-tenant deployment turns it off with one config write, and
     * `GroupApprovalService` then approves at creation and records who by.
     */
    default: true,
    scope: 'brand',
    source: 'Feature map §10 ("Group approval workflow (pending → approved/rejected)")',
    description:
      'When true a new group is created `pending` and waits for the §10 approval queue. When false it is approved as it is created.',
  }),
  define({
    key: 'group.slug_rules',
    schema: GroupSlugRulesSchema,
    /*
     * Three to eighty. Eighty matches `business.slug_max_length` because the
     * two live in one address space and a reader should not have to know which
     * kind of page they are looking at to guess how long its URL may be; three
     * is the shortest thing that is a word rather than a squat.
     *
     * `reserved` is empty: which names the platform keeps for itself is an
     * editorial decision no document has made. The gate is real and the list is
     * an administrator's — `isGroupSlugValid` applies it, and so does the admin
     * console previewing a change.
     */
    default: { minLength: 3, maxLength: 80, reserved: [] },
    scope: 'brand',
    source: 'Feature map §10 ("custom URL … slug rules"); `business.slug_max_length` for the shape',
    description: 'Length bounds and the reserved list a group’s chosen URL must satisfy.',
  }),
  define({
    key: 'group.name_max_length',
    schema: z.int().min(8).max(500),
    // A hundred and twenty, the length `TopicSchema` and `CategorySchema` give a
    // name. A group name is a heading, not a description.
    default: 120,
    scope: 'brand',
    source: 'Feature map §10 ("Create group: name … validation") — ADR-050 working default',
    description: 'Longest name a group may carry.',
  }),
  define({
    key: 'group.description_max_length',
    schema: z.int().min(100).max(100_000),
    // Five thousand, matching `business.description_max_length`: a group page is
    // the same kind of long-form surface a business page is.
    default: 5_000,
    scope: 'brand',
    source: 'Feature map §10 ("description") — ADR-050, `business.description_max_length`',
    description: 'Longest description a group may carry.',
  }),
  define({
    key: 'group.membership_questions_max',
    schema: z.int().min(0).max(20),
    /*
     * **The one number here that is a requirement.** `GRP-2`: "up to 5
     * membership questions". A key rather than a constant anyway, because §10
     * puts "question limits" in the Super Admin column — but the shipped value
     * is the document's, not a judgement.
     */
    default: 5,
    scope: 'brand',
    source: 'PRD GRP-2 ("up to 5 membership questions"); feature map §10 ("question limits")',
    description: 'How many questions a group may ask somebody requesting to join.',
  }),
  define({
    key: 'group.membership_answer_max_length',
    schema: z.int().min(10).max(10_000),
    // A thousand. Long enough for a paragraph an organizer will actually read,
    // short enough that a directory of answers stays a directory.
    default: 1_000,
    scope: 'brand',
    source: 'PRD GRP-2 ("questions with answers") — ADR-050 working default',
    description: 'Longest answer a join request may give to one membership question.',
  }),
  define({
    key: 'group.custom_title_max_length',
    schema: z.int().min(4).max(200),
    // Sixty, the length `GroupSocialLinkSchema` gives a label. A custom title is
    // a badge beside a name — "Founder", "Walk leader" — not a biography.
    default: 60,
    scope: 'brand',
    source: 'Feature map §10 ("custom titles") — ADR-050 working default',
    description: 'Longest custom title an organizer may give a member.',
  }),
  define({
    key: 'group.max_social_links',
    schema: z.int().min(0).max(50),
    // Ten, the ceiling `business.specialties_max` uses for the same reason: past
    // ten a list of links stops being a list.
    default: 10,
    scope: 'brand',
    source: 'Feature map §10 ("social links") — ADR-050 working default',
    description: 'How many social links a group may publish.',
  }),
  define({
    key: 'group.allowed_domains',
    schema: GroupAllowedDomainsSchema,
    /*
     * `https` only, and **no host restriction**. The scheme is a security
     * decision this repository is entitled to make, exactly as
     * `product.url_policy` records. The host list is an *allow*-list, so
     * defaulting it to anything non-empty would silently forbid every domain an
     * operator had not thought of — and defaulting it to "nothing" would ship a
     * group page unable to carry the links §10 asks it to carry. Empty
     * therefore means unrestricted; see `isGroupLinkAllowed`.
     */
    default: { schemes: ['https'], hosts: [] },
    scope: 'brand',
    source: 'Feature map §10 (Super Admin: "allowed domains") — ADR-050',
    description:
      'Schemes and hosts a group’s social links may point at. An empty host list allows every host; a listed host allows its subdomains too.',
  }),
  define({
    key: 'group.duplicate_thresholds',
    schema: GroupDuplicateThresholdsSchema,
    /*
     * The same argument `business.duplicate_thresholds` makes for having a
     * default at all: the consequence of getting these wrong is a queue item
     * rather than a wrong charge, and refusing to detect duplicates until
     * somebody picks a number would be worse than either error.
     *
     * 0.9 is tighter than the business list's 0.85 and 25 km wider than its
     * 150 m, because the two entities are unalike: a business is a street
     * address and its name is a trading name, while a group is a community with
     * a catchment. "Berlin Bouldering" and "Berlin Bouldering Club" in one city
     * is the case worth surfacing; the same name in another country is not.
     *
     * There is no `autoRejectScore`, and that is deliberate — see
     * `GroupDuplicateThresholdsSchema`.
     */
    default: { nameSimilarity: 0.9, distanceM: 25_000, reviewScore: 0.9 },
    scope: 'region',
    source: 'Feature map §10 ("duplicate detection") — ADR-050 working default',
    description:
      'When a new group is similar enough to an existing one to be shown to the reviewer. Advisory only: nothing is refused on this score.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P50 · `EVT-9`, `SOC-4`, `GRP-4` — event comments and chat, group
 * discussions, group statistics and organizer reputation (feature map §10,
 * §11, §19)
 *
 * The Super Admin columns ask for "Enable, threading, reactions, retention",
 * "Content moderation, chat retention", "Enable, sorting, moderation queue,
 * notifications" and "Scoring algorithm, thresholds, badge criteria,
 * revocation". No document gives a number, so every default below is an
 * ADR-058 working value (PRD §12 q297) — except the two retention periods,
 * which have **no default** for the reason `messaging.retention_days` has none:
 * a number here would start deleting people's words on a date this repository
 * invented.
 * ---------------------------------------------------------------------------
 */

const communityKeys = [
  define({
    key: 'event.comments_enabled',
    schema: z.boolean(),
    // On: §19 lists comments as an ordinary part of an event page. A posture
    // key like `group.approval_required`, one write to turn off.
    default: true,
    scope: 'brand',
    source: 'Feature map §19 ("Event comments … Super Admin: Enable") — ADR-058 working default',
    description: 'Whether events accept new comments. Existing comments stay readable when off.',
  }),
  define({
    key: 'event.comment_max_length',
    schema: z.int().min(50).max(COMMUNITY_BODY_CEILING),
    // Two thousand: a paragraph or two. A comment that needs more is a discussion.
    default: 2_000,
    scope: 'brand',
    source: 'Feature map §19 ("Event comments") — ADR-058 working default',
    description: 'Longest comment or reply on an event.',
  }),
  define({
    key: 'event.comment_thread_max_depth',
    schema: z.int().min(0).max(COMMENT_DEPTH_CEILING),
    // Two: a reply, and a reply to that. Deeper threads stop fitting a phone.
    default: 2,
    scope: 'brand',
    source: 'Feature map §19 ("replies"; Super Admin "threading") — ADR-058 working default',
    description: 'How deep replies to event comments may nest. 0 allows no replies.',
  }),
  define({
    key: 'event.comment_rate_per_hour',
    schema: z.int().min(1).max(10_000),
    // Thirty an hour: a lively conversation, not a script.
    default: 30,
    scope: 'region',
    source: 'Feature map §19 ("spam rate limits") — ADR-058 working default',
    description: 'Most comments and replies one account may post across events in an hour.',
  }),
  /*
   * TASK-132 · `HOME-9`: product comments, the event comment's three limits
   * with the same working values (PRD §12 q1235). Whether comments are open at
   * all is the `product_comments` flag, not a posture row.
   */
  define({
    key: 'product.comment_max_length',
    schema: z.int().min(50).max(COMMUNITY_BODY_CEILING),
    default: 2_000,
    scope: 'brand',
    source: 'PRD HOME-9 — the `event.comment_max_length` working default (q1235)',
    description: 'Longest comment or reply on a product.',
  }),
  define({
    key: 'product.comment_thread_max_depth',
    schema: z.int().min(0).max(COMMENT_DEPTH_CEILING),
    default: 2,
    scope: 'brand',
    source: 'PRD HOME-9 — the `event.comment_thread_max_depth` working default (q1235)',
    description: 'How deep replies to product comments may nest. 0 allows no replies.',
  }),
  define({
    key: 'product.comment_rate_per_hour',
    schema: z.int().min(1).max(10_000),
    default: 30,
    scope: 'region',
    source: 'PRD HOME-9 — the `event.comment_rate_per_hour` working default (q1235)',
    description: 'Most comments and replies one account may post across products in an hour.',
  }),
  define({
    key: 'event.comment_retention_days',
    // No default: see the block header. Unset keeps comments.
    schema: z.int().min(1).max(36_500),
    scope: 'region',
    source: 'Feature map §19 (Super Admin "retention"); no period is stated anywhere — PRD §12',
    description:
      'Days after an event ends before its comments are deleted. Unset means comments are kept.',
  }),
  define({
    key: 'event.chat_enabled',
    schema: z.boolean(),
    default: true,
    scope: 'brand',
    source: 'Feature map §11 ("Event … chat"), §19 ("event chat") — ADR-058 working default',
    description: 'Whether attendees may open and join an event’s chat.',
  }),
  define({
    key: 'event.chat_retention_days',
    // No default: see the block header. Unset keeps the chat.
    schema: z.int().min(1).max(36_500),
    scope: 'region',
    source:
      'Feature map §11 (Super Admin "chat retention"); no period is stated anywhere — PRD §12',
    description:
      'Days after an event ends before its chat is deleted. Unset means the chat is kept.',
  }),
  define({
    key: 'event.content_retention_cron',
    schema: CronPatternSchema,
    // 04:15 UTC, after `messaging.retention_cron`'s 04:00 run.
    default: '15 4 * * *',
    scope: 'global',
    source: 'Feature map §38 ("cron jobs") — ADR-058 working default',
    description: 'When the sweep that applies event comment and chat retention runs (UTC).',
  }),
  define({
    key: 'event.occasion_call_off_cron',
    schema: CronPatternSchema,
    // Every fifteen minutes: a game's call-off window is whole hours, so a
    // quarter of an hour late is the most anybody waits to hear it is off.
    default: '*/15 * * * *',
    scope: 'global',
    source: 'PRD EVT-23; PRD §12 q1479 (TASK-251b, owner 2026-12-02)',
    description:
      'When the sweep runs that calls off friendly games with too few players inside their call-off window (UTC).',
  }),
  define({
    key: 'event.review_requires_attendance',
    schema: z.boolean(),
    // True: a review of an event is an account of having been there, and
    // `REV-2`'s fake-review detection would otherwise start with an open door.
    default: true,
    scope: 'brand',
    source: 'Feature map §16 ("review … event"; "fake-review detection") — ADR-058 working default',
    description: 'Whether only people who attended an event may review it.',
  }),
  define({
    key: 'group.discussions_enabled',
    schema: z.boolean(),
    default: true,
    scope: 'brand',
    source: 'Feature map §10 ("Group discussions … Super Admin: Enable") — ADR-058 working default',
    description: 'Whether groups accept new discussions and replies. Existing ones stay readable.',
  }),
  define({
    key: 'group.discussion_title_max_length',
    schema: z.int().min(20).max(COMMUNITY_TITLE_CEILING),
    default: 200,
    scope: 'brand',
    source: 'Feature map §10 ("Group discussions: create") — ADR-058 working default',
    description: 'Longest title a group discussion may have.',
  }),
  define({
    key: 'group.discussion_body_max_length',
    schema: z.int().min(100).max(COMMUNITY_BODY_CEILING),
    // Ten thousand, the length a group description may be: an opening post can
    // carry a proposal.
    default: 10_000,
    scope: 'brand',
    source: 'Feature map §10 ("Group discussions: create") — ADR-058 working default',
    description: 'Longest opening post of a group discussion.',
  }),
  define({
    key: 'group.discussion_reply_max_length',
    schema: z.int().min(50).max(COMMUNITY_BODY_CEILING),
    default: 5_000,
    scope: 'brand',
    source: 'Feature map §10 ("reply") — ADR-058 working default',
    description: 'Longest reply in a group discussion.',
  }),
  define({
    key: 'group.discussion_default_sort',
    schema: DiscussionSortSchema,
    default: 'activity',
    scope: 'brand',
    source: 'Feature map §10 (Super Admin "sorting") — ADR-058 working default',
    description: 'How a group’s discussion board is ordered when the reader does not choose.',
  }),
  define({
    key: 'group.discussion_rate_per_hour',
    schema: z.int().min(1).max(10_000),
    default: 30,
    scope: 'region',
    source:
      'Feature map §10 ("Group discussions"); §19 ("spam rate limits") — ADR-058 working default',
    description: 'Most discussions and replies one account may post across groups in an hour.',
  }),
  define({
    key: 'group.statistics_cron',
    schema: CronPatternSchema,
    default: '0 5 * * *',
    scope: 'global',
    source: 'Feature map §10 ("Group statistics"); §38 ("cron jobs") — ADR-058 working default',
    description: 'When every group’s statistics are recomputed (UTC).',
  }),
  define({
    key: 'group.statistics_max_age_minutes',
    schema: z.int().min(1).max(10_080),
    // An hour: an organizer looking at the page after a busy evening sees the
    // evening, and the page does not recompute on every refresh.
    default: 60,
    scope: 'global',
    source: 'Feature map §10 ("Group statistics") — ADR-058 working default',
    description: 'How old a group’s statistics may be before reading them asks for a refresh.',
  }),
  define({
    key: 'group.reputation_scoring',
    schema: ReputationScoringSchema,
    /*
     * A year of events. Rating weighs most because it is the one component
     * other people supplied; activity and reliability next; community least,
     * because a large group is not a well-run one. Twelve events (monthly) and
     * a hundred members earn a full component. Five ratings before rating
     * counts, which is `review.min_reviews_for_display`'s order of magnitude.
     */
    default: {
      windowDays: 365,
      weights: { rating: 40, activity: 25, reliability: 25, community: 10 },
      targets: { eventsHeld: 12, activeMembers: 100 },
      minRatings: 5,
    },
    scope: 'global',
    source: 'Feature map §10 (Super Admin "Scoring algorithm") — ADR-058 working default',
    description: 'The organizer quality score: window, component weights, targets, ratings needed.',
  }),
  define({
    key: 'group.super_organizer_criteria',
    schema: SuperOrganizerCriteriaSchema,
    // Eighty to earn, seventy to lose it: ten points of hysteresis.
    default: { minScore: 80, revokeBelowScore: 70, minEventsHeld: 6, minReviews: 10 },
    scope: 'global',
    source:
      'Feature map §10, §16 ("Super Organizer badge"; "thresholds, badge criteria, revocation") — ADR-058 working default',
    description: 'When the Super Organizer badge is awarded, and when it is taken back.',
  }),
  define({
    key: 'group.featured_organizer_criteria',
    schema: FeaturedOrganizerCriteriaSchema,
    default: { minScore: 90, requiresSuperOrganizer: true },
    scope: 'global',
    source: 'Feature map §10 ("Featured Organizer") — ADR-058 working default',
    description: 'When an organizer is featured.',
  }),
  define({
    key: 'group.reputation_cron',
    schema: CronPatternSchema,
    // 05:30 UTC, after the statistics run whose member counts it reads.
    default: '30 5 * * *',
    scope: 'global',
    source: 'Feature map §10 ("quality score"); §38 ("cron jobs") — ADR-058 working default',
    description: 'When every organizer’s reputation is recomputed (UTC).',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P23 · `HOME-7` — the masonry home feed's rules
 *
 * > "Feed rules (featured weight, randomization seed, freshness, geo,
 * > breakpoints) are admin-configurable"
 *
 * PDD §21 already catalogues `masonry_featured_ratio` (above, with the
 * cost-share keys, where PDD §21's own table puts it). These are the rest of
 * `HOME-7`'s list plus the three operational bounds the feed needs to serve at
 * all, and they are the *whole* of what `/admin/feed/rules` writes: no number
 * in `modules/feed` is a constant.
 *
 * The one decision worth reading twice is the **weights default**, below.
 * ---------------------------------------------------------------------------
 */

/*
 * ---------------------------------------------------------------------------
 * `RPS-7` — standings, badges and integrity (P64 · TASK-064; ADR-072)
 *
 * Feature map §13 gives the Super Admin "Gamification config" and names no
 * number; §16 names "RPS badges" and no threshold; nothing names a ranking
 * rule or a "timing anomaly". Each is a row here with a working default on the
 * `business.duplicate_thresholds` reasoning: being wrong costs a queue item, a
 * badge that is granted a game early, or a board that lists one player fewer —
 * all recoverable by a config write, none a charge (PRD §12 q359–q361).
 *
 * Defined after `CronPatternSchema`, which `rps.stats_cron` uses.
 * ---------------------------------------------------------------------------
 */

const rpsStandingsKeys = [
  define({
    key: 'rps.stats_cron',
    schema: CronPatternSchema,
    default: '15 3 * * *',
    scope: 'global',
    source: 'Feature map §13 ("Game history, stats"), §38 ("cron jobs") — ADR-072 working default',
    description:
      'When every player’s RPS statistics, the leaderboards, the RPS badges and the cheat scan are recomputed (UTC).',
  }),
  define({
    key: 'rps.leaderboard',
    schema: LeaderboardRuleSchema,
    default: { size: 100, minGames: 1 },
    scope: 'region',
    source: 'Feature map §13 ("leaderboard"); PRD §12 q359 — ADR-072 working default',
    description:
      'How many ranks a board publishes and how many decided games a player needs to appear on it.',
  }),
  define({
    key: 'rps.badge_thresholds',
    schema: RpsBadgeThresholdsSchema,
    default: { hotStreakWins: 3, veteranGames: 10 },
    scope: 'global',
    source: 'Feature map §16 ("RPS badges", "thresholds"); PRD §12 q360 — ADR-072 working default',
    description:
      'Consecutive wins that earn rps_hot_streak and decided games that earn rps_veteran; rps_first_win needs one win.',
  }),
  define({
    key: 'virtual_goods.min_age_years',
    schema: z.int().min(VIRTUAL_GOODS_MIN_AGE_FLOOR).max(99),
    default: VIRTUAL_GOODS_MIN_AGE_FLOOR,
    scope: 'region',
    source: 'PRD §12.1 #6 (18), legal checklist C1; P102a',
    description:
      'The youngest age that may hold coins, buy, receive, equip or earn virtual goods. A region may raise it, never below 18; an unknown age is refused.',
  }),
  define({
    key: 'virtual_goods.earn_rules',
    schema: VirtualGoodsEarnRulesSchema,
    // No default: what a game is worth in coins is a product decision (PRD §12 q1014).
    // Global: a result reaches the listener with no request, so no region to resolve by.
    scope: 'global',
    source: 'PRD RPS-8 ("earn or buy with coins"); PRD §12 q1014 — no default',
    description:
      'Coins each player of a game decided by play earns (winner and loser alike) and the most one account earns per UTC day. Unset: games earn nothing.',
  }),
  define({
    key: 'rps.cheat_rules',
    schema: RpsCheatRulesSchema,
    /*
     * 500 ms is under the time it takes the arena to draw a new window and a
     * person to read it; two such cycles in one best-of-three is a pattern
     * rather than a reflex. Both are reviewable numbers, and the finding is a
     * case for a person, never an action.
     */
    default: { minCommitMs: 500, minFastCycles: 2 },
    scope: 'global',
    source:
      'Feature map §13 ("Cheat detection"), §40 ("Cheat Reports"); PRD §12 q361 — ADR-072 working default',
    description:
      'A commit under minCommitMs after a window opened is fast; fast commits in minFastCycles cycles of one game are reported as a timing anomaly.',
  }),
  define({
    key: 'rps.cheat_report_reason',
    schema: z.string().min(1).max(64),
    default: 'rps_cheating',
    scope: 'global',
    source: 'Feature map §31 ("Report-reason CMS"); PRD §12 q361 — ADR-072 working default',
    description:
      'The report_reasons key a cheat finding is filed under. The catalogue ships empty and accepts any key until it is filled.',
  }),
  define({
    key: 'rps.stats_lookback_days',
    schema: z.int().min(1).max(90),
    default: 2,
    scope: 'global',
    source: 'ADR-072 working default',
    description:
      'How many days back the nightly cheat scan reads decided games. Findings are unique per game, player and kind, so an overlap files nothing twice.',
  }),
  /*
   * P84c · the RPS trash-talk bot (feature map §33's "New:" row, ADR-098).
   *
   * §33 gives it one administrator control — "Prompt config, flags" — so what
   * is here is which prompt, how long a worker waits, and how long a line may
   * be. The flag is `rps_trash_talk` and it ships off.
   *
   * The prompt key ships **named but unregistered** (q586's posture) and its
   * row should carry **no `feature_key`**: the line is written by a job with no
   * account in the request, so a key would refuse every call at `can()`'s
   * `plan` step rather than gate anything (q543, q592). `ai_prompts.daily_limit`
   * is therefore the real cost ceiling, counted against one shared bucket.
   */
  define({
    key: 'rps.trash_talk_prompt_key',
    schema: AiPromptKeySchema,
    default: 'rps.trash_talk',
    scope: 'global',
    source: 'Feature map §33 ("RPS trash-talk bot (optional)", "Prompt config, flags") — ADR-098',
    description:
      'The `ai_prompts` key that writes one line about a resolved cycle; must answer {"line":"…"}. It is shown the cycle number, the two hands, how the cycle ended, which seat won and the score — never a name, an account or an event. Ships unregistered, so no line is written until an administrator writes one.',
  }),
  define({
    key: 'rps.trash_talk_timeout_ms',
    schema: z.int().min(100).max(120_000),
    /*
     * Fifteen seconds, and a **worker's** bound rather than a person's — the
     * P84b distinction, which is why the ceiling on this key is 120 s like the
     * digest's and 30 s like nobody's. Nobody is holding a request open: the
     * bound exists so one slow cycle does not occupy a worker slot.
     */
    default: 15_000,
    scope: 'global',
    source: 'Feature map §33 ("Prompt config") — no documented number; ADR-098 working default',
    description:
      'How long one trash-talk job waits for the model. A worker’s bound: nobody is waiting on it, and a cycle with no line renders exactly as it did before.',
  }),
  define({
    key: 'rps.trash_talk_max_length',
    schema: z.int().min(20).max(RPS_BANTER_HARD_MAX),
    /*
     * A hundred and forty characters — one line over an arena, and short enough
     * that a phone in portrait does not wrap it into the scene. Bounded above
     * by `RPS_BANTER_HARD_MAX`, which the schema states rather than restates.
     *
     * A longer answer is **refused**, never truncated: half a joke broadcast to
     * two people is worse than the silence that is this feature's ordinary
     * state.
     */
    default: 140,
    scope: 'global',
    source: 'Feature map §33 ("Prompt config") — no documented number; ADR-098 working default',
    description:
      'The longest line the bot may say. Sent to the model as a variable and enforced on the answer; a longer one is refused rather than cut.',
  }),
] as const;

const feedKeys = [
  define({
    key: 'feed.masonry_weights',
    schema: MasonryWeightsSchema,
    /*
     * `featured: 1`, and the other four at zero.
     *
     * This is not a placeholder and it is not a shortcut — it is `HOME-1` read
     * literally. `HOME-1` states the shipped ordering in full: *"ordered
     * featured → random across businesses"*. With only the featured term
     * weighted, a product scores 1 or 0, and `shuffleRank` — the per-region
     * daily seed of PDD §7 — decides everything inside each group. That is
     * exactly featured first, then random across businesses, with
     * `masonry_featured_ratio` spacing the paid placements through it.
     *
     * Any non-zero value for the other four would be an invented ranking. PDD
     * §7 names the terms and no weights; `CONFIG_KEYS_WITHOUT_DEFAULT` refuses
     * to guess for `ranking.weights`, `recommendation.weights` and
     * `ads.weights` for that reason, and the argument does not weaken because
     * the formula here is written out. What is different is that this key
     * *can* have an honest default, because one documented requirement fixes
     * the ordering — so the feed serves on a fresh install instead of failing,
     * and the four levers sit there, catalogued and inert, until an operator
     * turns one up.
     *
     * `region`-scoped: a market with a dense catalogue wants freshness and
     * proximity to count for more than one with fifty listings, and that is a
     * per-region judgement rather than a platform one.
     */
    default: { featured: 1, freshness: 0, proximity: 0, imageQuality: 0, engagement: 0 },
    scope: 'region',
    source:
      'PDD §7 (the five terms of the ranking formula); PRD HOME-1 (the shipped ordering), HOME-7 — ADR-030',
    description:
      'Weights of the five masonry ranking terms. Each term is normalised to 0–1 first, so only the ratios between these numbers affect the order. Ships as HOME-1’s "featured → random across businesses" and nothing more.',
  }),
  define({
    key: 'feed.freshness_half_life_hours',
    schema: z.int().positive().max(8_760),
    /*
     * A week. The scale of the freshness term, not its importance — a product
     * is worth half as much after this long, and never nothing. Inert while
     * `weights.freshness` is zero, which is why a working default is safe here
     * where one is not for the weight itself: this number cannot change the
     * shipped ordering, only what a later operator's weight means.
     */
    default: 168,
    scope: 'region',
    source: 'PDD §7 ("w_fresh·recency"); PRD HOME-7 ("freshness") — ADR-030 working default',
    description:
      'Hours after which a product’s freshness term has halved. Decays exponentially, so nothing ever reaches zero.',
  }),
  define({
    key: 'feed.proximity_radius_km',
    schema: z.number().positive().max(20_037),
    /*
     * Fifty kilometres — a metropolitan area, the distance at which the
     * proximity term reaches zero. The same argument as the half-life: inert
     * while its weight is zero, and `region`-scoped because a market area is
     * not the same size everywhere.
     *
     * The ceiling is half the earth's circumference, as `SearchQuerySchema`'s
     * `radiusKm` is: past it, "further" has stopped meaning anything.
     */
    default: 50,
    scope: 'region',
    source: 'PDD §7 ("w_geo·proximity"); PRD HOME-7 ("geo") — ADR-030 working default',
    description:
      'Distance from the viewer at which the masonry proximity term reaches zero. A viewer whose place the request could not resolve scores zero on this term rather than being penalised.',
  }),
  define({
    key: 'feed.seed_rotation_hours',
    schema: z.int().min(1).max(8_760),
    /*
     * Twenty-four, which is PDD §7's word: *"a per-region **daily** seed"*. A
     * documented value rather than a working default, and the key exists
     * because `HOME-7` lists "randomization seed" as an administrator's — an
     * operator wanting the feed to reshuffle twice a day should not need a
     * deploy.
     */
    default: 24,
    scope: 'region',
    source: 'PDD §7 ("per-region daily seed"); PRD HOME-7 ("randomization seed")',
    description:
      'How long a region’s masonry shuffle seed lives before a new one is minted. The seed is what makes a reader’s pagination stable within its window.',
  }),
  define({
    key: 'feed.columns',
    schema: MasonryColumnLadderSchema,
    /*
     * The design system's own values, not new ones.
     *
     * P04b imported the masonry mechanism into `packages/config`'s Tailwind
     * preset and `packages/ui`'s `masonryDefaults` — a 220px minimum column
     * width with a 2/3/4/5 ladder available as an override — and recorded in
     * PRD §12 question 11 that nothing was catalogued because no document
     * named a key. Feature map §6 does name the *surface* ("column/breakpoint
     * config" under Super Admin) and `MasonryGrid` already reads
     * `MASONRY_ADMIN_SURFACE = '/admin/feed/rules'`. This is that key, and its
     * default is "an existing reviewed constant in this repository" — the
     * catalogue's own third permitted source — so nothing new is invented and
     * the API now serves what the components already default to.
     */
    default: { sm: 2, md: 3, lg: 4, xl: 5, colMinPx: 220, gapPx: 16 },
    scope: 'brand',
    source:
      'Feature map §6 ("column/breakpoint config"); PRD HOME-7 ("breakpoints"); default is `masonryDefaults` (packages/ui/src/tokens.ts, ADR-012) — resolves PRD §12 question 11',
    description:
      'The masonry column ladder the client lays out with: a fixed count per breakpoint, plus the minimum column width and gutter the continuous-reflow mechanism uses.',
  }),
  define({
    key: 'feed.page_size',
    schema: z.int().min(1).max(MAX_PAGE_SIZE),
    // The platform's page size, restated rather than re-decided — the key
    // exists so a feed page can differ from a list page, which it well might
    // once somebody measures a masonry first paint.
    default: DEFAULT_PAGE_SIZE,
    scope: 'global',
    source: 'PRD HOME-1 ("infinite scroll"); default is `DEFAULT_PAGE_SIZE` (pagination.ts)',
    description: 'Cards one masonry page returns when the client names no limit.',
  }),
  define({
    key: 'feed.max_ranked_items',
    schema: z.int().min(1).max(10_000),
    /*
     * A thousand — how deep the masonry pages, and therefore how many
     * candidates are ranked and arranged at once.
     *
     * Both halves are the same number by construction: the arranged order is
     * computed whole (which is what makes the featured interleave and the
     * business-adjacency rule hold across page boundaries) and paged by
     * position, so ranking more rows than the feed can ever show would be work
     * nobody sees. A thousand cards is far past any session — fifty pages of
     * twenty — and PDD §7's cursor is a position in that ordering rather than
     * an offset into the table.
     */
    default: 1_000,
    scope: 'global',
    source: 'PDD §7 (the ranked order behind the cursor) — ADR-030 working default',
    description:
      'How many candidates the masonry ranks and arranges per region, and therefore how deep the feed pages before it reports no more.',
  }),
  define({
    key: 'feed.order_cache_seconds',
    schema: z.int().min(1).max(86_400),
    /*
     * Five minutes. How long a region's arranged ordering is reused before it
     * is rebuilt from the candidates.
     *
     * Shorter than the seed's lifetime on purpose: the seed decides the
     * *shuffle* and rotates daily, while this decides how quickly a newly
     * published product can appear. A cursor issued against an ordering that
     * has since been rebuilt still resolves — it carries the seed and the
     * score it was issued at, and the feed restarts only if the position it
     * names has genuinely moved.
     */
    default: 300,
    scope: 'global',
    source: 'PDD §7 (pagination stable within a day) — ADR-030 working default',
    description:
      'How long a region’s ranked masonry ordering is cached in Redis before it is recomputed.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P88a · `NOT-1`, `SOC-4` — organizer broadcasts (ADR-112)
 * ---------------------------------------------------------------------------
 *
 * §32's Super Admin column says "throttling" and names no number, so both
 * limits are ADR-112 working defaults (PRD §12 q691). They are anti-spam
 * bounds — how often one group's members hear from it, and how widely one
 * account can fan out — and decide nothing about who may broadcast, which is
 * the permission and the flag. No row would mean no limit at all, which is
 * wider than anything an administrator would choose; what keeps the feature
 * closed on a fresh install is the `organizer_broadcasts` flag.
 */

/** P90d · platform campaigns (feature map §35 row 6; PRD §12 q731, q740). */
const marketingKeys = [
  define({
    key: 'marketing.campaign_limit',
    schema: BroadcastWindowLimitSchema,
    default: DEFAULT_MARKETING_CAMPAIGN_LIMIT,
    scope: 'global',
    source: 'Feature map §35 row 6 — P90d working default (PRD §12 q740)',
    description:
      'How many campaigns one country or city may be sent in a sliding window, whoever sends them.',
  }),
  define({
    key: 'marketing.page_size',
    schema: z.int().min(1).max(1_000),
    // `broadcast.page_size`'s two hundred, for its reason: one sentence for
    // everybody, so one trigger per page.
    default: 200,
    scope: 'global',
    source: 'Feature map §35 row 6 — P90d working default',
    description:
      'Consenting accounts read, filtered by place and handed to the notification engine per fan-out page.',
  }),
] as const;

const broadcastKeys = [
  define({
    key: 'broadcast.subject_limit',
    schema: BroadcastWindowLimitSchema,
    // Three a day to one group's or one event's people: a reminder, a change
    // and a last call, which is what an organizer on the day actually sends.
    default: DEFAULT_BROADCAST_SUBJECT_LIMIT,
    scope: 'region',
    source:
      'Feature map §32 ("Organizer broadcasts … throttling") — ADR-112 working default (PRD §12 q691)',
    description:
      'How many broadcasts one group or one event may send in a sliding window, whoever sends them.',
  }),
  define({
    key: 'broadcast.sender_limit',
    schema: BroadcastWindowLimitSchema,
    // Ten a day from one account across every subject it may address: enough
    // to run several groups, not enough to use them as a mailing service.
    default: DEFAULT_BROADCAST_SENDER_LIMIT,
    scope: 'region',
    source:
      'Feature map §32 ("Organizer broadcasts … throttling") — ADR-112 working default (PRD §12 q691)',
    description:
      'How many broadcasts one account may send in a sliding window, across all subjects.',
  }),
  define({
    key: 'broadcast.event_blasts_max',
    schema: z.int().min(0).max(1_000),
    default: 10,
    scope: 'region',
    source: 'PRD NOT-4; PRD §12 q1265, q1281 — prod operator working default (2026-10-24)',
    description: 'Text blasts one Meetup may send to its guests, ever.',
  }),
  define({
    key: 'broadcast.event_blast_unanswered_max',
    schema: z.int().min(0).max(100_000),
    default: 100,
    scope: 'region',
    source: 'PRD NOT-4; PRD §12 q1265, q1281 — prod operator working default (2026-10-24)',
    description:
      'A Meetup blast is refused while more invitees than this have not answered (the spam guard).',
  }),
  define({
    key: 'broadcast.page_size',
    schema: z.int().min(1).max(1_000),
    // `business.post_promotion_page_size`'s two hundred, for its reason: the
    // sentence is identical for every recipient, so one trigger per page.
    default: 200,
    scope: 'global',
    source: 'Feature map §32 ("Organizer broadcasts") — ADR-112 working default',
    description: 'Recipients addressed by one notification trigger when a broadcast fans out.',
  }),
  define({
    key: 'broadcast.title_max_length',
    schema: z.int().min(1).max(BROADCAST_TITLE_HARD_MAX),
    default: 120,
    scope: 'global',
    source: 'Feature map §32 ("Organizer broadcasts") — ADR-112 working default',
    description: "The longest broadcast title. It is the email's subject line and the push title.",
  }),
  define({
    key: 'broadcast.body_max_length',
    schema: z.int().min(1).max(BROADCAST_BODY_HARD_MAX),
    default: 5_000,
    scope: 'global',
    source: 'Feature map §32 ("Organizer broadcasts") — ADR-112 working default',
    description: 'The longest broadcast body, in characters.',
  }),
  define({
    key: 'broadcast.segments_max_per_subject',
    schema: z.int().min(1).max(1_000),
    // A working default (q933): a list a person can read down, and a bound on
    // what one group's or network's segment list costs to draw.
    default: 50,
    scope: 'global',
    source: 'Feature map §27 row 3 ("member segmentation & campaigns") — ADR-140 working default',
    description: 'How many saved segments one group or one Pro Network may keep.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * The Talk forum (P88b · `SOC-4`, feature map §19, ADR-113)
 * ---------------------------------------------------------------------------
 *
 * §19's Super Admin column says "Forum admin, taxonomy, moderation" and names
 * no number, so both rows are ADR-113 working defaults (PRD §12 q699). They
 * bound a person's writing and decide nothing about whether the forum is
 * open, which is the `talk_forum` flag — seeded off, so a fresh install has no
 * forum whatever these say.
 */
/*
 * TASK-104a · `SOC-3`: voice and video calls (ADR-155). PDD §21 names no call
 * key; every value below is a working default recorded in PRD §12.
 */
const callKeys = [
  define({
    key: 'calls.limits',
    schema: CallLimitsSchema,
    /*
     * Forty-five seconds is how long a phone rings before voicemail on most
     * carriers; an hour is a long first call and a short-enough cap that a
     * forgotten open call does not hold a relay all night. No daily ceiling:
     * calls are placed in conversations the callee has already answered
     * (`calls.require_reply`), so a ceiling would limit people talking, not
     * somebody spamming (PRD §12 q1056).
     */
    default: { ringTimeoutSeconds: 45, maxDurationMinutes: 60, perDay: null, video: true },
    scope: 'region',
    source: 'Feature map §19 ("limits") — ADR-155 working defaults (PRD §12 q1056)',
    description:
      'How long a call rings, how long an answered call may last, how many calls one account may place per UTC day (null: no ceiling), and whether video is allowed.',
  }),
  define({
    key: 'calls.rtc_provider',
    schema: RtcProviderSchema,
    /*
     * `none` ships — calls need the deployment's own Jitsi Meet (ADR-156), and
     * `jitsi` resolves unavailable until `calls.jitsi` names its domain and app
     * id and `JITSI_APP_SECRET` is deployed.
     */
    default: 'none',
    scope: 'global',
    source: 'Feature map §19 ("RTC provider"), §36 ("RTC"); PRD SOC-3 — ADR-156',
    description:
      'Who carries calls: none (calls unavailable) or jitsi (the deployment’s own Jitsi Meet with token auth).',
  }),
  define({
    key: 'calls.jitsi',
    schema: CallJitsiSettingsSchema,
    default: { domain: null, appId: null, audience: 'jitsi' },
    scope: 'global',
    source:
      'Feature map §19 ("RTC provider"); Jitsi token auth (lib-jitsi-meet doc/tokens.md) — ADR-156',
    description:
      'The self-hosted Jitsi Meet calls use: its hostname, Prosody’s app_id (the tokens’ issuer) and the audience it accepts. The secret is JITSI_APP_SECRET.',
  }),
  define({
    key: 'calls.relay_only',
    schema: z.boolean(),
    /*
     * `true`: "no number exchange" also means no address exchange. Jitsi turns
     * a two-person meeting peer-to-peer by default; with this on, every call
     * stays on the videobridge (the session's URL turns P2P off, and the
     * deployment's config.js must too) — PRD §12 q1057.
     */
    default: true,
    scope: 'global',
    source: 'Feature map §19 ("no number exchange"); PRD SOC-3 — ADR-156 (PRD §12 q1057)',
    description:
      'Whether every call goes through the Jitsi videobridge (peer-to-peer off), so neither person learns the other’s network address.',
  }),
  define({
    key: 'calls.conversation_kinds',
    schema: CallConversationKindsSchema,
    default: ['direct', 'match'],
    scope: 'global',
    source: 'Feature map §19 ("Voice & video calls"); PRD SOC-3 — ADR-155 (PRD §12 q1055)',
    description:
      'The two-person conversation kinds a call may be placed in. A group, event or business thread is never callable.',
  }),
  define({
    key: 'calls.require_reply',
    schema: z.boolean(),
    default: true,
    scope: 'global',
    source: 'Feature map §19 ("abuse reporting"); PRD SOC-3 — ADR-155 (PRD §12 q1055)',
    description:
      'Whether a call may only be placed once the person being called has written in the conversation, so nobody is rung by a stranger.',
  }),
] as const;

const forumKeys = [
  define({
    key: 'forum.limits',
    schema: ForumLimitsSchema,
    /*
     * The group discussion numbers (`group.discussion_*_max_length`), because
     * a forum thread is the same shape of writing: a titled opening post that
     * can carry a proposal, and shorter replies. Five threads and fifty
     * replies a day is somebody taking part in a conversation rather than
     * seeding a board.
     */
    default: {
      threadsPerDay: 5,
      repliesPerDay: 50,
      titleMax: 200,
      bodyMax: 10_000,
      replyMax: 5_000,
    },
    scope: 'region',
    source:
      'Feature map §19 ("Talk forum … threads, replies"); §19 ("spam rate limits") — ADR-113 working defaults (PRD §12 q699)',
    description:
      'How many threads and replies one account may post per day, and how long a title, an opening post and a reply may be.',
  }),
  define({
    key: 'forum.default_sort',
    schema: ForumSortSchema,
    default: 'activity',
    scope: 'brand',
    source:
      'Feature map §19 ("Talk forum") — ADR-113 working default, `group.discussion_default_sort`’s',
    description: 'How a Talk board is ordered when the reader does not choose.',
  }),
] as const;

/** Every configuration key JEIGER knows about. */
/*
 * ---------------------------------------------------------------------------
 * Person verification (P70 · `VER-1`, feature map §30, ADR-078)
 * ---------------------------------------------------------------------------
 */
const verificationKeys = [
  define({
    key: 'verification.photo_rules',
    schema: PhotoVerificationRulesSchema,
    /*
     * Both thresholds `null`: every selfie reaches a person, with the score
     * beside it. §30 says "auto compare + human review" and names no number; an
     * auto-approve threshold is a false-accept rate, which is the "moderation
     * thresholds" kind of decision rule 2 of this file refuses to guess. 18 is
     * the platform's adult floor (PRD §12.1 #6; the dating age filter's
     * minimum in `dating.ts`).
     */
    default: DEFAULT_PHOTO_VERIFICATION_RULES,
    scope: 'region',
    source:
      'Feature map §30 ("auto compare + human review", "under-age detection"); PRD VER-1, §12.1 #6 — ADR-078, PRD §12 q408',
    description:
      'Selfie decisions: a similarity at or above autoApproveAt approves, below autoRejectBelow rejects (null: never — a person decides), and an age below underageBelowYears (estimated from the selfie or read from an ID) is under age.',
  }),
  define({
    key: 'verification.retry_rules',
    schema: VerificationRetryRulesSchema,
    /*
     * §30 says "retries" and gives no number. Three in thirty days lets a
     * person retake a blurred selfie twice and still stops a stranger's photo
     * being tried until one passes. Working default (PRD §12 q409).
     */
    default: { maxAttempts: 3, windowDays: 30 },
    scope: 'global',
    source: 'Feature map §30 ("retries, rejection") — ADR-078 working default, PRD §12 q409',
    description:
      'How many failed attempts of one kind (rejected, resubmit, expired) an account may make within a rolling window before it must wait.',
  }),
  define({
    key: 'verification.face_compare_provider',
    schema: FaceCompareProviderSchema,
    default: 'none',
    scope: 'global',
    source: 'Feature map §30 ("AI config"); no document names a vendor — PRD §12 q408',
    description:
      'Which vendor compares a selfie with the profile’s photos. none: every selfie goes to the review queue.',
  }),
  define({
    key: 'verification.id_provider',
    schema: IdVerificationProviderSchema,
    /*
     * `none` ships, as `geo.geocoder_provider` does: the option that needs no
     * credential. `veriff` becomes selectable once `VERIFF_API_KEY` and
     * `VERIFF_SHARED_SECRET` are deployed; without them it resolves
     * unavailable rather than broken (the `oauth.providers` rule).
     */
    default: 'none',
    scope: 'global',
    source: 'Feature map §30 ("third-party provider (e.g., Veriff)", "provider config"); PRD VER-1',
    description:
      'Which provider verifies a government ID. none: ID verification is unavailable everywhere.',
  }),
  define({
    key: 'verification.id_accepted_documents',
    schema: z.array(IdDocumentTypeSchema).min(1),
    /*
     * Feature map §30's own list — "passport, license, permit" — in the
     * provider's vocabulary. A national ID card is accepted where an
     * administrator writes a region row that says so.
     */
    default: ['PASSPORT', 'DRIVERS_LICENSE', 'RESIDENCE_PERMIT'],
    scope: 'region',
    source: 'Feature map §30 ("Government ID (passport, license, permit)", "accepted docs")',
    description:
      'Identity documents accepted at the caller’s region. A document type outside the list is refused before a provider session is opened.',
  }),
] as const;

/*
 * P71 · `SOC-2` — chat extras and Review Before You Send (feature map §19:
 * "GIF provider, voice config, Question CMS, media rules"; "Safety model,
 * thresholds, language models"; ADR-079). Every harm threshold ships `null`:
 * each is a false-positive rate no document chooses (PRD §12 q420), and with
 * none set the model is never asked.
 */
const chatExtrasKeys = [
  define({
    key: 'messaging.review_rules',
    schema: MessageReviewRulesSchema,
    default: {
      warnAt: null,
      requireEditAt: null,
      blockAt: null,
      timeoutMs: 2_000,
      onUnavailable: 'allow',
    },
    scope: 'region',
    source:
      'Feature map §19 (Review Before You Send: "warn / require edit / block", "thresholds, language models"); PRD SOC-2 — thresholds null, timeout and fail direction ADR-079 working values (q420)',
    description:
      'Harm-score thresholds for warn, require-edit and block (null: never), how long a send waits for the model, and what happens when it cannot answer.',
  }),
  define({
    key: 'messaging.review_prompt_key',
    schema: AiPromptKeySchema,
    default: 'safety.message_review',
    scope: 'global',
    source: 'Feature map §19 ("Safety model"), §33 (prompt registry); ADR-079',
    description:
      'The ai_prompts key Review Before You Send runs. The prompt must answer JSON {"score": 0..1}; it ships unregistered.',
  }),
  define({
    key: 'messaging.gif_provider',
    schema: GifProviderSchema,
    /*
     * `none` ships — the option that needs no credential, the
     * `verification.id_provider` posture. `giphy` resolves unavailable until
     * `GIPHY_API_KEY` is deployed.
     */
    default: 'none',
    scope: 'global',
    source: 'Feature map §19 ("GIF provider"), §39 (integrations: "GIF provider"); PRD SOC-2',
    description: 'Which provider GIF search and GIF messages use. none: GIFs are unavailable.',
  }),
  define({
    key: 'messaging.gif_rating',
    schema: GifRatingSchema,
    default: 'pg-13',
    scope: 'region',
    source:
      'Feature map §19 ("GIF provider"); GIPHY rating vocabulary — ADR-079 working default (q422)',
    description: 'The highest content rating a GIF search or a GIF message may carry.',
  }),
  define({
    key: 'messaging.gif_search_limit',
    schema: z.int().min(1).max(50),
    default: 24,
    scope: 'global',
    source: 'Feature map §19 ("GIF provider") — ADR-079 working default',
    description: 'GIFs one search returns.',
  }),
  define({
    key: 'messaging.question_max_length',
    schema: z.int().positive().max(2_000),
    default: 300,
    scope: 'global',
    source: 'Feature map §19 ("Question Game (catalog + custom)") — ADR-079 working default',
    description: 'Longest custom Question Game question, in characters.',
  }),
  define({
    key: 'upload.allowed_audio_mime_types',
    schema: z.array(z.string().min(1)).min(1),
    /*
     * What `file-type` reports for the formats phone and browser recorders
     * write: iOS (`audio/x-m4a`, `audio/mp4`), Android (`audio/aac`,
     * `audio/ogg`), Chrome's MediaRecorder (WebM, which sniffs `video/webm`)
     * and Safari's (MP4, often `video/mp4`). A container that sniffs as video
     * is accepted **only** on a `voice` upload, whose transcode keeps the
     * audio stream alone.
     */
    default: [
      'audio/mp4',
      'audio/x-m4a',
      'audio/aac',
      'audio/mpeg',
      'audio/ogg',
      'audio/ogg; codecs=opus',
      'audio/wav',
      'video/webm',
      'video/mp4',
    ],
    scope: 'global',
    source: 'Feature map §19 ("voice notes", "voice config", "media rules"), §38 ("file uploads")',
    description: 'Types a voice-note upload accepts, identified from the file’s bytes.',
  }),
  define({
    key: 'upload.max_audio_bytes',
    schema: z.int().positive(),
    default: 10 * 1024 * 1024,
    scope: 'global',
    source: 'Feature map §19 ("voice config"), §38 ("file uploads") — ADR-079 working default',
    description: 'Largest voice-note upload, in bytes.',
  }),
  define({
    key: 'media.max_voice_note_seconds',
    schema: z.int().positive().max(3_600),
    default: 120,
    scope: 'global',
    source: 'Feature map §19 ("voice config") — ADR-079 working default (q423)',
    description: 'Longest voice note the transcode worker accepts; a longer one is rejected.',
  }),
  define({
    key: 'media.max_audio_per_entity',
    schema: z.int().positive(),
    default: 5_000,
    scope: 'global',
    source: 'Feature map §19 ("media rules"), §38 ("media limits") — ADR-079 working default',
    description:
      'Voice notes one conversation may hold. A chat accumulates them, so the bound is a runaway guard, not a gallery size.',
  }),
  define({
    key: 'media.audio_bitrate_kbps',
    schema: z.int().min(16).max(320),
    default: 64,
    scope: 'global',
    source: 'Feature map §19 ("voice config") — ADR-079 working default (speech at 64 kbps AAC)',
    description: 'AAC bitrate a voice note is transcoded to.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * P85c · `REV-2`, `REV-3` — recommendation, recognition and Review of the Day
 * ---------------------------------------------------------------------------
 *
 * Here rather than beside the other `review.` rows because two of them need
 * `CronPatternSchema`, which this file defines further down. The split that
 * matters is not where they live but which of them ships with a number.
 *
 * **`review.recommendation_thresholds` ships empty**, and the `reviewKeys`
 * block above already said it would: "the two things P22 refused to default are
 * the feedback vocabulary and the recommendation algorithm (`REV-2`, P85)".
 * Rule 2 of this file's header allows a documented working default where a
 * document states no number; it does not allow one where the number decides
 * *against* somebody. `moderation.thresholds` and `trust.detector_thresholds`
 * are the two precedents, and this is the third — a machine deciding that what
 * a person wrote does not count is a policy decision an operator makes.
 *
 * **`review.elite_criteria` ships with numbers**, because the two badge engines
 * before it do: `group.super_organizer_criteria` and `rps.badge_thresholds`
 * both carry working defaults with hysteresis, and awarding somebody a badge
 * harms nobody. PRD §12 q620 records that the programme's real numbers are a
 * business decision nobody has taken.
 *
 * **`review.review_of_the_day` ships a pool and no order** — P83e's rule, which
 * this is the second application of: the pool is what the feature's name
 * promises and has defaults, the weights are an invented ordering and are all
 * zero, which makes the pick a seeded draw from the eligible reviews.
 */
const reviewRecognitionKeys = [
  define({
    key: 'review.recommendation_thresholds',
    schema: ReviewRecommendationThresholdsSchema,
    /*
     * No default. An empty map is the shipped state either way, but the
     * difference is visible in `/admin/config`: a key with no row has never
     * been decided, and a key seeded `{}` looks like somebody decided nothing
     * should ever be de-recommended. The first is true.
     */
    scope: 'region',
    source:
      'Feature map §16 ("Recommendation algorithm, risk scoring"); REV-2; PRD §12 q620 — no number documented, and none invented (ADR-101 §2)',
    description:
      'Confidence per policy-finding kind at which a review stops being recommended. Empty — the shipped state — recommends every review however a detector scored it.',
  }),
  define({
    key: 'review.elite_criteria',
    schema: ReviewEliteCriteriaSchema,
    /*
     * A year's window; twenty reviews to be Elite and fifteen to stay, fifty
     * for Elite Black and forty to stay — `group.super_organizer_criteria`'s
     * ten points of hysteresis, in reviews. The quality conditions are
     * deliberately mild: a quarter of the reviews carrying a photo, one
     * helpful vote per two reviews, and no more than two the recommendation
     * rule turned down (which is nobody at all while that rule is unset).
     */
    default: {
      windowDays: 365,
      gold: {
        minReviews: 20,
        keepReviews: 15,
        minWithPhotos: 5,
        minHelpfulVotes: 10,
        maxNotRecommended: 2,
      },
      black: {
        minReviews: 50,
        keepReviews: 40,
        minWithPhotos: 15,
        minHelpfulVotes: 40,
        maxNotRecommended: 2,
      },
    },
    scope: 'global',
    source:
      'Feature map §16 ("Elite (Gold/Black)", "Rule engine, thresholds"); REV-3; PRD §12 q620 — ADR-101 working default',
    description:
      'When the two Elite tiers are earned and kept. The tiers are exclusive: Elite Black replaces Elite rather than stacking with it.',
  }),
  define({
    key: 'review.review_of_the_day',
    schema: ReviewOfTheDayRulesSchema,
    /*
     * The pool: a recommended, published review from the last month, with at
     * least a paragraph of words and four stars. The order: nothing, so the
     * day's pick is a seeded draw from that pool. A weight here is an ordering
     * nobody has stated — P83e's argument, and `ranking.weights`' before it.
     */
    default: {
      lookbackDays: 30,
      minLength: 200,
      minRating: 4,
      minHelpfulVotes: 0,
      requireMedia: false,
      weights: { helpful: 0, length: 0, recency: 0, rating: 0 },
    },
    scope: 'global',
    source:
      'Feature map §16 ("Review of the Day", "selection logic"); REV-2; PRD §12 q622 — ADR-101 (pool defaulted, order not)',
    description:
      'Which reviews may be Review of the Day, and how the day’s pick is ordered inside that pool. Every weight zero — the shipped state — draws on a seed of the day.',
  }),
  define({
    key: 'review.recognition_cron',
    schema: CronPatternSchema,
    /*
     * 04:40 UTC — after `group.reputation_cron` (05:30 is later, but these do
     * not read each other) and away from the 03:15/04:20/05:00 cluster the
     * other nightly passes sit in. The two steps it runs are independent;
     * recognition first, because Review of the Day reads `recommended` and
     * recognition does not read the day's pick.
     */
    default: '40 4 * * *',
    scope: 'global',
    source: 'Feature map §16 ("Rule engine") — ADR-101 working default',
    description:
      'When the nightly pass recomputes reviewer recognitions and picks the Review of the Day.',
  }),
] as const;

/*
 * P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`. Feature map §34 names every figure
 * and no period, schedule or retention for any of them; these are the rules the
 * rollups run by (ADR-115).
 */
/*
 * ---------------------------------------------------------------------------
 * P91 · `INT-1`, `MON-3` — the public API (ADR-118)
 *
 * What a *tier* decides (calls, rate, fields, price) is an `api_plans` row,
 * never a key here. These are the platform's bounds around every tier, and no
 * document states any of them, so each default is a working value that errs
 * towards less: an hour-long token, a handful of applications, a page no larger
 * than the internal APIs'.
 * ---------------------------------------------------------------------------
 */
const publicApiKeys = [
  define({
    key: 'public_api.base_url',
    schema: z.url({ protocol: /^https?$/u }),
    // `calendar.feed_base_url`'s origin, for its reason: an integrator's server
    // calls the API directly. Read from configuration rather than from the
    // request's Host header, so a published document cannot be made to name
    // another host.
    default: 'https://api.jeiger.com',
    scope: 'global',
    source: 'PDD §14 (public API); infra/helm/jeiger/values-prod.yaml (hosts.api) — ADR-118',
    description:
      'Public origin of the API that the public API documents and token URL are written against.',
  }),
  define({
    key: 'public_api.oauth_token_ttl_seconds',
    schema: z.int().min(60).max(86_400),
    default: 3_600,
    scope: 'global',
    source: 'Feature map §36 row 2 ("OAuth clients/secrets") — P91 working default (ADR-118)',
    description:
      'How long an access token from the client-credentials grant lives. Revoking the client ends it sooner.',
  }),
  define({
    key: 'public_api.applications_max_per_business',
    schema: z.int().min(1).max(100),
    default: 5,
    scope: 'global',
    source: 'Feature map §36 row 2 ("applications") — P91 working default (ADR-118)',
    description: 'API applications one business may hold at once. Suspended ones count.',
  }),
  define({
    key: 'public_api.credentials_max_per_application',
    schema: z.int().min(1).max(100),
    default: 10,
    scope: 'global',
    source: 'Feature map §36 row 2 ("keys, OAuth clients") — P91 working default (ADR-118)',
    description:
      'Live API keys plus live OAuth clients one application may hold. Revoked ones do not count.',
  }),
  define({
    key: 'public_api.page_size_max',
    schema: z.int().min(1).max(500),
    default: 100,
    scope: 'global',
    source: 'PDD §14 (public API) — P91 working default (ADR-118)',
    description:
      'The largest `limit` a public list answers. A list is one metered call, however many records it holds.',
  }),
  define({
    key: 'public_api.flush_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // `ads.flush_cron`'s minute, for its reason: Redis is the counting truth and
    // PostgreSQL the billing truth, and a lost Redis loses at most this much.
    default: '* * * * *',
    scope: 'global',
    source: 'MON-3 ("metering") — P91 working default (ADR-118)',
    description:
      'How often the per-application call counters are copied from Redis into the daily usage table (UTC).',
  }),
  define({
    key: 'public_api.rollup_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Hourly, so the developer portal's month-to-date is at most an hour old, and
    // a month closes within the first hour after it ends.
    default: '5 * * * *',
    scope: 'global',
    source: 'MON-3 ("metering + monthly rollup") — P91 working default (ADR-118)',
    description:
      'How often each application’s month is recomputed from its daily usage, and ended months are closed (UTC).',
  }),
  /*
   * P91b · invoicing, detection and alerts (ADR-119).
   */
  define({
    key: 'public_api.billing_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Hourly, a quarter of an hour after the rollup, so a month that closed at :05
    // is invoiced by :20 of the same hour. Each run also reconciles charges a
    // lost webhook left pending.
    default: '20 * * * *',
    scope: 'global',
    source: 'MON-3 ("overage via fee_schedule"), MON-1 — P91b working default (ADR-119)',
    description:
      'How often closed API usage months are invoiced and charged, and pending charges reconciled (UTC).',
  }),
  define({
    key: 'public_api.abuse_scan_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    default: '35 * * * *',
    scope: 'global',
    source: 'Feature map §39 ("abuse controls") — P91b working default (ADR-119)',
    description:
      'How often the burst and scrape detectors read today’s and yesterday’s API counters (UTC). Asks nothing while no threshold is set.',
  }),
  define({
    key: 'public_api.abuse_thresholds',
    schema: ApiAbuseThresholdsSchema,
    /*
     * No default (P85b): a number that opens a case *against* a business is a
     * decision, and none of the documents makes it. Unset — or both `null` — the
     * scan reads nothing and files nothing.
     */
    scope: 'global',
    source: 'Feature map §39 ("abuse controls") — no documented value (PRD §12 q762)',
    description:
      'Per application and UTC day: `burst` is how many rate-limited refusals, `scrape` how many cursor-paged list calls, open a Trust & Safety case about the business. `null` disables that detector.',
  }),
  define({
    key: 'public_api.abuse_report_reason',
    schema: z.string().min(1).max(100),
    default: 'api_abuse',
    scope: 'global',
    source: 'Mirrors rps.cheat_report_reason and gift.dispute_report_reason — P91b (ADR-119)',
    description:
      'The report_reasons key an API abuse finding is filed to Trust & Safety under; `trust.routing_rules` routes on it.',
  }),
  define({
    key: 'public_api.usage_alert_percents',
    schema: z.array(z.int().min(1).max(1_000)).max(10),
    // An alert only tells the billing member something; it decides nothing
    // against anybody, so a working default ships (P85c's "grants may ship").
    default: [80, 100],
    scope: 'global',
    source:
      'Feature map §39 ("usage dashboards"); TASK-091b ("usage alerts to the billing member") — P91b working default (ADR-119)',
    description:
      'Percentages of a tier’s included calls at which the billing member is told, once per application and month. Empty: no alerts.',
  }),
] as const;

/*
 * P106b · `MON-3`: the Certified Partner Program's billing run (ADR-163). The
 * membership and the commission rates are `fee_schedule` rows, not keys.
 */
const partnerBillingKeys = [
  define({
    key: 'partners.billing_cron',
    schema: CronPatternSchema,
    // Hourly, at :35 — clear of the public API's :20 — so a month's statements
    // are raised within the first hour of it, and a charge a lost webhook left
    // pending is reconciled within the hour.
    default: '35 * * * *',
    scope: 'global',
    source: 'Feature map §39 ("pay monthly membership") — P106b working default (ADR-163)',
    description:
      'How often partner statements are raised and charged, and pending charges reconciled (UTC).',
  }),
] as const;

/*
 * P106c · `MON-4`: affiliate fraud checks (feature map §39 "fraud checks"). No
 * document states a number; both are working defaults of ADR-164, and each
 * only ever withholds a commission — neither refuses anybody a purchase.
 */
const affiliateKeys = [
  define({
    key: 'affiliates.click_velocity_per_hour',
    schema: z.int().min(1).max(1_000),
    // A person shares a link, a household follows it a few times; ten clicks
    // from one network on one link inside an hour is a script.
    default: 10,
    scope: 'global',
    source: 'Feature map §39 ("fraud checks") — P106c working default (ADR-164, PRD §12 q1112)',
    description:
      'Clicks on one affiliate link from one network in a clock hour that can still be credited; later ones are recorded and never earn.',
  }),
  define({
    key: 'affiliates.min_seconds_to_convert',
    schema: z.int().min(0).max(3_600),
    // Following a link, choosing a gift and paying for it takes longer than
    // this; a purchase faster than a person can read is a click injected at
    // checkout (cookie stuffing).
    default: 30,
    scope: 'global',
    source: 'Feature map §39 ("fraud checks") — P106c working default (ADR-164, PRD §12 q1112)',
    description:
      'A purchase this soon after the click that would earn it is refused (`too_fast`) and earns nothing.',
  }),
  /*
   * TASK-106i · payouts over Connect (feature map §39 "payouts"; ADR-167). No
   * document states a hold or a minimum, and each decides when somebody is
   * paid, so neither has a default: until both are written nothing is paid
   * (PRD §12 q1155) — the commission still accrues and waits.
   */
  define({
    key: 'affiliates.payout_hold_days',
    schema: z.int().min(0).max(365),
    scope: 'global',
    source: 'Feature map §39 ("payouts") — no default; unset pays nothing (PRD §12 q1155)',
    description:
      'Days an affiliate commission waits after the purchase before it is paid out — the window in which the purchase can still be refunded. A reversal counts at once. Unset: no payouts.',
  }),
  define({
    key: 'affiliates.payout_minimums',
    schema: z.record(z.string().regex(/^[A-Z]{3}$/u), z.int().min(1).max(100_000_000)),
    default: {},
    scope: 'global',
    source:
      'Feature map §39 ("payouts") — no amount documented; empty pays nothing (PRD §12 q1155)',
    description:
      'Per currency, the least an affiliate payout may be (minor units); a smaller balance waits for the next run. A currency not listed is never paid out.',
  }),
  define({
    key: 'affiliates.payout_cron',
    schema: CronPatternSchema,
    // Hourly at :50, clear of partner billing's :35 and the public API's :20,
    // so a payout a failed transfer left is retried within the hour.
    default: '50 * * * *',
    scope: 'global',
    source: 'Feature map §39 ("payouts") — TASK-106i working default (ADR-167)',
    description: 'How often affiliate payouts are made and failed transfers retried (UTC).',
  }),
  /*
   * TASK-107i · `MON-4`: a white-label brand's operator is paid its share of
   * JEIGER's fee over Connect (ADR-171) — ADR-167's arithmetic, so the same
   * two numbers decide when, and neither is documented.
   */
  define({
    key: 'brand.rev_share_hold_days',
    schema: z.int().min(0).max(365),
    scope: 'global',
    source:
      'Feature map §39 ("Brand/tenant manager (… payment accounts)") — no default; unset pays nothing (PRD §12 q1182)',
    description:
      'Days a brand operator’s share of a charge waits before it is paid out — the window in which the charge can still be refunded. A reversal counts at once. Unset: no payouts.',
  }),
  define({
    key: 'brand.rev_share_minimums',
    schema: z.record(z.string().regex(/^[A-Z]{3}$/u), z.int().min(1).max(100_000_000)),
    default: {},
    scope: 'global',
    source:
      'Feature map §39 ("payment accounts") — no amount documented; empty pays nothing (PRD §12 q1182)',
    description:
      'Per currency, the least a brand operator’s payout may be (minor units); a smaller balance waits for the next run. A currency not listed is never paid out.',
  }),
  define({
    key: 'brand.rev_share_cron',
    schema: CronPatternSchema,
    // Hourly at :55, after the affiliates' :50: the run first accrues every
    // brand charge settled since the last one, then pays.
    default: '55 * * * *',
    scope: 'global',
    source: 'Feature map §39 ("payment accounts") — TASK-107i working default (ADR-171)',
    description:
      'How often brand operators’ shares are accrued, payouts made and failed transfers retried (UTC).',
  }),
] as const;

/*
 * TASK-107c · `MON-4`: SDK licensing (feature map §39 "SDK license manager, keys,
 * usage metering"; ADR-172). The meter is the public API's arrangement: Redis
 * counts, the minutely flush copies, the hourly rollup recomputes each month.
 */
const sdkKeys = [
  define({
    key: 'sdk.keys_max_per_licence',
    schema: z.int().min(1).max(100),
    default: 5,
    scope: 'global',
    source: 'Feature map §39 ("keys") — TASK-107c working default (ADR-172, PRD §12 q1189)',
    description: 'Live keys one SDK licence may hold at once. Revoked keys do not count.',
  }),
  define({
    key: 'sdk.flush_cron',
    schema: CronPatternSchema,
    // `public_api.flush_cron`'s minute, for its reason: a lost Redis loses at
    // most this much of the count.
    default: '* * * * *',
    scope: 'global',
    source: 'Feature map §39 ("usage metering") — TASK-107c working default (ADR-172)',
    description:
      'How often the per-licence engine call counters are copied from Redis into the daily usage table (UTC).',
  }),
  define({
    key: 'sdk.rollup_cron',
    schema: CronPatternSchema,
    // Hourly at :15, clear of the other hourly runs: a licensee's month-to-date
    // is at most an hour old, and a month closes within the first hour after it.
    default: '15 * * * *',
    scope: 'global',
    source: 'Feature map §39 ("usage metering") — TASK-107c working default (ADR-172)',
    description:
      'How often each SDK licence’s month is recomputed per engine from its daily usage, and ended months are closed (UTC).',
  }),
  define({
    key: 'sdk.billing_cron',
    schema: CronPatternSchema,
    // Hourly at :25, ten minutes after the rollup at :15 closes a month, so a
    // month is invoiced within the hour after it closes, and clear of partner
    // billing's :35 and data licensing's :40.
    default: '25 * * * *',
    scope: 'global',
    source:
      'Feature map §39 ("SDK license manager", "revenue-share") — TASK-107d working default (ADR-173)',
    description:
      'How often SDK licence invoices are raised for ended months, invoices and rev-share statements charged, and pending charges reconciled (UTC).',
  }),
] as const;

/*
 * TASK-106d · `MON-3`: data licensing (feature map §39 "anonymization &
 * consent rules"; ADR-165). The floor below which a cell is withheld is a
 * privacy decision nobody has made, so it has **no default**: until it is
 * written, nothing is released (PRD §12 q1116). The consent basis ships the
 * way that shows less (q1117).
 */
const dataLicensingKeys = [
  define({
    key: 'data_licensing.k_min',
    schema: z.int().min(DATA_LICENSING_K_FLOOR).max(DATA_LICENSING_K_CEILING),
    scope: 'global',
    source:
      'Feature map §39 ("anonymization & consent rules") — no default; unset releases nothing (PRD §12 q1116)',
    description:
      'The fewest distinct people a released cell may hold; a dataset may ask for more, never fewer. Unset: no dataset can be previewed or released.',
  }),
  define({
    key: 'data_licensing.consent_basis',
    schema: DataLicensingConsentBasisSchema,
    // Every privacy setting ships in the direction that shows less (PROF-5).
    default: 'opt_in',
    scope: 'global',
    source: 'Feature map §39 ("consent rules") — P106d working default (ADR-165, PRD §12 q1117)',
    description:
      '`opt_in`: a person is counted in a licensed dataset only after saying yes. `opt_out`: everybody is, until they say no.',
  }),
  define({
    key: 'data_licensing.billing_cron',
    schema: CronPatternSchema,
    // Hourly at :40, clear of partner billing's :35 and affiliate payouts' :50,
    // so a feed's period is invoiced within its first hour and a charge a lost
    // webhook left pending is reconciled within the hour.
    default: '40 * * * *',
    scope: 'global',
    source: 'Feature map §39 ("licensing terms") — TASK-106j working default (ADR-168)',
    description:
      'How often data licence invoices are raised and charged, and pending charges reconciled (UTC).',
  }),
] as const;

/*
 * P91c · `INT-1`: the integration provider registry and outbound webhooks
 * (feature map §36 row 1: "rate limits, provider priority, webhooks (retries,
 * logs), error logs"). No document states a number; every one below is a
 * working default of ADR-120 and none decides anything against a person.
 */
const integrationKeys = [
  define({
    key: 'integrations.error_log_retention_days',
    schema: z.int().min(1).max(365),
    // A month: long enough to see last week's outage beside this week's, short
    // enough that the log is about the present. Pruned as new errors arrive.
    default: 30,
    scope: 'global',
    source: 'Feature map §36 row 1 ("error logs") — P91c working default (ADR-120)',
    description: 'How long a provider failure stays in the integration error log.',
  }),
  define({
    key: 'webhooks.retry_schedule_seconds',
    schema: z.array(z.int().min(10).max(86_400)).min(0).max(12),
    /*
     * One immediate attempt, then after 1 minute, 5 minutes, 30 minutes, 2
     * hours, 6 hours and 12 hours — seven attempts over about twenty hours, so
     * a receiver down for a night still gets the morning's retry. Stripe's own
     * schedule spans three days; a day is enough for events that describe
     * tonight's reservations.
     */
    default: [60, 300, 1_800, 7_200, 21_600, 43_200],
    scope: 'global',
    source: 'Feature map §36 row 1 ("webhooks (retries, logs)") — P91c working default (ADR-120)',
    description:
      'Seconds to wait before each retry of an outbound webhook. The first attempt is immediate; empty means no retries.',
  }),
  define({
    key: 'webhooks.timeout_ms',
    schema: z.int().min(1_000).max(30_000),
    // Ten seconds: a receiver that has not answered by then is treated as a
    // failure and retried, which is cheaper than a worker slot held open.
    default: 10_000,
    scope: 'global',
    source: 'Feature map §36 row 1 ("webhooks") — P91c working default (ADR-120)',
    description: 'How long one webhook attempt waits for the receiver to answer.',
  }),
  define({
    key: 'webhooks.max_endpoints_per_owner',
    schema: z.int().min(1).max(100),
    default: 10,
    scope: 'global',
    source: 'Feature map §36 row 1 ("webhooks") — P91c working default (ADR-120)',
    description: 'Most webhook endpoints one business (or the platform) may register.',
  }),
  define({
    key: 'webhooks.delivery_retention_days',
    schema: z.int().min(1).max(365),
    default: 30,
    scope: 'global',
    source: 'Feature map §36 row 1 ("webhooks (retries, logs)") — P91c working default (ADR-120)',
    description:
      'How long a finished webhook delivery and its attempt log are kept. Pending deliveries are never pruned.',
  }),
  define({
    key: 'webhooks.sweep_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    // Every five minutes: re-enqueue a delivery whose delayed job was lost and
    // prune finished ones. The delayed job, not the sweep, is the schedule.
    default: '*/5 * * * *',
    scope: 'global',
    source: 'Feature map §36 row 1 ("webhooks (retries, logs)") — P91c working default (ADR-120)',
    description: 'How often due webhook deliveries are re-enqueued and old ones pruned (UTC).',
  }),
] as const;

const analyticsKeys = [
  define({
    key: 'analytics.event_ttl_days',
    schema: z.int().min(1).max(3_650),
    /*
     * PDD §20's risk row: "strict TTLs on logs, roll older analytics into
     * Postgres aggregates". After P89 the only reader of a raw row is the
     * rollup, which recomputes at most `analytics.recompute_days` back, so the
     * TTL no longer deletes anything a chart draws — the P21 objection (q68).
     * Ninety days leaves a quarter of raw history to backfill a metric added
     * later. Read on every write, so a change applies to new rows only.
     */
    default: 90,
    scope: 'global',
    source: 'PDD §20 ("strict TTLs on logs") — ADR-115 working default; PRD §12 q712',
    description:
      'Days a raw analytics_events row lives in Cassandra. The daily and hourly figures in PostgreSQL are kept.',
  }),
  define({
    key: 'analytics.hourly_cron',
    schema: CronPatternSchema,
    // Five past, so the hour being rolled has closed and its stragglers landed.
    default: '5 * * * *',
    scope: 'global',
    source: 'PDD §4 ("aggregation jobs") — ADR-115 working default',
    description: 'When the previous hour of the event stream is rolled up (UTC).',
  }),
  define({
    key: 'analytics.nightly_cron',
    schema: CronPatternSchema,
    // 02:30 UTC, before the 03:15–05:30 cluster of nightly passes it reads the results of.
    default: '30 2 * * *',
    scope: 'global',
    source: 'PDD §4 ("aggregation jobs") — ADR-115 working default',
    description:
      'When the daily figures are recomputed from every owning module, the event stream and the active-account counter (UTC).',
  }),
  define({
    key: 'analytics.recompute_days',
    schema: z.int().min(1).max(14),
    /*
     * How many days back the nightly pass recomputes. More than one because an
     * owner's row can change after its day (a lead answered tomorrow, a refund
     * next week) and a late event can land in yesterday's hour; three covers a
     * weekend of a failing source without hiding a real change for a week.
     */
    default: 3,
    scope: 'global',
    source: 'PDD §4 ("aggregation jobs") — ADR-115 working default',
    description: 'Days the nightly pass recomputes, counting back from yesterday.',
  }),
  define({
    key: 'analytics.max_range_days',
    schema: z.int().min(1).max(1_100),
    // A year and a day: a year-on-year view of a leap year.
    default: 366,
    scope: 'global',
    source: 'Feature map §34 ("day/hour", "growth") — ADR-115 working default',
    description: 'The longest range one analytics read may ask for.',
  }),
] as const;

/*
 * P99a · `AIP-1` (ADR-133): the AI Receptionist / Host. Feature map §23's
 * Super Admin column — "telephony provider, voice catalog, RAG/LLM config,
 * retention/security" — as rows. Both prompts ship **unregistered**, so a fresh
 * deployment sends no caller's words to any vendor until an operator writes
 * them; every number below is a working default (PRD §12 q890–q895).
 */
/*
 * ---------------------------------------------------------------------------
 * Pro Networks (P100a · `NET-1`; feature map §27 row 2; ADR-135)
 *
 * A network's profile reuses the group's rules — `group.slug_rules`,
 * `group.name_max_length`, `group.description_max_length`,
 * `group.max_social_links`, `group.allowed_domains` and, for the website,
 * `sponsor.url_policy` — because a network page is a group page's sibling and a
 * second copy of each rule is a second answer that drifts. The one number
 * §27's Super Admin column ("limits") adds is how many administrators one
 * network may have; "unlimited groups" is the row's own words, so there is no
 * group cap.
 * ---------------------------------------------------------------------------
 */
const networkKeys = [
  define({
    key: 'network.admins_max',
    schema: z.int().min(1).max(500),
    /*
     * Twenty-five. No document gives a figure (PRD §12 q909): a network with
     * more administrators than this is one an operator raises by hand, and the
     * cap exists so a compromised admin account cannot mint a thousand more.
     */
    default: 25,
    scope: 'brand',
    source: 'Feature map §27 row 2 (Super Admin: "limits") — ADR-135 working default, PRD §12 q909',
    description: 'How many Network Admins one Pro Network may have.',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Enterprise organizations — P101a · `ADS-3` (feature map §27 row 1)
 * ---------------------------------------------------------------------------
 */
const enterpriseKeys = [
  define({
    key: 'enterprise.import_max_rows',
    schema: z.int().min(1).max(2_000),
    /*
     * Five hundred. No document gives a figure (PRD §12 q958): an apply writes
     * one listing at a time inside the request, so the cap is what keeps a bulk
     * update inside a request's lifetime. A chain larger than this splits its
     * file; an operator may raise it to the schema's 2,000.
     */
    default: 500,
    scope: 'brand',
    source:
      'Feature map §27 row 1 (Super Admin: "import engine") — ADR-141 working default, PRD §12 q958',
    description: 'How many rows one organization bulk-update file may hold.',
  }),
  define({
    key: 'enterprise.routing_max_rules',
    schema: z.int().min(1).max(200),
    /*
     * Fifty (PRD §12 q966): no document gives a figure. Every lead walks the
     * list in order, so the cap bounds the per-lead work and the editor; a
     * chain needing more writes groups instead of a rule per store.
     */
    default: 50,
    scope: 'brand',
    source:
      'Feature map §27 row 1 (Super Admin: "routing engine") — ADR-142 working default, PRD §12 q966',
    description: 'How many lead-routing rules one organization may keep (the fallback aside).',
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * PDD §21 — tournaments (TASK-244b, ADR-182, PRD §12 q1352–q1361)
 * ---------------------------------------------------------------------------
 */

const tournamentKeys = [
  define({
    key: 'tournament.score_confirm_hours',
    schema: z.int().min(1).max(168),
    default: 24,
    scope: 'global',
    source: 'PDD §21; PRD TRN-7, §12 q1353 — working default (ADR-182, TASK-244)',
    description: 'After this long an unanswered reported result is confirmed.',
  }),
  define({
    key: 'tournament.partner_accept_hours',
    schema: z.int().min(1).max(720),
    default: 72,
    scope: 'global',
    source: 'PDD §21; PRD TRN-4 — working default (ADR-182, TASK-244)',
    description:
      'How long an invited doubles partner has to accept before the provisional entry lapses.',
  }),
  define({
    key: 'tournament.waitlist_offer_minutes',
    schema: z.int().min(5).max(10_080),
    default: 120,
    scope: 'global',
    source: 'PDD §21; PRD TRN-4 — working default (ADR-182, TASK-244)',
    description: 'How long the head of a division’s waitlist holds an offered place.',
  }),
  define({
    key: 'tournament.entry_hold_minutes',
    schema: z.int().min(1).max(1440),
    default: 15,
    scope: 'global',
    source: 'PDD §21; PRD TRN-5 — working default (ADR-182, TASK-244)',
    description: 'How long a paid entry’s checkout holds its place.',
  }),
  define({
    key: 'tournament.offline_payment_hours',
    schema: z.int().min(1).max(720),
    /*
     * TASK-244c (q1354): an offline payment (cash, GCash, a bank transfer) is
     * verified by a person, so its place is held for days, not the card
     * checkout's minutes — the hold must never lapse faster than an organizer
     * can check a transfer. Three days, `partner_accept_hours`' default.
     */
    default: 72,
    scope: 'region',
    source: 'PRD TRN-5, §12 q1354 — TASK-244c working default (ADR-182)',
    description:
      'How long an entry paying offline holds its place while a director verifies the payment.',
  }),
  define({
    key: 'tournament.partner_payment_hours',
    schema: z.int().min(1).max(168),
    /*
     * TASK-244h (q1362): once any share of an entry is paid, the hold runs this
     * long from then, so a doubles partner away from a screen is not lapsed by
     * the card checkout's minutes. Never past the tournament's start; the draw
     * lock withdraws and refunds an entry still unpaid whenever it comes.
     */
    default: 24,
    scope: 'global',
    source: 'PRD TRN-5, §12 q1362 — owner decision (TASK-244h)',
    description:
      'How long an entry holds its place after its first share is paid, for the rest to be paid.',
  }),
  define({
    key: 'tournament.fee_bill_retry_hours',
    schema: DuesHoursSchema,
    // A day and two days after the bill's first charge; then the organizer is past due.
    default: [24, 48],
    scope: 'global',
    source: 'PRD TRN-5, §12 q1363 — owner decision (TASK-244h); mirrors venue.league_retry_hours',
    description:
      'Hours after an offline-fee bill is first charged at which a declined card is tried again, in order. When the list is spent the organizer is past due.',
  }),
  define({
    key: 'tournament.sweep_cron',
    schema: CronPatternSchema,
    // Every five minutes: it re-reads card shares whose webhook was lost,
    // releases lapsed holds, retries failed refunds and pays organizers out
    // after `ends_at`. A hold lapses by being touched whatever this says.
    default: '*/5 * * * *',
    scope: 'global',
    source: 'PRD TRN-5 — TASK-244c working default (ADR-182; `ticket.sweep_cron`’s shape)',
    description:
      'When the tournament sweep runs: lost webhooks, lapsed holds, refunds and payouts (UTC).',
  }),
  define({
    key: 'tournament.min_rest_minutes',
    schema: z.int().min(0).max(600),
    default: 15,
    scope: 'global',
    source: 'PDD §21; PRD TRN-6 — working default (ADR-182, TASK-244)',
    description: 'Least time between two of one player’s matches; the scheduler refuses less.',
  }),
  define({
    key: 'tournament.match_minutes_default',
    schema: z.int().min(5).max(240),
    default: 25,
    scope: 'global',
    source: 'PDD §21; PRD TRN-6 — working default (ADR-182, TASK-244)',
    description: 'Court minutes per match for the workload estimate when the ruleset names none.',
  }),
  define({
    key: 'tournament.refund_schedule',
    schema: z.array(VenueQuoteCancellationStepSchema).max(10),
    default: [
      { daysBefore: 7, refundPercent: 100 },
      { daysBefore: 2, refundPercent: 50 },
      { daysBefore: 0, refundPercent: 0 },
    ],
    scope: 'global',
    source: 'PDD §21; PRD TRN-5, §12 q1359 — working default (ADR-182, TASK-244)',
    description:
      'Participant withdrawal refunds by days before the start; an organizer cancellation always refunds in full.',
  }),
  define({
    key: 'tournament.payment_rails',
    schema: z
      .array(TournamentFeeRailSchema)
      .max(2)
      .refine((rails) => new Set(rails).size === rails.length, 'each rail appears once'),
    /*
     * PDD §21 states `["offline"]` with region `US` at `["card", "offline"]`.
     * The catalogue carries one default per key, so the global one is seeded and
     * the US value is an administrator's `region:US` row (TASK-244c, q1357).
     */
    default: ['offline'],
    scope: 'region',
    source: 'PDD §21; PRD TRN-5, §12 q1354, q1357 — working default (ADR-182, TASK-244)',
    description: 'Which entry-fee rails a region’s organizers may use.',
  }),
  define({
    key: 'tournament.platform_fee_refundable',
    schema: z.boolean(),
    default: false,
    scope: 'global',
    source: 'PDD §21; PRD TRN-5, §12 q1359 — working default (ADR-182, TASK-244)',
    description: 'Whether the platform fee is returned with a refund.',
  }),
  /*
   * TASK-248d (`TRN-12`, q1453): the JEIGER rating's Glicko-2 numbers. The
   * defaults are Glickman's own ("Example of the Glicko-2 system", 2013): an
   * unrated player is 1500 with RD 350 and volatility 0.06, τ in 0.3–1.2 (0.5
   * here, mid-range). The RD floor and the period's length are working
   * defaults the owner may change.
   */
  define({
    key: 'tournament.rating_initial',
    schema: z.int().min(100).max(3000),
    default: 1500,
    scope: 'global',
    source: 'PRD TRN-12, §12 q1453 — Glickman 2013 (TASK-248d)',
    description: 'The JEIGER rating an account starts a sport at.',
  }),
  define({
    key: 'tournament.rating_rd_initial',
    schema: z.int().min(50).max(500),
    default: 350,
    scope: 'global',
    source: 'PRD TRN-12, §12 q1453 — Glickman 2013 (TASK-248d)',
    description:
      'The rating deviation an unrated account starts at; no RD ever grows past it, however long a player sits out.',
  }),
  define({
    key: 'tournament.rating_rd_min',
    schema: z.int().min(1).max(200),
    default: 30,
    scope: 'global',
    source: 'PRD TRN-12, §12 q1453 — working default (TASK-248d)',
    description:
      'The rating deviation a JEIGER rating never falls below, so a long record still moves.',
  }),
  define({
    key: 'tournament.rating_volatility_initial',
    schema: z.number().min(0.01).max(0.2),
    default: 0.06,
    scope: 'global',
    source: 'PRD TRN-12, §12 q1453 — Glickman 2013 (TASK-248d)',
    description: 'The Glicko-2 volatility an unrated account starts at.',
  }),
  define({
    key: 'tournament.rating_tau',
    schema: z.number().min(0.2).max(1.2),
    default: 0.5,
    scope: 'global',
    source: 'PRD TRN-12, §12 q1453 — Glickman 2013 suggests 0.3–1.2 (TASK-248d)',
    description: 'Glicko-2’s system constant τ: how far volatility may move in one rating period.',
  }),
  define({
    key: 'tournament.rating_period_hours',
    schema: z.int().min(1).max(720),
    default: 24,
    scope: 'global',
    source: 'PRD TRN-12, §12 q1453 — working default (TASK-248d)',
    description:
      'The length of a JEIGER rating period (fixed UTC windows): every match recorded in one period is rated together when it ends.',
  }),
  define({
    key: 'tournament.prize_mode',
    schema: z.enum(TOURNAMENT_PRIZE_MODES),
    // No default (PDD §21): prize text is shown only once an administrator has
    // said who funds prizes, and v1 accepts only the organizer or a sponsor (q1352).
    scope: 'global',
    source: 'PDD §21; PRD TRN-11, §3.2, §12 q1352',
    description:
      'Must be set before any prize text is shown; `organizer_or_sponsor` is the only value v1 accepts.',
  }),
] as const;

const receptionistKeys = [
  define({
    key: 'receptionist.telephony_providers',
    schema: z
      .array(TelephonyProviderKeySchema)
      .max(10)
      .refine((keys) => new Set(keys).size === keys.length, {
        message: 'A provider is listed twice.',
      }),
    // `['twilio']` until TASK-111 (ADR-175); `TelnyxProvider` moved the seeded row.
    default: ['telnyx'],
    scope: 'global',
    source:
      'Feature map §23 (Super Admin: "telephony provider"); PDD §2 (Telnyx SMS/voice) — ADR-133, ADR-175',
    description:
      'Which Programmable Voice adapters may give a business its number, first preferred. Empty: no number can be provisioned; numbers already given keep answering.',
  }),
  define({
    key: 'receptionist.turn_prompt_key',
    schema: AiPromptKeySchema,
    default: 'receptionist.turn',
    scope: 'global',
    source: 'Feature map §23 (Super Admin: "RAG/LLM config"), §33 — ADR-133 (PRD §12 q891)',
    description:
      'The `ai_prompts` key that answers one thing a caller said; must answer {"reply":…,"action":"answer|ask|qualify_lead|take_message|transfer|send_link|skill|goodbye",…} with `{{businessName}}`, `{{agentName}}`, `{{language}}`, `{{grounding}}`, `{{faq}}`, `{{leadQuestions}}`, `{{links}}`, `{{skills}}`, `{{history}}` and `{{utterance}}` offered. Ships unregistered: until it is written every caller is asked to leave a message.',
  }),
  define({
    key: 'receptionist.summary_prompt_key',
    schema: AiPromptKeySchema,
    default: 'receptionist.summary',
    scope: 'global',
    source: 'Feature map §23 ("AI summary") — ADR-133 (PRD §12 q891)',
    description:
      'The `ai_prompts` key that summarises a finished call for the business, with `{{businessName}}`, `{{language}}`, `{{transcript}}`, `{{message}}` and `{{lead}}` offered. Ships unregistered.',
  }),
  define({
    key: 'receptionist.turn_timeout_ms',
    schema: z.int().min(500).max(12_000),
    // A provider waits about fifteen seconds for a webhook before it gives up
    // on the call, and the answer still has to be rendered and sent back.
    default: 8_000,
    scope: 'global',
    source: 'ADR-133 working default (a provider waits about 15 s for a webhook)',
    description:
      'How long one turn waits for the model before the caller is asked to leave a message instead.',
  }),
  define({
    key: 'receptionist.faq_top_k',
    schema: z.int().min(0).max(20),
    default: 5,
    scope: 'global',
    source: 'Feature map §23 ("FAQ/RAG answers") — ADR-133 working default',
    description: 'How many of a business’s FAQ entries one turn is grounded in.',
  }),
  define({
    key: 'receptionist.languages',
    schema: z.array(ReceptionistLanguageSchema).min(1).max(20),
    default: [
      { locale: 'en-US', label: 'English' },
      { locale: 'es-US', label: 'Español' },
    ],
    scope: 'global',
    source: 'Feature map §23 ("multiple languages") — ADR-133 working default (PRD §12 q893)',
    description:
      'The languages a receptionist may speak, each named in itself for the keypad menu. A business picks its main language and up to four more from these.',
  }),
  define({
    key: 'receptionist.voices',
    schema: z.array(ReceptionistVoiceSchema).min(1).max(20),
    default: [
      {
        key: 'warm',
        label: 'Warm',
        voices: {
          'en-US': { telnyx: 'Telnyx.Ultra.Clara' },
          'es-US': { telnyx: 'Polly.Lupe-Neural' },
        },
      },
      {
        key: 'calm',
        label: 'Calm',
        voices: {
          'en-US': { telnyx: 'Telnyx.Ultra.Asher' },
          'es-US': { telnyx: 'Polly.Pedro-Neural' },
        },
      },
    ],
    scope: 'global',
    // TASK-111 (ADR-175 §5): en-US is Telnyx's own Ultra voices, es-US Amazon
    // Polly Neural through TeXML — Telnyx publishes no native Spanish voice id.
    source:
      'Feature map §23 ("voice", Super Admin: "voice catalog") — ADR-133 working default, ADR-175 §5',
    description:
      'The voices a business may choose, and per language the provider’s own text-to-speech voice. A voice must speak every language the business chose.',
  }),
  define({
    key: 'receptionist.phrases',
    schema: ReceptionistPhrasesSchema,
    default: DEFAULT_RECEPTIONIST_PHRASES,
    scope: 'global',
    source: 'Feature map §23 ("custom greeting", "multiple languages") — ADR-133 (PRD §12 q893)',
    description:
      'The fixed sentences the receptionist speaks around the business’s greeting and the model’s replies, per language (`en` required; a language falls back to its subtag, then `en`).',
  }),
  define({
    key: 'receptionist.host_phrases',
    schema: HostPhrasesSchema,
    default: DEFAULT_HOST_PHRASES,
    scope: 'global',
    source:
      'Feature map §23 row 2 (Host mode: reservations, the waitlist, the wait, dietary questions, takeout) — ADR-134 (PRD §12 q893, q896)',
    description:
      'The sentences a restaurant’s Host skills answer a caller with — a booking made, moved or cancelled, a refusal, the waitlist, the wait, a dietary answer, an ordering link — per language (`en` required; a language falls back to its subtag, then `en`).',
  }),
  define({
    key: 'receptionist.call_limits',
    schema: ReceptionistCallLimitsSchema,
    default: DEFAULT_RECEPTIONIST_CALL_LIMITS,
    scope: 'global',
    source: 'ADR-133 working default (PRD §12 q892)',
    description:
      'How many exchanges and minutes one call may run, how many silences end it, how long the receptionist listens, and how long a transfer rings.',
  }),
  define({
    key: 'receptionist.spam',
    schema: ReceptionistSpamRulesSchema,
    default: DEFAULT_RECEPTIONIST_SPAM_RULES,
    scope: 'global',
    source: 'Feature map §23 ("spam filtering") — ADR-133 working default (PRD §12 q894)',
    description:
      'When a call is refused before anything is said: more than this many calls an hour from one number to one business, and optionally a withheld number. A business also blocks callers one by one.',
  }),
  define({
    key: 'receptionist.retention',
    schema: ReceptionistRetentionSchema,
    default: DEFAULT_RECEPTIONIST_RETENTION,
    scope: 'global',
    source:
      'Feature map §23 (Super Admin: "retention/security"); CLAUDE.md (PII) — ADR-133 working default (PRD §12 q895)',
    description:
      'Days a call recording is kept at the provider, and days its words — transcript, summary, turns, message, lead answers and the caller’s number — are kept before they are erased. The call stays as a count.',
  }),
  define({
    key: 'receptionist.retention_cron',
    schema: z
      .string()
      .min(9)
      .max(100)
      .regex(/^[\d*,/\s?-]+$/u, 'Expected a cron pattern'),
    default: '20 3 * * *',
    scope: 'global',
    source: 'ADR-133; mirrors reservation.sweep_cron',
    description: 'When the receptionist retention sweep runs (UTC cron).',
  }),
] as const;

export const CONFIG_KEYS = [
  ...reviewRecognitionKeys,
  ...verificationKeys,
  ...rpsKeys,
  ...rpsStandingsKeys,
  ...eventKeys,
  ...costShareKeys,
  ...rsvpKeys,
  ...datingKeys,
  ...walletKeys,
  ...giftKeys,
  ...settlementKeys,
  ...duesKeys,
  ...fundraisingKeys,
  ...brandingKeys,
  ...localeKeys,
  ...searchSettingsKeys,
  ...geoKeys,
  ...reviewKeys,
  ...qaKeys,
  ...collectionKeys,
  ...mediaKeys,
  ...uploadKeys,
  ...catalogLimitKeys,
  ...taxonomyKeys,
  ...commerceOperationsKeys,
  ...messagingKeys,
  ...chatExtrasKeys,
  ...socialKeys,
  ...throttleKeys,
  ...aiKeys,
  ...aiRuntimeKeys,
  ...moderationAndWeightKeys,
  ...trustKeys,
  ...billingKeys,
  ...taxKeys,
  ...platformOperationsKeys,
  ...notificationKeys,
  ...authKeys,
  ...securityKeys,
  ...mfaKeys,
  ...privacyKeys,
  ...entitlementKeys,
  ...profileKeys,
  ...businessKeys,
  ...productKeys,
  ...groupKeys,
  ...networkKeys,
  ...enterpriseKeys,
  ...communityKeys,
  ...feedKeys,
  ...adsKeys,
  ...servicesKeys,
  ...restaurantKeys,
  ...broadcastKeys,
  ...marketingKeys,
  ...forumKeys,
  ...callKeys,
  ...analyticsKeys,
  ...publicApiKeys,
  ...partnerBillingKeys,
  ...affiliateKeys,
  ...dataLicensingKeys,
  ...sdkKeys,
  ...integrationKeys,
  ...receptionistKeys,
  ...tournamentKeys,
] as const satisfies readonly ConfigKeyDefinition[];

export type ConfigKey = (typeof CONFIG_KEYS)[number]['key'];

/**
 * The value type of one key — the typed accessor, expressed once.
 *
 * `ConfigStore.get('rps.best_of')` is `Promise<number>` and
 * `get('costshare.pct_steps')` is `Promise<number[]>` without a line of code
 * per key, so the catalogue and the accessors can never drift apart. A key that
 * is not catalogued is a compile error at the call site rather than a runtime
 * `undefined`.
 */
export type ConfigValueOf<TKey extends ConfigKey> =
  Extract<(typeof CONFIG_KEYS)[number], { key: TKey }> extends ConfigKeyDefinition<infer TSchema>
    ? z.infer<TSchema>
    : never;

export const ConfigKeySchema = z.enum(
  CONFIG_KEYS.map((definition) => definition.key) as unknown as readonly [
    ConfigKey,
    ...ConfigKey[],
  ],
);

const byKey = new Map<string, ConfigKeyDefinition>(
  CONFIG_KEYS.map((definition) => [definition.key, definition]),
);

/** Look up a key's definition, or `undefined` if the key is not in the catalogue. */
export function configKey(key: string): ConfigKeyDefinition | undefined {
  return byKey.get(key);
}

/**
 * Validate a value read from the `config` table.
 *
 * Rows are administrator-supplied and arrive as JSON, so they are parsed like
 * any other untrusted boundary (CLAUDE.md: "Validate every boundary").
 */
export function parseConfigValue(key: string, value: unknown): z.ZodSafeParseResult<unknown> {
  const definition = byKey.get(key);
  if (definition === undefined) {
    return z.never().safeParse(value);
  }
  return definition.schema.safeParse(value);
}

/** Keys the config module must have an administrator value for before it can serve reads. */
export const CONFIG_KEYS_WITHOUT_DEFAULT: readonly string[] = CONFIG_KEYS.filter(
  (definition) => definition.default === undefined,
).map((definition) => definition.key);
