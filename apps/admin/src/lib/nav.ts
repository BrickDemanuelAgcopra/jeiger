/**
 * Feature map §40 — the Super Admin navigation — as data.
 *
 * This is the single catalogue. The sidebar reads it, the breadcrumbs read it,
 * `(admin)/[...section]/page.tsx` reads it to render a section P31 has not
 * built, and `test/unit/nav.test.ts` reads §40 out of
 * `docs/jeiger-feature-map.md` and asserts the two agree line for line. A
 * section that exists in one and not the other fails the build, which is the
 * only way a 28-section tree stays honest over the twenty-odd tasks that fill
 * it in.
 *
 * ## Every node is reachable, and an unbuilt one says who will build it
 *
 * The alternative — shipping only what P31 built and adding the rest later —
 * makes the console's navigation a lie about the product for a year. A node
 * with a `plannedIn` renders a page naming the task, so an operator who clicks
 * *Restaurants ▸ Kiosks* learns that it is TASK-095's rather than getting a
 * 404 indistinguishable from a bug. A node the catalogue does **not** know is
 * still a 404, because the catch-all must not invent pages.
 *
 * ## Paths are derived from labels, never written by hand
 *
 * {@link slugify} is the one rule, applied to the §40 label verbatim. That is
 * what lets the test compare the document to the catalogue mechanically, and it
 * means a renamed section cannot end up with a path that still says the old
 * name. The cost is a few unlovely slugs — `card-actions-likes-wishlists-
 * ratings-gifts` — and that is a good trade for a tree nobody hand-maintains.
 *
 * ## `permission` is what the API will ask, not what this app enforces
 *
 * Each node names the permission whose *read* half its screens need. The
 * sidebar uses it to avoid offering a section whose every request would 403;
 * the API re-runs `@AdminOnly()` and `@RequiresPermission()` regardless. A node
 * with `null` needs no permission beyond an internal role — Health is the
 * example, because "is the platform up" is a question every internal role is
 * entitled to ask.
 *
 * A node is never gated on a *role*. That is the same rule CLAUDE.md applies to
 * plans, and it is what makes the Read-only Auditor correct without anybody
 * enumerating what it may not do.
 */

import type { PermissionKey } from '@jeiger/contracts';

/** The task that built a node, or the one that will. */
export type NavTask = `TASK-${string}`;

/** This task. Nodes carrying it have real pages; everything else is a placeholder. */
export const THIS_TASK = 'TASK-031' satisfies NavTask;

export interface NavNode {
  /** Exactly as feature map §40 writes it. The test compares on this string. */
  readonly label: string;
  /** One URL segment, derived from {@link label} by {@link slugify}. */
  readonly slug: string;
  /** The absolute path, rooted at the console. */
  readonly path: string;
  /** The task that built this node, or the one that will. */
  readonly task: NavTask;
  /** True when {@link task} is this one, so a real page exists. */
  readonly built: boolean;
  /** The permission its screens read with; `null` for any internal role. */
  readonly permission: PermissionKey | null;
}

export interface NavSection extends NavNode {
  readonly children: readonly NavNode[];
}

/**
 * A label to a URL segment.
 *
 * Lower-cased; `&` dropped rather than spelled, because "trust-safety" reads
 * better than "trust-and-safety" and the label is what anybody searches for
 * anyway; every other run of non-alphanumerics collapses to a single hyphen.
 *
 * Exported because the test derives the same slugs from the document rather
 * than trusting the table below.
 */
export function slugify(label: string): string {
  return label
    .toLowerCase()
    .replaceAll('&', ' ')
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '');
}

/** A child in the source table: a bare §40 label, or one with its own task. */
type ChildSource =
  | string
  | { readonly label: string; readonly task?: NavTask; readonly permission?: PermissionKey | null };

interface SectionSource {
  readonly label: string;
  /** The task that builds this section, inherited by every child. */
  readonly task: NavTask;
  /** The permission its screens read with, inherited by every child. */
  readonly permission: PermissionKey | null;
  readonly children: readonly ChildSource[];
}

/**
 * Feature map §40, transcribed.
 *
 * The order is the document's order, which is also the order the sidebar shows
 * — §40 groups by subject rather than alphabetically, and reordering it here
 * would make the two impossible to compare by eye.
 *
 * `task` on a section names who builds it. The mapping comes from
 * `Pending_Tasks.md` and nowhere else: TASK-032 takes Profiles, Locations,
 * Businesses, Products, Home Feed, Content, Trust & Safety, Subscriptions and
 * Notifications; TASK-055 the Groups/Events/RSVP consoles; TASK-064 Games;
 * TASK-074 Dating; TASK-089 Analytics; TASK-090 CMS; TASK-091 Integrations;
 * TASK-092 Monetization; TASK-095 the Phase 4 consoles; TASK-101 Enterprise &
 * Networks; TASK-105 Experiments.
 */
const SECTIONS: readonly SectionSource[] = [
  {
    label: 'Dashboard',
    task: THIS_TASK,
    // Every internal role lands here, so it may not require a permission that
    // only some of them hold — what it *shows* is filtered per tile instead.
    permission: null,
    children: [],
  },
  {
    label: 'Users',
    task: THIS_TASK,
    permission: 'permission.user.read',
    children: [
      'Consumers',
      'Business Owners/Staff',
      'Organizers',
      'Plus/Premium',
      'Elite/Recognitions',
      'Verification',
      'Suspended/Banned',
    ],
  },
  {
    label: 'Profiles',
    task: 'TASK-032',
    permission: 'permission.catalog.read',
    children: ['Field Catalog', 'Interests/Topics', 'Prompts & Opening Moves', 'Media'],
  },
  {
    label: 'Businesses',
    task: 'TASK-032',
    permission: 'permission.business.read',
    children: [
      'All/Pending/Claimed',
      'Verification & Licenses',
      'Duplicates & Edits',
      'Categories/Services/Amenities/Attributes',
      'Venues',
      'Products',
    ],
  },
  {
    label: 'Home Feed',
    task: 'TASK-032',
    permission: 'permission.feed.read',
    children: [
      'Masonry Rules',
      'Featured Products',
      'Card Actions (Likes/Wishlists/Ratings/Gifts)',
    ],
  },
  {
    label: 'Groups',
    task: 'TASK-055',
    permission: 'permission.group.edit',
    children: ['All', 'Pending Approval', 'Private', 'Roles', 'Discussions', 'Group Reviews'],
  },
  {
    label: 'Events',
    task: 'TASK-055',
    permission: 'permission.event.edit',
    children: [
      'All',
      'Meetup Events',
      'Date Events',
      'Community/Elite',
      'Online/Hybrid/Recurring',
      'Paid',
      'Templates',
      'Cost-Share Proposals',
      'Venue Bookings',
    ],
  },
  {
    label: 'Games',
    task: 'TASK-064',
    permission: 'permission.analytics.view',
    children: ['RPS Rooms', 'Rules', 'Results & Forfeits', 'Leaderboards', 'Cheat Reports'],
  },
  {
    label: 'RSVPs & Attendance',
    task: 'TASK-055',
    permission: 'permission.event.edit',
    children: ['RSVPs', 'Waitlists', 'Tickets', 'QR Check-ins', 'No-shows'],
  },
  {
    label: 'Dating',
    task: 'TASK-074',
    permission: 'permission.config.read',
    children: [
      'People Feed',
      'Discover',
      'Matching Rules',
      'Liked You',
      'Notes/SuperSwipes/Spotlights',
      'Travel/Snooze/Incognito',
      'Share Date',
      'Bee/Experiments',
    ],
  },
  {
    label: 'Content',
    task: 'TASK-032',
    permission: 'permission.content.moderate',
    children: [
      'Reviews',
      'Photos/Videos',
      'Q&A',
      'Collections/Wishlists',
      'Business Posts',
      'Talk',
      'Comments',
    ],
  },
  {
    label: 'Social',
    task: 'TASK-095',
    permission: 'permission.content.moderate',
    children: ['Messages', 'Calls', 'Friends', 'Followers', 'Blocks'],
  },
  {
    label: 'Discovery',
    task: 'TASK-095',
    permission: 'permission.search.read',
    children: ['Search', 'Ranking', 'Filters', 'Trending', 'Recommendations', 'Featured'],
  },
  {
    label: 'AI',
    task: 'TASK-095',
    permission: 'permission.ai.manage',
    children: [
      'Assistant',
      'Search',
      'Summaries/Insights',
      'Vision',
      'Receptionist/Host',
      'Profile/Photo Guidance',
      'Safety Models',
      'Models/Prompts',
      'Usage/Cost',
    ],
  },
  {
    label: 'Services Marketplace',
    task: 'TASK-095',
    permission: 'permission.business.read',
    children: ['Projects', 'Quotes', 'Leads', 'Matching', 'Appointments', 'Guarantees'],
  },
  {
    label: 'Restaurants',
    task: 'TASK-095',
    permission: 'permission.restaurant.manage',
    children: [
      'Reservations',
      'Waitlists',
      'Guest Manager',
      'Tables/Floor Plans',
      'Kiosks',
      'Menus/Ordering',
      'Surveys',
    ],
  },
  {
    label: 'Advertising',
    task: 'TASK-095',
    permission: 'permission.ad.manage',
    children: [
      'Advertisers',
      'Campaigns',
      'Placements',
      'Boosts/Spotlights',
      'Enterprise Ads',
      'Audiences',
      'Attribution',
    ],
  },
  {
    label: 'Enterprise & Networks',
    task: 'TASK-101',
    permission: 'permission.enterprise.manage',
    children: ['Brands/Organizations', 'Locations', 'Bulk', 'Pro Networks', 'Sponsors', 'Segments'],
  },
  {
    label: 'Subscriptions',
    task: 'TASK-032',
    permission: 'permission.plan.read',
    children: [
      'Plans',
      'Entitlements',
      'Quotas',
      'Consumables',
      'Pricing/Geo',
      'Lifetime Plans',
      'Trials/Coupons',
      'History',
    ],
  },
  {
    label: 'Monetization',
    task: 'TASK-092',
    permission: 'permission.finance.manage',
    children: [
      'Revenue Streams',
      'Ad Auction & CPC',
      'Commissions & Rev-Share',
      'Certified Partner Program',
      'Data Licensing',
      'API Plans & Metering',
      'Partnerships/Affiliates',
      'Dynamic Pricing',
      'Virtual Goods',
      'White-label Brands',
    ],
  },
  {
    label: 'Money',
    task: 'TASK-095',
    permission: 'permission.finance.manage',
    children: [
      'Transactions',
      'Tickets/Dues/Donations',
      'Gifts',
      'Cost-Share Settlements',
      'Refunds',
      'Payouts',
      'Disputes',
      'Revenue',
    ],
  },
  {
    label: 'Trust & Safety',
    task: 'TASK-032',
    permission: 'permission.case.read',
    children: [
      'Reports',
      'Moderation Queue',
      'Verification',
      'Spam/Fraud/Deception',
      'Appeals',
      'Rules',
      'History',
    ],
  },
  {
    label: 'Notifications',
    task: 'TASK-032',
    permission: 'permission.notification.read',
    children: ['Templates', 'Email', 'SMS', 'Push', 'Inbox', 'Triggers', 'Campaigns'],
  },
  {
    label: 'CMS',
    task: 'TASK-090',
    permission: 'permission.marketing.manage',
    children: [
      'Homepage',
      'Landing Pages',
      'Featured Content',
      'Help/FAQ',
      'Legal',
      'Navigation',
      'SEO',
      'Localization',
    ],
  },
  {
    label: 'Analytics',
    task: 'TASK-089',
    permission: 'permission.analytics.view',
    children: [
      'Platform',
      'Consumer',
      'Business',
      'Organizer',
      'Dating',
      'Events & RPS',
      'Revenue',
      'Geographic',
    ],
  },
  {
    label: 'Locations',
    task: 'TASK-032',
    permission: 'permission.location.read',
    children: ['Countries', 'States', 'Cities', 'Neighborhoods', 'Service Areas'],
  },
  {
    label: 'Integrations',
    task: 'TASK-091',
    permission: 'permission.api.manage',
    children: [
      'APIs/Keys/OAuth',
      'Webhooks',
      'Maps',
      'Payments',
      'Email/SMS/Push',
      'AI Providers',
      'POS/CRM',
      'Zoom',
      'Game Server',
    ],
  },
  {
    label: 'System',
    task: THIS_TASK,
    permission: 'permission.config.read',
    children: [
      { label: 'Feature Flags', permission: 'permission.flag.read' },
      /*
       * The one child of System this task does not build.
       *
       * P31's prompt asks for a placeholder here specifically, and TASK-105 is
       * the task that builds experiments and cohorts — so the page says that
       * rather than pretending an empty table is the feature.
       */
      { label: 'Experiments', task: 'TASK-105', permission: 'permission.flag.read' },
      { label: 'Global Settings', permission: 'permission.config.read' },
      { label: 'Roles & Permissions', permission: 'permission.role.read' },
      { label: 'Support Console', permission: 'permission.user.read' },
      { label: 'Audit Logs', permission: 'permission.audit.read' },
      { label: 'Security', permission: 'permission.security.manage' },
      { label: 'Cron', permission: 'permission.config.read' },
      // No permission: "is the platform up" is a question every internal role
      // is entitled to ask, and a console that hid it would send somebody to
      // Slack to ask instead.
      { label: 'Health', permission: null },
      { label: 'Maintenance', permission: 'permission.config.edit' },
    ],
  },
];

/** The Dashboard's path. Its slug would be `dashboard`; it is the console root. */
export const DASHBOARD_PATH = '/';

function buildSection(source: SectionSource): NavSection {
  const slug = slugify(source.label);
  // The Dashboard is the root rather than `/dashboard`: an operator who opens
  // the console is already on it, and a redirect would be one more hop.
  const path = source.label === 'Dashboard' ? DASHBOARD_PATH : `/${slug}`;

  const children = source.children.map((child) => {
    const entry = typeof child === 'string' ? { label: child } : child;
    const childSlug = slugify(entry.label);
    const task = entry.task ?? source.task;

    return {
      label: entry.label,
      slug: childSlug,
      path: `${path === DASHBOARD_PATH ? '' : path}/${childSlug}`,
      task,
      built: task === THIS_TASK,
      permission: entry.permission === undefined ? source.permission : entry.permission,
    } satisfies NavNode;
  });

  return {
    label: source.label,
    slug,
    path,
    task: source.task,
    built: source.task === THIS_TASK,
    permission: source.permission,
    children,
  };
}

/** Feature map §40, as the sidebar renders it. */
export const NAV_SECTIONS: readonly NavSection[] = SECTIONS.map(buildSection);

/** Every node, sections and children alike. The catch-all resolves against this. */
export const NAV_NODES: readonly NavNode[] = NAV_SECTIONS.flatMap((section) => [
  section,
  ...section.children,
]);

const BY_PATH = new Map(NAV_NODES.map((node) => [node.path, node]));

/**
 * The node at a path, or `undefined`.
 *
 * `undefined` is a 404 and must stay one: a catch-all that rendered "planned in
 * TASK-???" for any URL would turn every typo into a page and make a genuinely
 * missing route impossible to spot.
 */
export function navNodeAt(path: string): NavNode | undefined {
  return BY_PATH.get(path);
}

/** The node for a catch-all's segments — `['system', 'cron']`. */
export function navNodeForSegments(segments: readonly string[]): NavNode | undefined {
  return navNodeAt(`/${segments.join('/')}`);
}

/** The section a path belongs to, for the sidebar's open state and the breadcrumb. */
export function navSectionOf(path: string): NavSection | undefined {
  return NAV_SECTIONS.find(
    (section) =>
      section.path === path ||
      (section.path !== DASHBOARD_PATH &&
        (path === section.path || path.startsWith(`${section.path}/`))),
  );
}

/**
 * The trail from the console root to a path.
 *
 * Built from the catalogue rather than by splitting the URL, so a segment that
 * is not a node — a user id under `/users` — simply does not appear, and the
 * page adds its own crumb if it wants one.
 */
export function navTrail(path: string): readonly NavNode[] {
  const section = navSectionOf(path);
  if (section === undefined) return [];

  const node = navNodeAt(path);
  if (node === undefined || node.path === section.path) return [section];
  return [section, node];
}
