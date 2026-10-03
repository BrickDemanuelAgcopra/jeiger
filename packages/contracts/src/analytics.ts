/**
 * Analytics: the metric catalogue, the ingestion SDK and the read models'
 * arithmetic (`ANA-1`, `HOME-6`, `CS-9`, `MON-5`; feature map §34; P89 ·
 * TASK-089a).
 *
 * ## Two kinds of source, one fact table
 *
 * Every figure a dashboard draws is a **fact**: a metric, a subject (the
 * platform, a business, a group or a product), an optional dimension
 * (`source=search`, `region=GB`, `stream=ticket_fee`), a currency when it is
 * money, a UTC bucket and a value. Facts come from one of two places:
 *
 * - **`events`** — rolled up from Cassandra `analytics_events`. The metric key
 *   *is* the event type (`business.page_view`, `event_funnel.sent`), so the
 *   catalogue cannot name a stream metric nobody records. Rolled hourly, so a
 *   dashboard can show the hour of day.
 * - **a named source** — an owning module answers "what happened on this day"
 *   from its own tables through `AnalyticsSourceRegistry`. Recomputed from the
 *   truth every night, never incremented, so a rerun is harmless and a figure
 *   cannot drift from the rows it counts.
 *
 * ## `null` is "not measured", never zero
 *
 * A day whose source did not run (or failed) has no value, and the series says
 * `null` there. A total over a range where nothing was measured is `null`. A
 * ratio whose denominator is zero is `null`. The P85e rule: an unmeasured rate
 * rendered as `0` is the most misleading number a screen can show.
 *
 * ## What is not here
 *
 * Only metrics with a producer. Recommendation CTR, orders (`RST-3`), A/B
 * results (`FLAG-1`), competitor insights and multi-location roll-ups have no
 * producer yet and so no catalogue entry — a key nothing writes is a chart that
 * reads "nobody did this" (PRD §12 q713). Dues and donations got theirs at
 * TASK-103d, calls (`SOC-3`) at TASK-104c.
 */

import { z } from 'zod';

import { DATING_FUNNEL_ANALYTICS_PREFIX, DATING_FUNNEL_STEPS } from './dating-funnel.js';
import { REFERRAL_ANALYTICS_PREFIX, REFERRAL_STEPS } from './profile-recommendation.js';
import { EVENT_FUNNEL_STEPS } from './proposals.js';
import { CountryCodeSchema, CurrencyCodeSchema, IdSchema } from './primitives.js';

/* ------------------------------------------------------------ vocabulary */

/**
 * What a fact is about. `platform` facts carry no subject id. `network` is a
 * Pro Network (P100c · `NET-1`): its own figures, and the events and RSVPs of
 * the groups in it. `organization` is an enterprise organization (P101b ·
 * `ADS-3`, q713's multi-location roll-ups): every business figure of the
 * listings that were its locations that day, derived from their facts by
 * {@link withParentSubjectFacts} — never written by a source.
 */
export const ANALYTICS_SUBJECT_TYPES = [
  'platform',
  'business',
  'group',
  'product',
  'network',
  'organization',
] as const;
export type AnalyticsSubjectType = (typeof ANALYTICS_SUBJECT_TYPES)[number];

/** A fact's bucket width. Stream metrics are rolled per hour, then per day. */
export const ANALYTICS_GRAINS = ['hour', 'day'] as const;
export type AnalyticsGrain = (typeof ANALYTICS_GRAINS)[number];

/**
 * The one dimension a fact row may be sliced by. `''` (no dimension) is the
 * total and is stored beside the slices, so a total never has to be re-derived
 * from slices that may not cover every row (a row with no region still counts).
 */
export const ANALYTICS_DIMENSIONS = [
  'source',
  'region',
  'type',
  'stream',
  'plan',
  'surface',
  'category',
] as const;
export type AnalyticsDimension = (typeof ANALYTICS_DIMENSIONS)[number];

/** `minor` is currency minor units; `micros` millionths of a unit (AI cost, ADR-034 §7). */
export const ANALYTICS_UNITS = ['count', 'minor', 'micros', 'minutes'] as const;
export type AnalyticsUnit = (typeof ANALYTICS_UNITS)[number];

/** `sum` for flows (views, sign-ups); `last` for gauges (members, MRR, MAU). */
export const ANALYTICS_AGGREGATES = ['sum', 'last'] as const;
export type AnalyticsAggregate = (typeof ANALYTICS_AGGREGATES)[number];

/** Money is only ever summed within one currency. */
export function isMoneyUnit(unit: AnalyticsUnit): boolean {
  return unit === 'minor' || unit === 'micros';
}

/**
 * Where a surface says a visitor came from (§34 "traffic source").
 *
 * No document lists them; this is the smallest set in which every place a
 * JEIGER surface links to a business from has a name (PRD §12 q710). A client
 * never sends a referrer URL — a URL is a browsing history.
 */
export const TRAFFIC_SOURCES = [
  'search',
  'feed',
  'map',
  'ad',
  'share',
  'event',
  'profile',
  'direct',
  'other',
] as const;
export type TrafficSource = (typeof TRAFFIC_SOURCES)[number];
export const TrafficSourceSchema = z.enum(TRAFFIC_SOURCES);

/* ----------------------------------------------------- the ingestion SDK */

/**
 * The interactions a client may report — the ones no server witnesses.
 *
 * A page view, a click on a website, phone or directions link: the server
 * never sees these happen, so the only producer is the surface. Closed, because
 * an open list is a write path for arbitrary rows into the busiest table.
 * The entity type is implied by the event, never sent.
 */
export const CLIENT_ANALYTICS_EVENTS = {
  'business.page_view': { entityType: 'business' },
  'business.website_click': { entityType: 'business' },
  'business.call_click': { entityType: 'business' },
  'business.directions_click': { entityType: 'business' },
  'product.view': { entityType: 'product' },
} as const satisfies Record<string, { readonly entityType: AnalyticsSubjectType }>;
export type ClientAnalyticsEventType = keyof typeof CLIENT_ANALYTICS_EVENTS;
export const CLIENT_ANALYTICS_EVENT_TYPES = Object.keys(CLIENT_ANALYTICS_EVENTS) as [
  ClientAnalyticsEventType,
  ...ClientAnalyticsEventType[],
];

/** One batch at most — a beacon on page hide, not a bulk import. */
export const ANALYTICS_BATCH_MAX = 25;

export const ClientAnalyticsEventSchema = z.strictObject({
  type: z.enum(CLIENT_ANALYTICS_EVENT_TYPES),
  entityId: IdSchema,
  source: TrafficSourceSchema.optional(),
});
export type ClientAnalyticsEvent = z.infer<typeof ClientAnalyticsEventSchema>;

/**
 * `POST /analytics/events`. No timestamp, no region and no account: the server
 * stamps the time it received the batch and the country the edge placed the
 * request in, and records nobody (PRD §12 q67, q711).
 */
export const AnalyticsBatchSchema = z.strictObject({
  events: z.array(ClientAnalyticsEventSchema).min(1).max(ANALYTICS_BATCH_MAX),
});
export type AnalyticsBatch = z.infer<typeof AnalyticsBatchSchema>;

export const AnalyticsIngestResponseSchema = z.strictObject({
  accepted: z.int().min(0),
});
export type AnalyticsIngestResponse = z.infer<typeof AnalyticsIngestResponseSchema>;

/** Build a batch a client can send, dropping what the server would refuse. */
export function buildAnalyticsBatch(events: readonly unknown[]): AnalyticsBatch | null {
  const valid = events
    .map((event) => ClientAnalyticsEventSchema.safeParse(event))
    .flatMap((result) => (result.success ? [result.data] : []))
    .slice(0, ANALYTICS_BATCH_MAX);
  return valid.length === 0 ? null : { events: valid };
}

/* ------------------------------------------------------ the metric catalogue */

/** Who answers for a metric: the event stream, the active-user counter, or an owning module. */
export const ANALYTICS_SOURCES = [
  'events',
  'active_users',
  'identity',
  'business',
  'ads',
  'services',
  'restaurant',
  'receptionist',
  'social',
  'group',
  'event',
  'rsvp',
  'content',
  'commerce',
  'game',
  'trust',
  'ai',
  'dating',
] as const;
export type AnalyticsSourceName = (typeof ANALYTICS_SOURCES)[number];

export interface AnalyticsMetricDefinition {
  readonly key: string;
  readonly label: string;
  readonly unit: AnalyticsUnit;
  readonly aggregate: AnalyticsAggregate;
  readonly source: AnalyticsSourceName;
  readonly subjects: readonly AnalyticsSubjectType[];
  readonly dimensions: readonly AnalyticsDimension[];
}

type MetricInput = Omit<AnalyticsMetricDefinition, 'unit' | 'aggregate' | 'dimensions'> &
  Partial<Pick<AnalyticsMetricDefinition, 'unit' | 'aggregate' | 'dimensions'>>;

function metric(input: MetricInput): AnalyticsMetricDefinition {
  return { unit: 'count', aggregate: 'sum', dimensions: [], ...input };
}

const PLATFORM = ['platform'] as const;
/**
 * A business figure also counts for the organization the listing was a
 * location of that day (P101b). Every one is a flow summed over acts — none
 * counts distinct people — so the organization's figure is exactly the sum of
 * its locations' ({@link withParentSubjectFacts}).
 */
const PLATFORM_BUSINESS = ['platform', 'business', 'organization'] as const;
const PLATFORM_GROUP = ['platform', 'group'] as const;
/** A group's events and RSVPs also count for the Pro Network it is in (P100c). */
const PLATFORM_GROUP_NETWORK = ['platform', 'group', 'network'] as const;

const clientMetrics: readonly AnalyticsMetricDefinition[] = [
  metric({
    key: 'business.page_view',
    label: 'Page views',
    source: 'events',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['source', 'region'],
  }),
  metric({
    key: 'business.website_click',
    label: 'Website clicks',
    source: 'events',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['source', 'region'],
  }),
  metric({
    key: 'business.call_click',
    label: 'Calls',
    source: 'events',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['source', 'region'],
  }),
  metric({
    key: 'business.directions_click',
    label: 'Directions',
    source: 'events',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['source', 'region'],
  }),
  metric({
    key: 'product.view',
    label: 'Product views',
    source: 'events',
    subjects: ['platform', 'product'],
    dimensions: ['source', 'region'],
  }),
];

const streamMetrics: readonly AnalyticsMetricDefinition[] = [
  metric({
    key: 'search.query',
    label: 'Searches',
    source: 'events',
    subjects: PLATFORM,
    dimensions: ['region'],
  }),
  ...EVENT_FUNNEL_STEPS.map((step) =>
    metric({
      key: `event_funnel.${step}`,
      label: `Event funnel: ${step.replaceAll('_', ' ')}`,
      source: 'events',
      subjects: PLATFORM,
      dimensions: ['type'],
    }),
  ),
  ...DATING_FUNNEL_STEPS.map((step) =>
    metric({
      key: `${DATING_FUNNEL_ANALYTICS_PREFIX}${step}`,
      label: `Dating: ${step.replaceAll('_', ' ')}`,
      source: 'events',
      subjects: PLATFORM,
      dimensions: ['region'],
    }),
  ),
  ...REFERRAL_STEPS.map((step) =>
    metric({
      key: `${REFERRAL_ANALYTICS_PREFIX}${step}`,
      label: `Profile recommendations: ${step}`,
      source: 'events',
      subjects: PLATFORM,
    }),
  ),
];

const sourceMetrics: readonly AnalyticsMetricDefinition[] = [
  // Accounts (identity, and the active-user counter in analytics itself).
  metric({
    key: 'users.registered',
    label: 'New accounts',
    source: 'identity',
    subjects: PLATFORM,
    dimensions: ['region', 'type'],
  }),
  metric({
    key: 'users.total',
    label: 'Accounts',
    source: 'identity',
    subjects: PLATFORM,
    aggregate: 'last',
  }),
  metric({
    key: 'users.dau',
    label: 'Daily active',
    source: 'active_users',
    subjects: PLATFORM,
    aggregate: 'last',
  }),
  metric({
    key: 'users.wau',
    label: 'Weekly active',
    source: 'active_users',
    subjects: PLATFORM,
    aggregate: 'last',
  }),
  metric({
    key: 'users.mau',
    label: 'Monthly active',
    source: 'active_users',
    subjects: PLATFORM,
    aggregate: 'last',
  }),

  // Products (HOME-6): `product_stats_daily`, owned by `modules/business`.
  ...(
    [
      ['product.likes', 'Likes'],
      ['product.wishlists', 'Wishlists'],
      ['product.ratings', 'Ratings'],
      ['product.gifts', 'Gifts'],
      ['product.event_creates', 'Events created from a product'],
      ['product.shares', 'Shares'],
      ['product.visits', 'Visit clicks'],
    ] as const
  ).map(([key, label]) =>
    metric({
      key,
      label,
      source: 'business',
      subjects: ['platform', 'business', 'organization', 'product'],
      dimensions: ['category'],
    }),
  ),

  // Advertising (ADS-1): `ad_daily_stats`.
  ...(
    [
      ['ads.impressions', 'Ad impressions'],
      ['ads.clicks', 'Ad clicks'],
      ['ads.invalid_clicks', 'Invalid ad clicks'],
      ['ads.leads', 'Ad leads'],
      ['ads.conversions', 'Ad conversions'],
    ] as const
  ).map(([key, label]) =>
    metric({ key, label, source: 'ads', subjects: PLATFORM_BUSINESS, dimensions: ['type'] }),
  ),
  metric({
    key: 'ads.spend',
    label: 'Ad spend',
    unit: 'minor',
    source: 'ads',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['type'],
  }),

  // Request a Quote (RAQ-*): `service_leads`, `service_quotes`.
  metric({
    key: 'services.leads',
    label: 'Leads',
    source: 'services',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'services.quotes',
    label: 'Quotes sent',
    source: 'services',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'services.first_responses',
    label: 'Leads answered',
    source: 'services',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'services.response_minutes',
    label: 'Minutes to first response',
    unit: 'minutes',
    source: 'services',
    subjects: PLATFORM_BUSINESS,
  }),

  // Restaurants (RST-1): reservations, waitlist, venue bookings.
  metric({
    key: 'restaurant.reservations',
    label: 'Reservations',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['source'],
  }),
  metric({
    key: 'restaurant.covers',
    label: 'Covers booked',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'restaurant.waitlist_joins',
    label: 'Waitlist joins',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['source'],
  }),
  metric({
    key: 'restaurant.venue_bookings',
    label: 'Events booked as venue',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
  }),
  // The Guest Manager (RST-2, P97b): usage of the floor, and traffic attribution.
  metric({
    key: 'restaurant.link_reservations',
    label: 'Reservations by booking-link channel',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['source'],
  }),
  metric({
    key: 'restaurant.seatings',
    label: 'Parties seated',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['type'],
  }),
  metric({
    key: 'restaurant.seated_covers',
    label: 'Covers seated',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'restaurant.to_go_orders',
    label: 'To-go orders',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'restaurant.guest_texts',
    label: 'Guest texts',
    source: 'restaurant',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['type'],
  }),

  // The AI Receptionist / Host (AIP-1, P99a): calls by what they came to, and minutes.
  metric({
    key: 'receptionist.calls',
    label: 'Calls answered by the AI receptionist',
    source: 'receptionist',
    subjects: PLATFORM_BUSINESS,
    dimensions: ['type'],
  }),
  metric({
    key: 'receptionist.call_minutes',
    label: 'Receptionist call minutes',
    unit: 'minutes',
    source: 'receptionist',
    subjects: PLATFORM_BUSINESS,
  }),

  // Messaging (SOC-2, INB-1).
  metric({
    key: 'social.business_threads',
    label: 'New customer conversations',
    source: 'social',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'social.conversations',
    label: 'New conversations',
    source: 'social',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),

  /*
   * Voice and video calls (SOC-3, TASK-104c; q713's calls item). Platform only,
   * and never a person: a call belongs to two people, and §40's rule for calls is
   * outcomes and quality, "never a list of who called whom". Each counted on the
   * day of its own instant — placed on `started_at`, answered on `answered_at`,
   * ended and minutes on `ended_at` — so a call that spans midnight is never
   * counted twice for one act. `type` is the media on `placed`/`answered` and
   * the end reason on `ended`; `region` is the caller's country at start.
   */
  metric({
    key: 'calls.placed',
    label: 'Calls placed',
    source: 'social',
    subjects: PLATFORM,
    dimensions: ['type', 'region'],
  }),
  metric({
    key: 'calls.answered',
    label: 'Calls answered',
    source: 'social',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),
  metric({
    key: 'calls.ended',
    label: 'Calls ended',
    source: 'social',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),
  metric({
    key: 'calls.minutes',
    label: 'Call minutes',
    unit: 'minutes',
    source: 'social',
    subjects: PLATFORM,
  }),

  // Groups (GRP-*).
  metric({ key: 'groups.created', label: 'Groups created', source: 'group', subjects: PLATFORM }),
  metric({
    key: 'group.members_joined',
    label: 'Members joined',
    source: 'group',
    subjects: PLATFORM_GROUP,
  }),
  metric({
    key: 'group.members_left',
    label: 'Members left',
    source: 'group',
    subjects: PLATFORM_GROUP,
  }),
  metric({
    key: 'group.members',
    label: 'Members',
    source: 'group',
    subjects: ['group'],
    aggregate: 'last',
  }),

  // Pro Networks (NET-1, P100c). A person in two of a network's groups is one
  // member of the network: these are counted over people, never summed from
  // the groups' figures.
  metric({
    key: 'network.groups',
    label: 'Groups',
    source: 'group',
    subjects: ['network'],
    aggregate: 'last',
  }),
  metric({
    key: 'network.members',
    label: 'Members',
    source: 'group',
    subjects: ['network'],
    aggregate: 'last',
  }),
  metric({
    key: 'network.members_joined',
    label: 'New members',
    source: 'group',
    subjects: ['network'],
  }),
  metric({
    key: 'network.members_left',
    label: 'Members lost',
    source: 'group',
    subjects: ['network'],
  }),

  // Events (EVT-*).
  metric({
    key: 'events.created',
    label: 'Events created',
    source: 'event',
    subjects: PLATFORM_GROUP_NETWORK,
    dimensions: ['type'],
  }),
  metric({
    key: 'events.published',
    label: 'Events published',
    source: 'event',
    subjects: PLATFORM_GROUP_NETWORK,
    dimensions: ['type'],
  }),
  metric({
    key: 'events.cancelled',
    label: 'Events cancelled',
    source: 'event',
    subjects: PLATFORM_GROUP_NETWORK,
    dimensions: ['type'],
  }),

  // RSVPs, attendance and tickets (RSVP-*).
  metric({ key: 'rsvp.going', label: 'RSVPs', source: 'rsvp', subjects: PLATFORM_GROUP_NETWORK }),
  metric({
    key: 'rsvp.check_ins',
    label: 'Checked in',
    source: 'rsvp',
    subjects: PLATFORM_GROUP_NETWORK,
  }),
  metric({
    key: 'rsvp.no_shows',
    label: 'No-shows',
    source: 'rsvp',
    subjects: PLATFORM_GROUP_NETWORK,
  }),
  metric({
    key: 'rsvp.waitlist_joins',
    label: 'Waitlist joins',
    source: 'rsvp',
    subjects: PLATFORM_GROUP_NETWORK,
  }),
  metric({ key: 'tickets.sold', label: 'Tickets sold', source: 'rsvp', subjects: PLATFORM_GROUP }),
  metric({
    key: 'tickets.revenue',
    label: 'Ticket sales',
    unit: 'minor',
    source: 'rsvp',
    subjects: PLATFORM_GROUP,
  }),
  /*
   * Membership dues and fundraising (`RSVP-5`; TASK-103d, closing q713's dues
   * item). Money is the organizer's — a period's or a gift's face value, never
   * the `dues_fee`/`donation_fee` on top — counted on the day it was paid and
   * still counted if it was refunded later, `tickets.revenue`'s rule. A failed
   * payment is a period that fell `past_due`, counted once however many
   * retries follow; a lapse is the end of those retries (q1024).
   */
  metric({
    key: 'dues.paid',
    label: 'Dues payments',
    source: 'rsvp',
    subjects: PLATFORM_GROUP,
  }),
  metric({
    key: 'dues.collected',
    label: 'Dues collected',
    unit: 'minor',
    source: 'rsvp',
    subjects: PLATFORM_GROUP,
  }),
  metric({
    key: 'dues.failed',
    label: 'Dues payments failed',
    source: 'rsvp',
    subjects: PLATFORM_GROUP,
  }),
  metric({ key: 'dues.lapsed', label: 'Dues lapsed', source: 'rsvp', subjects: PLATFORM_GROUP }),
  metric({ key: 'donations.paid', label: 'Donations', source: 'rsvp', subjects: PLATFORM_GROUP }),
  metric({
    key: 'donations.raised',
    label: 'Raised',
    unit: 'minor',
    source: 'rsvp',
    subjects: PLATFORM_GROUP,
  }),

  // Reviews (REV-*).
  metric({
    key: 'reviews.created',
    label: 'Reviews',
    source: 'content',
    subjects: ['platform', 'business', 'organization', 'group'],
    dimensions: ['type'],
  }),

  // Money (MON-5): the `transactions` ledger, gifts, subscriptions, consumables.
  ...(
    [
      ['revenue.gross', 'Gross volume'],
      ['revenue.net', 'Platform revenue'],
      ['revenue.refunded', 'Refunded'],
    ] as const
  ).map(([key, label]) =>
    metric({
      key,
      label,
      unit: 'minor',
      source: 'commerce',
      subjects: PLATFORM,
      dimensions: ['stream', 'region', 'plan', 'surface'],
    }),
  ),
  metric({
    key: 'gifts.sold',
    label: 'Gifts sold',
    source: 'commerce',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'gifts.gmv',
    label: 'Gift GMV',
    unit: 'minor',
    source: 'commerce',
    subjects: PLATFORM_BUSINESS,
  }),
  metric({
    key: 'subscriptions.mrr',
    label: 'MRR',
    unit: 'minor',
    aggregate: 'last',
    source: 'commerce',
    subjects: PLATFORM,
    dimensions: ['plan'],
  }),
  metric({
    key: 'subscriptions.active',
    label: 'Active subscriptions',
    aggregate: 'last',
    source: 'commerce',
    subjects: PLATFORM,
    dimensions: ['plan'],
  }),
  metric({
    key: 'subscriptions.started',
    label: 'Subscriptions started',
    source: 'commerce',
    subjects: PLATFORM,
    dimensions: ['plan'],
  }),
  metric({
    key: 'subscriptions.cancelled',
    label: 'Subscriptions cancelled',
    source: 'commerce',
    subjects: PLATFORM,
    dimensions: ['plan'],
  }),
  metric({
    key: 'consumables.purchased',
    label: 'Consumables bought',
    source: 'commerce',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),

  // RPS (RPS-*).
  metric({ key: 'rps.games_created', label: 'RPS games', source: 'game', subjects: PLATFORM }),
  metric({
    key: 'rps.games_decided',
    label: 'RPS games decided',
    source: 'game',
    subjects: PLATFORM,
  }),
  metric({ key: 'rps.forfeits', label: 'RPS forfeits', source: 'game', subjects: PLATFORM }),
  metric({
    key: 'rps.fallbacks',
    label: 'RPS 50/50 fallbacks',
    source: 'game',
    subjects: PLATFORM,
  }),

  // Trust & Safety (TNS-*).
  metric({
    key: 'trust.cases_opened',
    label: 'Cases opened',
    source: 'trust',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),
  metric({
    key: 'trust.cases_resolved',
    label: 'Cases resolved',
    source: 'trust',
    subjects: PLATFORM,
  }),
  metric({
    key: 'trust.detections',
    label: 'Detections',
    source: 'trust',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),

  // AI (AI-1): `ai_usage_daily`.
  metric({
    key: 'ai.calls',
    label: 'AI calls',
    source: 'ai',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),
  metric({
    key: 'ai.failures',
    label: 'AI failures',
    source: 'ai',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),
  metric({
    key: 'ai.cost',
    label: 'AI cost',
    unit: 'micros',
    source: 'ai',
    subjects: PLATFORM,
    dimensions: ['type'],
  }),

  // Dating (§34 "Spotlights"; the rest of the funnel is the stream).
  metric({ key: 'dating.spotlights', label: 'Spotlights', source: 'dating', subjects: PLATFORM }),
];

export const ANALYTICS_METRICS: readonly AnalyticsMetricDefinition[] = [
  ...clientMetrics,
  ...streamMetrics,
  ...sourceMetrics,
];

const METRICS_BY_KEY: ReadonlyMap<string, AnalyticsMetricDefinition> = new Map(
  ANALYTICS_METRICS.map((definition) => [definition.key, definition]),
);

export function analyticsMetric(key: string): AnalyticsMetricDefinition | undefined {
  return METRICS_BY_KEY.get(key);
}

export const ANALYTICS_METRIC_KEYS = ANALYTICS_METRICS.map((definition) => definition.key);

/** The metrics one source answers for — what its run row vouches for. */
export function metricsOfSource(source: AnalyticsSourceName): readonly AnalyticsMetricDefinition[] {
  return ANALYTICS_METRICS.filter((definition) => definition.source === source);
}

/** The event types the hourly rollup reads: every stream metric, one partition each per hour. */
export const ANALYTICS_STREAM_EVENT_TYPES: readonly string[] = metricsOfSource('events').map(
  (definition) => definition.key,
);

/* ------------------------------------------------------------------ ratios */

export interface AnalyticsRatioDefinition {
  readonly key: string;
  readonly label: string;
  readonly numerator: string;
  /** Summed. Empty means the numerator is only scaled (ARR = MRR × 12). */
  readonly denominator: readonly string[];
  readonly scale?: number;
}

/** Figures a screen divides — computed once, here, so no two screens divide differently. */
export const ANALYTICS_RATIOS: readonly AnalyticsRatioDefinition[] = [
  {
    key: 'ads.ctr',
    label: 'Click-through rate',
    numerator: 'ads.clicks',
    denominator: ['ads.impressions'],
  },
  { key: 'ads.cpc', label: 'Cost per click', numerator: 'ads.spend', denominator: ['ads.clicks'] },
  {
    key: 'services.response_rate',
    label: 'Response rate',
    numerator: 'services.first_responses',
    denominator: ['services.leads'],
  },
  {
    key: 'services.avg_response_minutes',
    label: 'Average response time (minutes)',
    numerator: 'services.response_minutes',
    denominator: ['services.first_responses'],
  },
  {
    key: 'rsvp.no_show_rate',
    label: 'No-show rate',
    numerator: 'rsvp.no_shows',
    denominator: ['rsvp.check_ins', 'rsvp.no_shows'],
  },
  {
    key: 'event_funnel.acceptance_rate',
    label: 'Acceptance rate',
    numerator: 'event_funnel.accepted',
    denominator: ['event_funnel.sent'],
  },
  {
    key: 'event_funnel.confirmation_rate',
    label: 'Sent → confirmed',
    numerator: 'event_funnel.confirmed',
    denominator: ['event_funnel.sent'],
  },
  {
    key: 'event_funnel.counter_proposal_rate',
    label: 'Counter-proposal rate',
    numerator: 'event_funnel.counter_proposed',
    denominator: ['event_funnel.sent'],
  },
  {
    key: 'rps.forfeit_rate',
    label: 'Forfeit rate',
    numerator: 'rps.forfeits',
    denominator: ['rps.games_decided'],
  },
  {
    key: 'dating.match_rate',
    label: 'Likes → matches',
    numerator: 'dating_funnel.matched',
    denominator: ['dating_funnel.liked'],
  },
  {
    key: 'subscriptions.arr',
    label: 'ARR',
    numerator: 'subscriptions.mrr',
    denominator: [],
    scale: 12,
  },
  {
    key: 'subscriptions.arpu',
    label: 'MRR per monthly active account',
    numerator: 'subscriptions.mrr',
    denominator: ['users.mau'],
  },
  {
    key: 'subscriptions.churn_rate',
    label: 'Cancelled ÷ active at the end of the range',
    numerator: 'subscriptions.cancelled',
    denominator: ['subscriptions.active'],
  },
  {
    key: 'revenue.take_rate',
    label: 'Take rate',
    numerator: 'revenue.net',
    denominator: ['revenue.gross'],
  },
];

/* -------------------------------------------------------------- dashboards */

export interface AnalyticsBreakdownDefinition {
  readonly metric: string;
  readonly dimension: AnalyticsDimension;
}

export interface AnalyticsDashboardDefinition {
  readonly subjectType: AnalyticsSubjectType;
  readonly metrics: readonly string[];
  readonly ratios: readonly string[];
  readonly breakdowns: readonly AnalyticsBreakdownDefinition[];
  /** Stream metrics whose hour-of-day histogram is drawn. */
  readonly hourOfDay: readonly string[];
}

const BUSINESS_METRICS = [
  'business.page_view',
  'business.website_click',
  'business.call_click',
  'business.directions_click',
  'ads.impressions',
  'ads.clicks',
  'ads.invalid_clicks',
  'ads.spend',
  'ads.leads',
  'ads.conversions',
  'services.leads',
  'services.quotes',
  'services.first_responses',
  'services.response_minutes',
  'restaurant.reservations',
  'restaurant.covers',
  'restaurant.waitlist_joins',
  'restaurant.venue_bookings',
  'restaurant.link_reservations',
  'restaurant.seatings',
  'restaurant.seated_covers',
  'restaurant.to_go_orders',
  'restaurant.guest_texts',
  'receptionist.calls',
  'receptionist.call_minutes',
  'social.business_threads',
  'reviews.created',
  'product.likes',
  'product.wishlists',
  'product.ratings',
  'product.gifts',
  'product.event_creates',
  'product.shares',
  'product.visits',
  'gifts.sold',
  'gifts.gmv',
] as const;

const BUSINESS_RATIOS = [
  'ads.ctr',
  'ads.cpc',
  'services.response_rate',
  'services.avg_response_minutes',
] as const;

const BUSINESS_BREAKDOWNS: readonly AnalyticsBreakdownDefinition[] = [
  { metric: 'business.page_view', dimension: 'source' },
  { metric: 'restaurant.reservations', dimension: 'source' },
  { metric: 'restaurant.waitlist_joins', dimension: 'source' },
  { metric: 'restaurant.link_reservations', dimension: 'source' },
  { metric: 'restaurant.seatings', dimension: 'type' },
  { metric: 'restaurant.guest_texts', dimension: 'type' },
  { metric: 'receptionist.calls', dimension: 'type' },
  { metric: 'ads.clicks', dimension: 'type' },
];

const BUSINESS_HOURS = [
  'business.page_view',
  'business.website_click',
  'business.call_click',
  'business.directions_click',
] as const;

const ORGANIZER_METRICS = [
  'group.members',
  'group.members_joined',
  'group.members_left',
  'events.created',
  'events.published',
  'events.cancelled',
  'rsvp.going',
  'rsvp.check_ins',
  'rsvp.no_shows',
  'rsvp.waitlist_joins',
  'tickets.sold',
  'tickets.revenue',
  'dues.paid',
  'dues.collected',
  'dues.failed',
  'dues.lapsed',
  'donations.paid',
  'donations.raised',
  'reviews.created',
] as const;

/** §27's "member analytics" for a Pro Network: members, growth, events, RSVPs (P100c). */
const NETWORK_METRICS = [
  'network.groups',
  'network.members',
  'network.members_joined',
  'network.members_left',
  'events.created',
  'events.published',
  'events.cancelled',
  'rsvp.going',
  'rsvp.check_ins',
  'rsvp.no_shows',
  'rsvp.waitlist_joins',
] as const;

const EVENT_FUNNEL_KEYS = EVENT_FUNNEL_STEPS.map((step) => `event_funnel.${step}`);
const DATING_FUNNEL_KEYS = DATING_FUNNEL_STEPS.map(
  (step) => `${DATING_FUNNEL_ANALYTICS_PREFIX}${step}`,
);
const PRODUCT_KEYS = [
  'product.view',
  'product.likes',
  'product.wishlists',
  'product.ratings',
  'product.gifts',
  'product.event_creates',
  'product.shares',
  'product.visits',
] as const;

/**
 * The read models. `business` and `organizer` are the dashboards a business
 * and a group see about themselves; the rest are §40's Analytics section, where
 * `admin-business` and `admin-organizer` read the same metrics platform-wide
 * (or for one subject, when the console names one) — so every metric on those
 * two must answer for both.
 */
export const ANALYTICS_DASHBOARDS = {
  business: {
    subjectType: 'business',
    metrics: BUSINESS_METRICS,
    ratios: BUSINESS_RATIOS,
    breakdowns: BUSINESS_BREAKDOWNS,
    hourOfDay: BUSINESS_HOURS,
  },
  /**
   * §27 row 1's "multi-location analytics" (P101b): the business dashboard for
   * an enterprise organization — every location's figures summed, each day
   * counting the listings that were its locations that day.
   */
  organization: {
    subjectType: 'organization',
    metrics: BUSINESS_METRICS,
    ratios: BUSINESS_RATIOS,
    breakdowns: BUSINESS_BREAKDOWNS,
    hourOfDay: BUSINESS_HOURS,
  },
  organizer: {
    subjectType: 'group',
    metrics: ORGANIZER_METRICS,
    ratios: ['rsvp.no_show_rate'],
    breakdowns: [],
    hourOfDay: [],
  },
  network: {
    subjectType: 'network',
    metrics: NETWORK_METRICS,
    ratios: ['rsvp.no_show_rate'],
    breakdowns: [{ metric: 'events.created', dimension: 'type' }],
    hourOfDay: [],
  },
  platform: {
    subjectType: 'platform',
    metrics: [
      'users.total',
      'users.registered',
      'users.dau',
      'users.wau',
      'users.mau',
      'groups.created',
      'events.created',
      'rsvp.going',
      'rsvp.check_ins',
      'reviews.created',
      'search.query',
      'services.leads',
      'restaurant.reservations',
      'social.conversations',
      'calls.placed',
      'calls.answered',
      'calls.ended',
      'calls.minutes',
      'ads.impressions',
      'ads.clicks',
      'ads.spend',
      'subscriptions.active',
      'subscriptions.mrr',
      'consumables.purchased',
      'ai.calls',
      'ai.cost',
      'trust.cases_opened',
      'trust.detections',
      'revenue.net',
    ],
    ratios: ['ads.ctr', 'subscriptions.arr'],
    breakdowns: [
      { metric: 'users.registered', dimension: 'type' },
      { metric: 'social.conversations', dimension: 'type' },
      { metric: 'calls.ended', dimension: 'type' },
      { metric: 'calls.placed', dimension: 'region' },
      { metric: 'trust.cases_opened', dimension: 'type' },
      { metric: 'ai.cost', dimension: 'type' },
    ],
    hourOfDay: ['search.query'],
  },
  consumer: {
    subjectType: 'platform',
    metrics: [
      'users.registered',
      'users.dau',
      'users.wau',
      'users.mau',
      'search.query',
      'product.view',
      'product.likes',
      'product.wishlists',
      'rsvp.going',
      'reviews.created',
      'social.conversations',
      ...REFERRAL_STEPS.map((step) => `${REFERRAL_ANALYTICS_PREFIX}${step}`),
    ],
    ratios: [],
    breakdowns: [{ metric: 'reviews.created', dimension: 'type' }],
    hourOfDay: ['search.query', 'product.view'],
  },
  'admin-business': {
    subjectType: 'business',
    metrics: BUSINESS_METRICS,
    ratios: BUSINESS_RATIOS,
    breakdowns: BUSINESS_BREAKDOWNS,
    hourOfDay: BUSINESS_HOURS,
  },
  'admin-organizer': {
    subjectType: 'group',
    metrics: ORGANIZER_METRICS.filter((key) => key !== 'group.members'),
    ratios: ['rsvp.no_show_rate'],
    breakdowns: [{ metric: 'events.created', dimension: 'type' }],
    hourOfDay: [],
  },
  dating: {
    subjectType: 'platform',
    metrics: [...DATING_FUNNEL_KEYS, 'dating.spotlights'],
    ratios: ['dating.match_rate'],
    breakdowns: [{ metric: 'dating_funnel.matched', dimension: 'region' }],
    hourOfDay: ['dating_funnel.liked', 'dating_funnel.matched'],
  },
  'events-rps': {
    subjectType: 'platform',
    metrics: [
      ...EVENT_FUNNEL_KEYS,
      'events.created',
      'rps.games_created',
      'rps.games_decided',
      'rps.forfeits',
      'rps.fallbacks',
      'revenue.net',
    ],
    ratios: [
      'event_funnel.acceptance_rate',
      'event_funnel.confirmation_rate',
      'event_funnel.counter_proposal_rate',
      'rps.forfeit_rate',
    ],
    breakdowns: [
      { metric: 'event_funnel.created', dimension: 'type' },
      { metric: 'events.created', dimension: 'type' },
      { metric: 'revenue.net', dimension: 'stream' },
    ],
    hourOfDay: [],
  },
  revenue: {
    subjectType: 'platform',
    metrics: [
      'revenue.gross',
      'revenue.net',
      'revenue.refunded',
      'gifts.sold',
      'gifts.gmv',
      'tickets.revenue',
      'ads.spend',
      'subscriptions.mrr',
      'subscriptions.active',
      'subscriptions.started',
      'subscriptions.cancelled',
      'consumables.purchased',
      'users.mau',
    ],
    ratios: [
      'subscriptions.arr',
      'subscriptions.arpu',
      'subscriptions.churn_rate',
      'revenue.take_rate',
    ],
    breakdowns: [
      { metric: 'revenue.net', dimension: 'stream' },
      { metric: 'revenue.net', dimension: 'region' },
      { metric: 'revenue.net', dimension: 'plan' },
      { metric: 'revenue.net', dimension: 'surface' },
      { metric: 'revenue.gross', dimension: 'stream' },
      { metric: 'subscriptions.mrr', dimension: 'plan' },
    ],
    hourOfDay: [],
  },
  geographic: {
    subjectType: 'platform',
    metrics: [
      'users.registered',
      'business.page_view',
      'search.query',
      'dating_funnel.matched',
      'revenue.net',
    ],
    ratios: [],
    breakdowns: [
      { metric: 'users.registered', dimension: 'region' },
      { metric: 'business.page_view', dimension: 'region' },
      { metric: 'search.query', dimension: 'region' },
      { metric: 'dating_funnel.matched', dimension: 'region' },
      { metric: 'revenue.net', dimension: 'region' },
    ],
    hourOfDay: [],
  },
  masonry: {
    subjectType: 'platform',
    metrics: PRODUCT_KEYS,
    ratios: [],
    breakdowns: [
      { metric: 'product.likes', dimension: 'category' },
      { metric: 'product.wishlists', dimension: 'category' },
      { metric: 'product.gifts', dimension: 'category' },
      { metric: 'product.view', dimension: 'region' },
    ],
    hourOfDay: ['product.view'],
  },
} as const satisfies Record<string, AnalyticsDashboardDefinition>;

export type AnalyticsDashboardName = keyof typeof ANALYTICS_DASHBOARDS;
export const ANALYTICS_DASHBOARD_NAMES = Object.keys(ANALYTICS_DASHBOARDS) as [
  AnalyticsDashboardName,
  ...AnalyticsDashboardName[],
];
/** §40's dashboards: everything but the four a subject reads about itself. */
export const ADMIN_ANALYTICS_DASHBOARDS = ANALYTICS_DASHBOARD_NAMES.filter(
  (name) =>
    name !== 'business' && name !== 'organizer' && name !== 'network' && name !== 'organization',
);
export const AnalyticsDashboardNameSchema = z.enum(ANALYTICS_DASHBOARD_NAMES);

export function analyticsDashboard(name: AnalyticsDashboardName): AnalyticsDashboardDefinition {
  return ANALYTICS_DASHBOARDS[name];
}

/* ----------------------------------------------------------------- dates */

const DAY_MS = 86_400_000;
export const IsoDateSchema = z.iso.date();

/** The UTC calendar day of an instant, `YYYY-MM-DD`. */
export function utcDayOf(instant: Date): string {
  return instant.toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, both included. Empty when `to` is before `from`. */
export function analyticsDaysBetween(from: string, to: string): string[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const days: string[] = [];
  for (let at = start; at <= end; at += DAY_MS) days.push(utcDayOf(new Date(at)));
  return days;
}

/** The `n` days ending with `day` — the window a WAU (7) or MAU (30) counts over. */
export function trailingDays(day: string, n: number): string[] {
  const end = Date.parse(`${day}T00:00:00Z`);
  return Array.from({ length: n }, (_, index) =>
    utcDayOf(new Date(end - (n - 1 - index) * DAY_MS)),
  );
}

/* ------------------------------------------------ the stream rollup (pure) */

/** One `analytics_events` row as the rollup reads it. */
export interface AnalyticsEventRow {
  readonly eventType: string;
  readonly entityType: string | null;
  readonly entityId: string | null;
  readonly region: string | null;
  readonly properties: Readonly<Record<string, string>> | null;
}

/** A fact before it has a bucket: what a rollup or a source produces. */
export interface AnalyticsFactDraft {
  readonly metric: string;
  readonly subjectType: AnalyticsSubjectType;
  readonly subjectId: string | null;
  /** `''` for the total. */
  readonly dimKey: AnalyticsDimension | '';
  readonly dimValue: string;
  /** `''` for a count. */
  readonly currency: string;
  readonly value: number;
}

function dimensionValue(row: AnalyticsEventRow, dimension: AnalyticsDimension): string | null {
  switch (dimension) {
    case 'region': {
      return row.region;
    }
    case 'source': {
      const source = row.properties?.['source'];
      if (source === undefined) return null;
      return (TRAFFIC_SOURCES as readonly string[]).includes(source) ? source : 'other';
    }
    case 'type': {
      return row.properties?.['eventType'] ?? null;
    }
    default: {
      return null;
    }
  }
}

const factKey = (fact: Omit<AnalyticsFactDraft, 'value'>): string =>
  [
    fact.metric,
    fact.subjectType,
    fact.subjectId ?? '',
    fact.dimKey,
    fact.dimValue,
    fact.currency,
  ].join('\u0000');

/**
 * Count one hour of stream rows into facts.
 *
 * Every row counts once towards the platform total, once towards its entity
 * when the metric has that subject, and once per dimension it has a value for.
 * A row whose entity type is not the metric's (a funnel row's `event`, which
 * no dashboard is about) counts only on the platform. An unknown event type
 * counts nowhere — the catalogue decides what a chart is.
 */
export function rollupEventRows(rows: readonly AnalyticsEventRow[]): AnalyticsFactDraft[] {
  const counts = new Map<string, AnalyticsFactDraft>();
  const add = (fact: Omit<AnalyticsFactDraft, 'value'>): void => {
    const key = factKey(fact);
    const existing = counts.get(key);
    counts.set(key, { ...fact, value: (existing?.value ?? 0) + 1 });
  };

  for (const row of rows) {
    const definition = METRICS_BY_KEY.get(row.eventType);
    if (definition?.source !== 'events') continue;

    const subjects: { type: AnalyticsSubjectType; id: string | null }[] = [];
    if (definition.subjects.includes('platform')) subjects.push({ type: 'platform', id: null });
    const entityType = row.entityType as AnalyticsSubjectType | null;
    if (
      entityType !== null &&
      entityType !== 'platform' &&
      row.entityId !== null &&
      definition.subjects.includes(entityType)
    ) {
      subjects.push({ type: entityType, id: row.entityId });
    }

    for (const subject of subjects) {
      const base = {
        metric: definition.key,
        subjectType: subject.type,
        subjectId: subject.id,
        currency: '',
      };
      add({ ...base, dimKey: '', dimValue: '' });
      for (const dimension of definition.dimensions) {
        const value = dimensionValue(row, dimension);
        if (value !== null && value !== '') add({ ...base, dimKey: dimension, dimValue: value });
      }
    }
  }
  return [...counts.values()];
}

/**
 * Sum facts of a finer grain into one coarser bucket (24 hours into a day).
 *
 * Sums every metric, because every stream metric is a flow — a gauge is never
 * rolled from the stream.
 */
export function sumFacts(facts: readonly AnalyticsFactDraft[]): AnalyticsFactDraft[] {
  const sums = new Map<string, AnalyticsFactDraft>();
  for (const fact of facts) {
    const key = factKey(fact);
    const existing = sums.get(key);
    sums.set(key, { ...fact, value: (existing?.value ?? 0) + fact.value });
  }
  return [...sums.values()];
}

/**
 * Derived subjects: a child subject's facts copied to the parent it belonged
 * to in the fact's bucket, then summed (P101b · `ADS-3`; ADR-142 §3).
 *
 * Today one pair: a `business` fact to the `organization` the listing was a
 * location of. Only a metric that **lists the parent among its subjects** is
 * copied, and every such metric is a flow over acts, so the parent's figure
 * is the sum of its children's by construction — what ADR-137 refused for a
 * network (people in two groups) does not arise: an act happens at one
 * listing, and a listing is a location of one organization at a time (q957).
 * A child with no parent that bucket adds nothing. The input facts are
 * returned unchanged, followed by the derived ones.
 */
export function withParentSubjectFacts(
  facts: readonly AnalyticsFactDraft[],
  organizationOf: ReadonlyMap<string, string>,
): AnalyticsFactDraft[] {
  if (organizationOf.size === 0) return [...facts];
  const derived: AnalyticsFactDraft[] = [];
  for (const fact of facts) {
    if (fact.subjectType !== 'business' || fact.subjectId === null) continue;
    const parent = organizationOf.get(fact.subjectId);
    if (parent === undefined) continue;
    if (METRICS_BY_KEY.get(fact.metric)?.subjects.includes('organization') !== true) continue;
    derived.push({ ...fact, subjectType: 'organization', subjectId: parent });
  }
  return [...facts, ...sumFacts(derived)];
}

/**
 * One row of a source's grouped query, at its finest grain: the ids of every
 * subject it belongs to, the value of every dimension it has, a currency when
 * it is money, and the count or amount.
 */
export interface AnalyticsSourceRow {
  readonly subjects?: Partial<Record<Exclude<AnalyticsSubjectType, 'platform'>, string | null>>;
  readonly dims?: Partial<Record<AnalyticsDimension, string | null>>;
  readonly currency?: string | null;
  readonly value: number | string | bigint;
}

/**
 * A source's grouped rows, fanned out to every fact the catalogue gives the
 * metric: the platform total, each subject's total, and each of those sliced by
 * every dimension the row carries a value for.
 *
 * This is what lets a contributor be one `GROUP BY` at the finest grain rather
 * than a query per subject and per slice — and what keeps every contributor's
 * platform total equal to the sum of its subjects' by construction. Rows with a
 * zero value add nothing; a subject whose id is null is left out (a platform
 * total still counts it).
 */
export function analyticsFactsOf(
  metricKey: string,
  rows: readonly AnalyticsSourceRow[],
): AnalyticsFactDraft[] {
  const definition = METRICS_BY_KEY.get(metricKey);
  if (definition === undefined) throw new Error(`"${metricKey}" is not a catalogued metric.`);
  const money = isMoneyUnit(definition.unit);

  const drafts: AnalyticsFactDraft[] = [];
  for (const row of rows) {
    const value = Number(row.value);
    if (!Number.isFinite(value) || value === 0) continue;
    const currency = money ? (row.currency ?? '') : '';
    if (money && currency === '') continue;

    for (const subjectType of definition.subjects) {
      const subjectId = subjectType === 'platform' ? null : (row.subjects?.[subjectType] ?? null);
      if (subjectType !== 'platform' && subjectId === null) continue;
      const base = { metric: definition.key, subjectType, subjectId, currency };
      drafts.push({ ...base, dimKey: '', dimValue: '', value });
      for (const dimension of definition.dimensions) {
        const dimValue = row.dims?.[dimension];
        if (dimValue !== null && dimValue !== undefined && dimValue !== '') {
          drafts.push({ ...base, dimKey: dimension, dimValue, value });
        }
      }
    }
  }
  return sumFacts(drafts);
}

/* ------------------------------------------------ the read models (pure) */

/** A stored day value for one metric and currency (dimension total rows only). */
export interface AnalyticsDayValue {
  readonly date: string;
  readonly currency: string;
  readonly value: number;
}

export const AnalyticsPointSchema = z.strictObject({
  date: IsoDateSchema,
  value: z.number().nullable(),
});
export type AnalyticsPoint = z.infer<typeof AnalyticsPointSchema>;

export const AnalyticsMetricSeriesSchema = z.strictObject({
  metric: z.string().min(1),
  label: z.string().min(1),
  unit: z.enum(ANALYTICS_UNITS),
  aggregate: z.enum(ANALYTICS_AGGREGATES),
  /** Money only; one entry per currency, and `null` when nothing was charged in any. */
  currency: CurrencyCodeSchema.nullable(),
  total: z.number().nullable(),
  series: z.array(AnalyticsPointSchema),
});
export type AnalyticsMetricSeries = z.infer<typeof AnalyticsMetricSeriesSchema>;

/**
 * One metric over a range, per currency.
 *
 * `measured` is the set of days whose source ran; every other day is `null`.
 * A measured day with no stored row is a real zero. `total` sums the measured
 * days (`sum`) or takes the last measured day's value (`last`), and is `null`
 * when no day in the range was measured.
 */
export function summariseMetric(input: {
  readonly definition: AnalyticsMetricDefinition;
  readonly days: readonly string[];
  readonly measured: ReadonlySet<string>;
  readonly values: readonly AnalyticsDayValue[];
}): AnalyticsMetricSeries[] {
  const { definition, days, measured, values } = input;
  const money = isMoneyUnit(definition.unit);
  const currencies = money
    ? [...new Set(values.map((value) => value.currency).filter((code) => code !== ''))].toSorted()
    : [''];
  const perCurrency = currencies.length === 0 ? [''] : currencies;

  return perCurrency.map((currency) => {
    const byDay = new Map<string, number>();
    for (const value of values) {
      if (value.currency !== currency) continue;
      byDay.set(value.date, (byDay.get(value.date) ?? 0) + value.value);
    }
    const series = days.map((date) => ({
      date,
      value: measured.has(date) ? (byDay.get(date) ?? 0) : null,
    }));
    const present = series.flatMap((point) => (point.value === null ? [] : [point.value]));
    const total =
      present.length === 0
        ? null
        : definition.aggregate === 'last'
          ? (present.at(-1) ?? null)
          : present.reduce((sum, value) => sum + value, 0);
    return {
      metric: definition.key,
      label: definition.label,
      unit: definition.unit,
      aggregate: definition.aggregate,
      currency: currency === '' ? null : currency,
      total,
      series,
    };
  });
}

export const AnalyticsRatioValueSchema = z.strictObject({
  ratio: z.string().min(1),
  label: z.string().min(1),
  currency: CurrencyCodeSchema.nullable(),
  value: z.number().nullable(),
});
export type AnalyticsRatioValue = z.infer<typeof AnalyticsRatioValueSchema>;

/**
 * Every ratio of a dashboard, from the metric totals already computed for it.
 *
 * Money over a count (cost per click, ARPU) is one ratio per currency; money
 * over money (take rate) divides within a currency only; a missing total or a
 * zero denominator is `null`.
 */
export function computeRatios(
  keys: readonly string[],
  totals: readonly AnalyticsMetricSeries[],
): AnalyticsRatioValue[] {
  const totalOf = (metricKey: string, currency: string | null): number | null => {
    const match = totals.find(
      (entry) =>
        entry.metric === metricKey && (entry.currency === currency || !isMoneyUnit(entry.unit)),
    );
    return match?.total ?? null;
  };

  return keys.flatMap((key) => {
    const definition = ANALYTICS_RATIOS.find((ratio) => ratio.key === key);
    if (definition === undefined) return [];
    const numerators = totals.filter((entry) => entry.metric === definition.numerator);
    const cases = numerators.length === 0 ? [{ currency: null }] : numerators;

    return cases.map(({ currency }) => {
      const numerator = totalOf(definition.numerator, currency);
      let value: number | null;
      if (numerator === null) {
        value = null;
      } else if (definition.denominator.length === 0) {
        value = numerator * (definition.scale ?? 1);
      } else {
        const parts = definition.denominator.map((part) => totalOf(part, currency));
        const denominator = parts.includes(null)
          ? null
          : parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
        value =
          denominator === null || denominator === 0
            ? null
            : (numerator / denominator) * (definition.scale ?? 1);
      }
      return { ratio: definition.key, label: definition.label, currency, value };
    });
  });
}

export const AnalyticsBreakdownSchema = z.strictObject({
  metric: z.string().min(1),
  dimension: z.enum(ANALYTICS_DIMENSIONS),
  currency: CurrencyCodeSchema.nullable(),
  rows: z.array(z.strictObject({ value: z.string(), total: z.number() })),
});
export type AnalyticsBreakdown = z.infer<typeof AnalyticsBreakdownSchema>;

export const AnalyticsHourOfDaySchema = z.strictObject({
  metric: z.string().min(1),
  /** Twenty-four counts, index 0 = 00:00–00:59 UTC. */
  hours: z.array(z.number()).length(24),
});
export type AnalyticsHourOfDay = z.infer<typeof AnalyticsHourOfDaySchema>;

export const AnalyticsCoverageSchema = z.strictObject({
  source: z.enum(ANALYTICS_SOURCES),
  /** Days in the range this source has not answered for (not run yet, or failed). */
  missing: z.array(IsoDateSchema),
});

export const AnalyticsDashboardResponseSchema = z.strictObject({
  dashboard: AnalyticsDashboardNameSchema,
  subject: z.strictObject({
    type: z.enum(ANALYTICS_SUBJECT_TYPES),
    id: IdSchema.nullable(),
  }),
  from: IsoDateSchema,
  to: IsoDateSchema,
  /** Every bucket is a UTC day or hour (PRD §12 q709). */
  timezone: z.literal('UTC'),
  metrics: z.array(AnalyticsMetricSeriesSchema),
  ratios: z.array(AnalyticsRatioValueSchema),
  breakdowns: z.array(AnalyticsBreakdownSchema),
  hourOfDay: z.array(AnalyticsHourOfDaySchema),
  coverage: z.array(AnalyticsCoverageSchema),
});
export type AnalyticsDashboardResponse = z.infer<typeof AnalyticsDashboardResponseSchema>;

/** `GET /admin/analytics/top` — the subjects that led one metric (HOME-6's "by product/business"). */
export const AnalyticsTopResponseSchema = z.strictObject({
  metric: z.string().min(1),
  subjectType: z.enum(['business', 'group', 'product']),
  from: IsoDateSchema,
  to: IsoDateSchema,
  items: z.array(
    z.strictObject({
      subjectId: IdSchema,
      currency: CurrencyCodeSchema.nullable(),
      total: z.number(),
    }),
  ),
});
export type AnalyticsTopResponse = z.infer<typeof AnalyticsTopResponseSchema>;

/** The region dimension is always an alpha-2 code; a guard for a source that reads one. */
export function regionOrNull(value: string | null | undefined): string | null {
  return value !== null && value !== undefined && CountryCodeSchema.safeParse(value).success
    ? value
    : null;
}

/** Twenty-four hour buckets from `(bucket_start, value)` hour rows. */
export function hourOfDayHistogram(
  rows: readonly { readonly bucketStart: Date; readonly value: number }[],
): number[] {
  const hours = Array.from({ length: 24 }, () => 0);
  for (const row of rows) {
    const hour = row.bucketStart.getUTCHours();
    hours[hour] = (hours[hour] ?? 0) + row.value;
  }
  return hours;
}
