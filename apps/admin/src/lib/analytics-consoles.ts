/**
 * §40 ▸ Analytics, as one table (P89 · TASK-089c · `ANA-1`, `CS-9`, `MON-5`,
 * `HOME-6`; feature map §34, §40).
 *
 * Every console is the same screen over a different row of
 * `ANALYTICS_DASHBOARDS`, so the differences — which dashboard, what it is
 * for, whether it can be narrowed to one business or group, and which
 * "who led" lists sit under it — are data here rather than nine page files
 * that drift. Not `server-only`, so `test/unit/analytics-consoles.test.ts`
 * can hold it to the nav catalogue and the metric catalogue in both
 * directions.
 *
 * HOME-6's masonry dashboard has no §40 node of its own; it is drawn on the
 * page §40 already gives card actions (Home Feed ▸ Card Actions), the P55
 * rule that a screen the document gives no node goes on a page that exists.
 */

import {
  ADMIN_ANALYTICS_DASHBOARDS,
  analyticsMetric,
  type AnalyticsDashboardName,
  type AnalyticsSourceName,
} from '@jeiger/contracts';

export type TopSubject = 'business' | 'group' | 'product';

export interface TopList {
  readonly title: string;
  readonly metric: string;
  readonly subjectType: TopSubject;
}

export interface AnalyticsConsole {
  /** The §40 child label, which `lib/nav.ts` slugifies into the path. */
  readonly label: string;
  readonly dashboard: AnalyticsDashboardName;
  readonly description: string;
  /** `?subjectId=` narrows the dashboard to one business or group. */
  readonly subject?: 'business' | 'group';
  readonly top: readonly TopList[];
}

export const ANALYTICS_CONSOLES = [
  {
    label: 'Platform',
    dashboard: 'platform',
    description:
      'The platform in one place: accounts (total, new, and DAU/WAU/MAU as HyperLogLog estimates — about 1% error, nobody named), groups, events, RSVPs, reviews, searches, leads, reservations, conversations, ads, subscriptions, consumables, AI usage and cost, trust cases and detections, and net revenue.',
    top: [],
  },
  {
    label: 'Consumer',
    dashboard: 'consumer',
    description:
      'What people do: sign-ups and activity, searches, product views, likes and wishlists, RSVPs, reviews, conversations, and the referral funnel.',
    top: [
      { title: 'Most-viewed products', metric: 'product.view', subjectType: 'product' },
      { title: 'Most-liked products', metric: 'product.likes', subjectType: 'product' },
    ],
  },
  {
    label: 'Business',
    dashboard: 'admin-business',
    subject: 'business',
    description:
      'Every business’s figures summed, or one business’s when an id is given — the support question “why does this business see zero?”. Page views and clicks come from the web and phone beacons; the rest from each owning module’s nightly answer.',
    top: [
      { title: 'Most-viewed businesses', metric: 'business.page_view', subjectType: 'business' },
      { title: 'Most quote requests', metric: 'services.leads', subjectType: 'business' },
    ],
  },
  {
    label: 'Organizer',
    dashboard: 'admin-organizer',
    subject: 'group',
    description:
      'Every group’s figures summed, or one group’s when an id is given: joins and leaves, events created, published and cancelled, RSVPs, check-ins, no-shows, the waitlist and ticket sales.',
    top: [
      { title: 'Most joins', metric: 'group.members_joined', subjectType: 'group' },
      { title: 'Most events created', metric: 'events.created', subjectType: 'group' },
    ],
  },
  {
    label: 'Dating',
    dashboard: 'dating',
    description:
      'The dating funnel as far as its producers exist (likes, passes, Backtracks, SuperSwipes, Notes, matches, first moves, the match lifecycle, verification) and Spotlights. Calls, feature adoption and A/B results have no producer yet (PRD §12 q713).',
    top: [],
  },
  {
    label: 'Events & RPS',
    dashboard: 'events-rps',
    description:
      'CS-9: the event funnel from created to confirmed, the acceptance and counter-proposal rates, Rock-Paper-Scissors games, forfeits and fifty-fifty fallbacks, and net revenue by stream.',
    top: [],
  },
  {
    label: 'Revenue',
    dashboard: 'revenue',
    description:
      'MON-5: gross, net and refunded, by stream, region, plan and surface; gift GMV, ticket sales, ad spend; MRR, ARR, ARPU, churn and the take rate. Every money figure is per currency and never summed across currencies. A past day’s MRR counts the subscriptions entitling today or ended after it (PRD §12 q716).',
    top: [],
  },
  {
    label: 'Geographic',
    dashboard: 'geographic',
    description:
      'Sign-ups, business page views, searches, matches and net revenue by country — the country the edge placed each request in, never an address.',
    top: [],
  },
] as const satisfies readonly AnalyticsConsole[];

/** HOME-6's masonry dashboard, drawn on Home Feed ▸ Card Actions. */
export const MASONRY_CONSOLE = {
  label: 'Card Actions',
  dashboard: 'masonry',
  description:
    'The seven card actions and product views over time, and by category — HOME-6’s per-product figures summed across the catalogue.',
  top: [
    { title: 'Most-viewed products', metric: 'product.view', subjectType: 'product' },
    { title: 'Most-gifted products', metric: 'product.gifts', subjectType: 'product' },
  ],
} as const satisfies AnalyticsConsole;

export type AnalyticsConsoleLabel = (typeof ANALYTICS_CONSOLES)[number]['label'];

export function consoleFor(label: AnalyticsConsoleLabel): AnalyticsConsole {
  const entry = ANALYTICS_CONSOLES.find((candidate) => candidate.label === label);
  if (entry === undefined) throw new Error(`No analytics console is labelled ${label}.`);
  return entry;
}

/** Every §40 dashboard this console draws, in one list, for the sweeps. */
export function drawnDashboards(): AnalyticsDashboardName[] {
  return [...ANALYTICS_CONSOLES.map((entry) => entry.dashboard), MASONRY_CONSOLE.dashboard];
}

/** Whether every top list names a summed metric the subject answers for — `top` refuses a level. */
export function topListIsReadable(list: TopList): boolean {
  const metric = analyticsMetric(list.metric);
  return (
    metric !== undefined && metric.aggregate === 'sum' && metric.subjects.includes(list.subjectType)
  );
}

export function isAdminDashboard(name: string): name is AnalyticsDashboardName {
  return ADMIN_ANALYTICS_DASHBOARDS.some((entry) => entry === name);
}

/** What a coverage gap calls each source. Total over `ANALYTICS_SOURCES`. */
export const ANALYTICS_SOURCE_LABELS: Readonly<Record<AnalyticsSourceName, string>> = {
  events: 'Page views, clicks and funnel steps (the event stream)',
  active_users: 'Active accounts',
  identity: 'Accounts',
  business: 'Products',
  ads: 'Advertising',
  services: 'Quotes and leads',
  restaurant: 'Reservations',
  receptionist: 'AI receptionist calls',
  social: 'Messages',
  group: 'Membership',
  event: 'Events',
  rsvp: 'RSVPs and tickets',
  content: 'Reviews',
  commerce: 'Payments and subscriptions',
  game: 'Rock-Paper-Scissors',
  trust: 'Trust and safety',
  ai: 'AI',
  dating: 'Dating',
};

/**
 * What a section of figures is called — one per metric namespace a §40
 * dashboard draws (`analyticsMetricGroupOf`). Swept against the catalogue in
 * both directions, so a new namespace cannot ship as a bare key.
 */
export const ANALYTICS_SECTION_LABELS: Readonly<Record<string, string>> = {
  users: 'Accounts',
  groups: 'Groups',
  group: 'Group membership',
  events: 'Events',
  event_funnel: 'Event funnel',
  rsvp: 'RSVPs and attendance',
  tickets: 'Tickets',
  dues: 'Membership dues',
  donations: 'Donations',
  reviews: 'Reviews',
  search: 'Search',
  services: 'Quotes and leads',
  restaurant: 'Reservations',
  receptionist: 'AI receptionist',
  social: 'Messaging',
  // TASK-104c · `SOC-3`: placed, answered, ended and minutes, platform-wide only.
  calls: 'Voice and video calls',
  ads: 'Advertising',
  subscriptions: 'Subscriptions',
  consumables: 'Consumables',
  ai: 'AI usage and cost',
  trust: 'Trust and safety',
  revenue: 'Revenue',
  gifts: 'Gifts',
  product: 'Products',
  business: 'Business pages',
  referral: 'Referrals',
  dating_funnel: 'Dating funnel',
  dating: 'Dating',
  rps: 'Rock-Paper-Scissors',
};

/** The BFF route that streams a dashboard's CSV. */
export const ANALYTICS_EXPORT_PATH = '/api/analytics/export';

export function analyticsExportHref(
  dashboard: AnalyticsDashboardName,
  range: { readonly from: string; readonly to: string },
  subjectId?: string,
): string {
  const query = new URLSearchParams({ dashboard, from: range.from, to: range.to });
  if (subjectId !== undefined) query.set('subjectId', subjectId);
  return `${ANALYTICS_EXPORT_PATH}?${query.toString()}`;
}
