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

/**
 * The tasks whose screens exist. Everything else renders a placeholder.
 *
 * A set rather than a single "this task", because the console is filled in over
 * twenty-odd prompts and each of them leaves the previous ones' pages standing.
 * P31 could get away with one value; the moment a second task built anything,
 * `built = task === THIS_TASK` would have unbuilt the first task's console.
 */
export const BUILT_TASKS: readonly NavTask[] = [
  'TASK-031',
  'TASK-032',
  'TASK-055',
  'TASK-064',
  // P68 · Subscriptions ▸ Consumables: the pack catalogue and its prices.
  'TASK-068',
  // P74 · Dating (every child but Bee/Experiments) and Trust & Safety ▸ Verification.
  'TASK-074',
  // P76 · Money ▸ Gifts, ahead of the rest of Money (TASK-095).
  'TASK-076',
  // P77 · Money ▸ Cost-Share Settlements, Refunds, Payouts and Disputes.
  'TASK-077',
  // P82b · Content ▸ Business Posts and Enterprise & Networks ▸ Sponsors. The
  // id is `TASK-082` because §40 catalogued it under that name before the task
  // was split, and `nav.test.ts` holds every task here to `TASK-\d{3}`.
  'TASK-082',
  // P83d · Content ▸ Q&A. `TASK-083` for the same reason `TASK-082` is: the
  // node named it before the task was split into a…e.
  'TASK-083',
  // P84d · the whole AI section. `TASK-084` for that reason a third time: §40
  // catalogued the node under that name before the task was split into a…f.
  'TASK-084',
  /*
   * P85e · Trust & Safety ▸ Spam/Fraud/Deception and Restaurants ▸ Surveys.
   * `TASK-085` for the same reason as the three above: the two nodes named the
   * task before it was split into a…f, and `nav.test.ts` holds every task here
   * to `TASK-\d{3}`.
   *
   * Users ▸ Elite/Recognitions is **not** in this list and does not need to
   * be: it has been `built` under P31's scaffold task since the beginning,
   * because a cohort page existed. What P85e changed is what that page shows.
   */
  'TASK-085',
  /*
   * P86c · Events ▸ Paid and the four RSVPs & Attendance children — the
   * waitlist, ticket orders, QR check-ins and no-shows. `TASK-086` for the
   * same reason as the four above: §40's nodes named the task before it was
   * split into a/b/c, and `nav.test.ts` holds every task here to
   * `TASK-\d{3}`.
   */
  'TASK-086',
  /*
   * P87b · Events ▸ Templates — `EVT-10`'s Pro blueprints, the last of the six
   * §40 children P55 left to the tasks that built their features.
   * `TASK-087` rather than `TASK-087b` for the same reason the five above are
   * three digits: §40's node named the task before it was split into a…e, and
   * `nav.test.ts` holds every task here to `TASK-\d{3}`.
   */
  'TASK-087',
  /*
   * P88f · Content ▸ Talk, over P88b's `/admin/forum`. `TASK-088` for the
   * reason the six above are three digits: §40's node named the task before
   * it was split into a…g. Its sibling Notifications ▸ Campaigns also named
   * TASK-088 and is **not** built by it — P88a's broadcasts are an organizer's,
   * and a platform-wide campaign is CMS-1's (PRD §12 q700), so that node now
   * names TASK-090.
   */
  'TASK-088',
  /*
   * P89c · the Analytics section, over P89a's read models. `TASK-089` for the
   * reason the seven above are three digits: §40's node named the task before
   * it was split into a/b/c.
   */
  'TASK-089',
  /*
   * P90c · the CMS section and Notifications ▸ Campaigns (the in-app half of
   * §35 row 6), over P90a's `/admin/cms`. `TASK-090` for the reason the eight
   * above are three digits: §40's node named the task before it was split
   * into a…d. Email and push campaigns stay TASK-090d's (PRD §12 q731), and
   * the Campaigns page names them in a `PlannedPanel` rather than as a node.
   */
  'TASK-090',
  /*
   * P91d · the Integrations section and Monetization ▸ API Plans & Metering,
   * over P91a–c's `/admin/api/*` and `/admin/integrations/*`. Named with its
   * letter, unlike the nine above: §40's nodes were retasked to `TASK-091d`
   * after the split (P91a), so the letter is what they name.
   */
  'TASK-091d',
  /*
   * P92e · Monetization ▸ Revenue Streams and ▸ Dynamic Pricing, and
   * Subscriptions ▸ Lifetime Plans, over TASK-092a–d's routes. Named with its
   * letter for 091d's reason: the nodes were retasked to `TASK-092e` when
   * TASK-092 was split (P92a).
   */
  'TASK-092e',
  /*
   * P95 · the Phase 4 consoles: Social, Discovery, Services Marketplace,
   * Restaurants, Advertising and Money, plus Content ▸ Comments and
   * Monetization ▸ Ad Auction & CPC. Every child whose *feature* is a Phase-5
   * task now names that task (Calls TASK-104, Menus TASK-098, Enterprise
   * Ads/Audiences/Attribution TASK-101; Guest Manager and Tables were built by
   * TASK-097d under this task's section, so they inherit it),
   * so building the section did not build a placeholder that claims otherwise.
   */
  'TASK-095',
  /*
   * P100g · Enterprise & Networks ▸ Pro Networks and ▸ Segments, over
   * TASK-100a's `/admin/networks` and the two reads and `/admin/broadcast-
   * segments` P100g added. Named with its letter for 091d's reason: the
   * nodes name `TASK-100g` because TASK-100 was split before they were built.
   */
  'TASK-100g',
  /*
   * P101f · Enterprise & Networks ▸ Brands/Organizations, ▸ Locations, ▸ Bulk,
   * over P101a's `/admin/organizations` and the two reads P101f added. The
   * section is now built around them and the three children P82b and P100g
   * shipped early keep their own tasks.
   */
  'TASK-101f',
  /*
   * P101j · Advertising ▸ Enterprise Ads (the contract manager over P101c),
   * ▸ Audiences (P101g's audience rules and the creative review queue) and
   * ▸ Attribution (P101d's tracking numbers and a campaign's offline figures).
   * Advertising stays TASK-095's; these three children name their own task.
   */
  'TASK-101j',
  /*
   * P102d · Monetization ▸ Virtual Goods (the flag, the legal checklist, the
   * earn and age rows, coin packs); the item catalogue is a panel on the Games
   * landing, which §40 gives no node.
   */
  'TASK-102d',
  /*
   * P105d · System ▸ Experiments (the manager over P105a's
   * `/admin/experiments`) and Dating ▸ Bee/Experiments (over P105b's
   * `/admin/dating/bee`). `TASK-105` for the reason `TASK-082`…`TASK-090`
   * are three digits: both nodes named the task before it was split into a…e.
   */
  'TASK-105',
  /*
   * P106f · Monetization ▸ Certified Partner Program. Named with its letter for
   * 091d's reason: TASK-106 was split before the node was built, and its
   * siblings name 106l and 106m.
   */
  'TASK-106f',
  /*
   * P106l · Monetization ▸ Partnerships/Affiliates (the registry, contracts,
   * links and the conversions review over P106c's `/admin/partners` and
   * `/admin/affiliate-conversions`) and ▸ Commissions & Rev-Share (the
   * partner-keyed commission streams, read from `/admin/fee-schedule/streams`).
   */
  'TASK-106l',
  /*
   * P106m · Monetization ▸ Data Licensing: sources, the dataset catalogue
   * (define, preview, publish, retire), licences (offer, decline, terminate)
   * and the delivery audit over P106d's `/admin/dataset-sources`,
   * `/admin/datasets` and `/admin/data-licences`.
   */
  'TASK-106m',
  /*
   * P107e · Monetization ▸ White-label Brands: the registry, domains, theme and
   * feature set, the operators' rev-share and payouts, and revenue by brand.
   * Named with its letter for 091d's reason: TASK-107 was split before the
   * node was built.
   */
  'TASK-107e',
  /*
   * P244f · Events ▸ Tournaments and ▸ Tournament Rulesets, over TASK-244b's
   * `/admin/tournaments` and `/admin/tournament-rulesets`. Named with its
   * letter for 091d's reason: TASK-244 was split before the nodes were built.
   */
  'TASK-244f',
];

/** This task, for the sections it introduces. */
export const THIS_TASK = 'TASK-095' satisfies NavTask;

/** P31's, which built the scaffold, Dashboard, Users and System. */
const SCAFFOLD_TASK = 'TASK-031' satisfies NavTask;

function isBuilt(task: NavTask): boolean {
  return BUILT_TASKS.includes(task);
}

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
 * Businesses, Home Feed, Content, Trust & Safety, Subscriptions and
 * Notifications; TASK-055 the Groups/Events/RSVP consoles (minus the six
 * children whose *features* came later: five are TASK-086's and Templates is
 * TASK-087's); TASK-064 Games;
 * TASK-074 Dating; TASK-089 Analytics; TASK-090 CMS; TASK-091d Integrations (P91
 * was split, and 091a built the API behind it);
 * TASK-092e Monetization (P92 was split, and 092a–d build the API; built at P92e); TASK-095 the Phase 4 consoles; TASK-101 Enterprise &
 * Networks; TASK-105 Experiments.
 *
 * **A `task` on a *child* overrides its section's**, and several do. A section
 * is rarely all one prompt's work: Content's Q&A is P83's RAG, its Business
 * Posts are P82's page upgrades and its Talk is P88's forum, while its Reviews
 * and media queues are tables that exist today. Filing those four under
 * TASK-032 because their section is would ship four empty tables that read as
 * "nobody has ever posted anything" — the one thing a moderation console must
 * never say by accident.
 */
const SECTIONS: readonly SectionSource[] = [
  {
    label: 'Dashboard',
    task: SCAFFOLD_TASK,
    // Every internal role lands here, so it may not require a permission that
    // only some of them hold — what it *shows* is filtered per tile instead.
    permission: null,
    children: [],
  },
  {
    label: 'Users',
    task: SCAFFOLD_TASK,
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
    /*
     * P31 gated this on `permission.group.edit`, which is a **group-scoped**
     * organizer key that no internal role holds and that no `/admin/groups`
     * route has ever asked for — a placeholder, made before the console
     * existed. P55 replaces it with what the routes actually ask.
     *
     * `permission.community.read` rather than `…manage`, because the *read*
     * half of this console is a different decision from its approval queue.
     * That split is PRD §12 q220's answer and what lets the Read-only Auditor
     * see any of §40's community sections at all.
     */
    label: 'Groups',
    task: 'TASK-055',
    permission: 'permission.community.read',
    children: ['All', 'Pending Approval', 'Private', 'Roles', 'Discussions', 'Group Reviews'],
  },
  {
    label: 'Events',
    task: 'TASK-055',
    // As above: `permission.event.edit` is a group-scoped organizer key.
    permission: 'permission.community.read',
    children: [
      'All',
      'Meetup Events',
      'Date Events',
      'Community/Elite',
      'Online/Hybrid/Recurring',
      // P86c · `isPaid: true` over the one Events list, like its three siblings.
      { label: 'Paid', task: 'TASK-086' },
      // P87b · `EVT-10`'s Pro templates. Not an Events list under a filter
      // like its five siblings: a blueprint has no date and its own tables.
      { label: 'Templates', task: 'TASK-087' },
      'Cost-Share Proposals',
      'Venue Bookings',
      /*
       * P244f · `TRN-1`, `TRN-2`: every tournament (read-only, with its frozen
       * ruleset snapshot and its offline-fee bill) and the sport rulesets they
       * are played under. Both read with `permission.community.read`, the key
       * `/admin/tournaments` and `/admin/tournament-rulesets` ask.
       */
      { label: 'Tournaments', task: 'TASK-244f' },
      { label: 'Tournament Rulesets', task: 'TASK-244f' },
    ],
  },
  {
    label: 'Games',
    task: 'TASK-064',
    // P64: the key `/admin/games/*` asks. Non-mutating, so the Read-only
    // Auditor and Analytics hold it by derivation (PRD §12 q220's rule).
    permission: 'permission.games.read',
    children: ['RPS Rooms', 'Rules', 'Results & Forfeits', 'Leaderboards', 'Cheat Reports'],
  },
  {
    label: 'RSVPs & Attendance',
    task: 'TASK-055',
    permission: 'permission.community.read',
    children: [
      'RSVPs',
      /*
       * `RSVP-2`, `RSVP-3` and `RSVP-4`, built read-only at P86c over the APIs
       * P86a and P86b shipped (`/admin/waitlists`, `/admin/attendance?status=`,
       * `/admin/ticket-orders`). **QR Check-ins and No-shows are one route
       * with a different `?status=`** — the same list under two names, which
       * is why neither has its own API.
       */
      { label: 'Waitlists', task: 'TASK-086' },
      { label: 'Tickets', task: 'TASK-086' },
      { label: 'QR Check-ins', task: 'TASK-086' },
      { label: 'No-shows', task: 'TASK-086' },
    ],
  },
  {
    label: 'Dating',
    task: 'TASK-074',
    /*
     * P74: the key every `/admin/dating/*` route asks, replacing the
     * `permission.config.read` P31 borrowed before any of them existed (the
     * P55 rule: a nav permission is what its routes ask). Non-mutating, so the
     * Read-only Auditor holds it by derivation.
     */
    permission: 'permission.dating.read',
    children: [
      'People Feed',
      'Discover',
      'Matching Rules',
      'Liked You',
      'Notes/SuperSwipes/Spotlights',
      'Travel/Snooze/Incognito',
      'Share Date',
      /*
       * `DATE-7`'s Dates powered by Bee (AI assistant, questionnaire, invite-only
       * pilot) and the experiments it would run under are both **TASK-105**'s
       * (`Pending_Tasks.md`: "Experiments/A-B & cohorts; Bee AI dating assistant
       * pilot"). TASK-105 was split: 105a built the experiments API and 105b
       * built Bee's (`/admin/dating/bee`, ADR-161); 105d drew this console over
       * both — readiness, the assistant console, the cohort manager and the
       * questionnaire CMS (`permission.catalog.*` on its own page).
       */
      { label: 'Bee/Experiments', task: 'TASK-105' },
    ],
  },
  {
    /*
     * Three of the seven exist. Reviews, the media queue and the editorial
     * collection slots are P22's and P17's tables; the other four are features
     * nothing has built yet, so they name the task that will rather than
     * showing an operator an empty table and letting them conclude nobody has
     * ever posted anything.
     */
    label: 'Content',
    task: 'TASK-032',
    permission: 'permission.content.moderate',
    children: [
      'Reviews',
      'Photos/Videos',
      { label: 'Q&A', task: 'TASK-083' },
      'Collections/Wishlists',
      // P82b · `PAGE-1`. `permission.content.moderate` is inherited from the
      // section, and it is what `/admin/business-posts` asks for both the queue
      // and the two decisions — unlike sponsors, which splits read from manage.
      { label: 'Business Posts', task: 'TASK-082' },
      // P88f · §19's "forum admin, taxonomy, moderation" over `/admin/forum`,
      // which asks the section's `permission.content.moderate` throughout.
      { label: 'Talk', task: 'TASK-088' },
      /*
       * P95 · event comments and group discussions (P50's) have no admin read
       * of their own — a report files with trust — so the screen is the
       * comment and discussion cases (`/admin/cases?entityType=`, which asks
       * `permission.case.read`) beside the `event.comment*` rows. The node names
       * what its list asks, not the section's `permission.content.moderate`.
       */
      { label: 'Comments', task: 'TASK-095', permission: 'permission.case.read' },
    ],
  },
  {
    label: 'Social',
    task: 'TASK-095',
    /*
     * P95 · no `/admin` route reads a conversation list, a friendship, a follow
     * or a block — deliberately, because a console listing who talks to whom is
     * a surveillance tool (the support reader's header). Every Social screen is
     * the `messaging.*`/`social.*` rows and their flags, read through
     * `/admin/config` and `/admin/flags`, so the node asks what those ask. P31's
     * `permission.content.moderate` was a placeholder no Social route asks.
     */
    permission: 'permission.config.read',
    children: [
      'Messages',
      /*
       * TASK-104c · `SOC-3`: rules, provider status, outcome and quality
       * figures — the section's `permission.config.read`. One call by id for a
       * `call` case asks `permission.case.read` on its own page.
       */
      'Calls',
      'Friends',
      'Followers',
      'Blocks',
    ],
  },
  {
    label: 'Discovery',
    task: 'TASK-095',
    permission: 'permission.search.read',
    children: ['Search', 'Ranking', 'Filters', 'Trending', 'Recommendations', 'Featured'],
  },
  {
    /*
     * P84a retasked this from TASK-095, the 082b precedent ("the `Posts` nav
     * node is retasked from TASK-093"). TASK-084's own line names both the
     * usage/cost dashboard and "prompts editable in admin", and P27 already
     * built the API for both (`/admin/ai/*`, `/admin/ai/prompts/*`); the
     * console over them is TASK-084d's, with the rest of P84's surfaces.
     */
    label: 'AI',
    task: 'TASK-084',
    permission: 'permission.ai.manage',
    children: [
      'Assistant',
      'Search',
      'Summaries/Insights',
      'Vision',
      /*
       * §23's phone system (P99d): the `receptionist.*` rows, the flag and
       * the grant, and `/admin/ai/receptionist` for what no row can say —
       * whether a telephony provider can take a call here. It asks the
       * section's `permission.ai.manage`, like every `/admin/ai` route.
       */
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
    // P80: the key `/admin/services/*` asks.
    permission: 'permission.services.read',
    children: ['Projects', 'Quotes', 'Leads', 'Matching', 'Appointments', 'Guarantees'],
  },
  {
    label: 'Restaurants',
    task: 'TASK-095',
    // P81: the key `/admin/restaurant/*` asks — non-mutating, so the derived
    // Read-only Auditor can see the section at all (the P55 split).
    permission: 'permission.restaurant.read',
    children: [
      'Reservations',
      'Waitlists',
      // `RST-2`'s front of house and floor plans (P97d): the Super Admin column is "Entitlement, POS
      // integrations", so each explains the `guest_manager` grant and edits its `guest_manager.*`
      // rows. Neither reads a restaurant's guests or floor — no admin read of either exists (q879).
      'Guest Manager',
      'Tables/Floor Plans',
      // P81a's kiosks, read-only, and P97b's two `kiosk.*` rows (languages, requests, host sync).
      'Kiosks',
      // `RST-3`'s menus, Menu Vision and ordering integrations (P98c): explains the grant, the
      // registry as it resolves and the commission, and edits the `menu.*`/`ordering.*` rows.
      // Every menu and link belongs to its restaurant; no admin read of either exists.
      'Menus/Ordering',
      /*
       * P85e · `REV-3`. The one child of this section whose feature exists:
       * the survey's rules are nine `survey.*` config rows and its capability
       * is one flag, so the console is complete while the six beside it are
       * still waiting on TASK-095, TASK-097 and TASK-098.
       *
       * A child built inside an unbuilt section is the established pattern
       * rather than an exception — Money has five (P76, P77) and Enterprise &
       * Networks one (P82b), because a section is the document's grouping and
       * a prompt's scope is a feature. Waiting for TASK-095 would leave a
       * finished feature with no console at all, which is what `plannedIn`
       * exists to avoid in the other direction.
       */
      { label: 'Surveys', task: 'TASK-085' },
    ],
  },
  {
    label: 'Advertising',
    task: 'TASK-095',
    /*
     * P95 · `permission.ad.read`, what every `/admin/ads` read asks, replacing
     * P31's `…manage` — a node asks the read half of its routes (P55), and the
     * mutating key would have hidden the whole section from the Read-only
     * Auditor. The review decisions are drawn on `permission.ad.manage`.
     */
    permission: 'permission.ad.read',
    children: [
      'Advertisers',
      'Campaigns',
      'Placements',
      /*
       * P87e · `EVT-10`'s Event Boost, ahead of the rest of Advertising — the
       * Money precedent, where five children shipped with their features while
       * the section stayed TASK-095's.
       *
       * `permission.ad.read` rather than the section's `permission.ad.manage`,
       * because that is what its routes ask (`GET /admin/ads/packages`,
       * `…/campaigns`, `…/rules` are all `READ`) and because a node's
       * permission must be what its routes actually ask (P55). It is also what
       * lets the Read-only Auditor — derived as every non-mutating internal
       * permission — see the screen at all; the package editor beside it is
       * drawn only for `permission.ad.manage`.
       */
      { label: 'Boosts/Spotlights', task: 'TASK-087' },
      /*
       * §26's enterprise row — network integrations, audience rules, offline
       * attribution and tracking numbers — is `ADS-3`, TASK-101j's console
       * (101c–d and 101g the API; split from 101f, q1003), built at P101j;
       * every one of their routes asks `permission.ad.read`, the section's. Revenue
       * attribution (which stream, region and plan earned a charge) is a
       * different thing and is built: Monetization ▸ Revenue Streams.
       */
      { label: 'Enterprise Ads', task: 'TASK-101j' },
      { label: 'Audiences', task: 'TASK-101j' },
      { label: 'Attribution', task: 'TASK-101j' },
    ],
  },
  {
    label: 'Enterprise & Networks',
    // TASK-101 was split; its API is 101a–d and these consoles 101f's (P101f built them).
    task: 'TASK-101f',
    permission: 'permission.enterprise.manage',
    children: [
      /*
       * P101f · their routes all ask `permission.enterprise.read` — the
       * section's `.manage` is only the suspend/reinstate decision (P55).
       */
      { label: 'Brands/Organizations', permission: 'permission.enterprise.read' },
      { label: 'Locations', permission: 'permission.enterprise.read' },
      { label: 'Bulk', permission: 'permission.enterprise.read' },
      /*
       * P100g · `NET-1`. The approval queue and a network's page (its groups
       * and admins through two narrow admin reads), the entitlement switches
       * and `network.admins_max`. `permission.enterprise.read` is what every
       * route it calls asks — the section's `.manage` is only the decision.
       */
      { label: 'Pro Networks', task: 'TASK-100g', permission: 'permission.enterprise.read' },
      /*
       * P82b · `PAGE-1`. §40 files Sponsors here and the rest of the section is
       * `NET-1`'s (TASK-101), so one built child sits under a planned section —
       * which the sidebar renders, because a section's permission only styles
       * its own link and every child is drawn with its own.
       *
       * **Its permission is not the section's.** `/admin/sponsors` asks
       * `permission.community.read` to see the queue and `.manage` to decide,
       * and a nav node has to name what its routes actually ask: a node
       * claiming `permission.enterprise.manage` would tell a Community Manager
       * who can work this queue that they cannot (the P55 rule).
       */
      { label: 'Sponsors', task: 'TASK-082', permission: 'permission.community.read' },
      // P100g · `NET-1`: the rule vocabulary, the flags and cap, and every
      // saved segment through `/admin/broadcast-segments` (`.read`).
      { label: 'Segments', task: 'TASK-100g', permission: 'permission.enterprise.read' },
    ],
  },
  {
    label: 'Subscriptions',
    task: 'TASK-032',
    permission: 'permission.plan.read',
    children: [
      'Plans',
      'Entitlements',
      'Quotas',
      // P68 · `PAY-2`: the pack catalogue and its regional prices. The weekly
      // grant is the matrix's cells; the page says so rather than restating them.
      { label: 'Consumables', task: 'TASK-068' },
      'Pricing/Geo',
      // `MON-3`'s "lifetime plan never renews" is TASK-092b's API and this
      // console TASK-092e's, built once the database refused a renewal on it.
      { label: 'Lifetime Plans', task: 'TASK-092e' },
      'Trials/Coupons',
      'History',
    ],
  },
  {
    label: 'Monetization',
    // TASK-092 was split (a–h); its consoles are 092e's. Two children are
    // built by it; the rest name the task whose *feature* they are (P55's
    // rule), because an empty table here would read as "JEIGER earns nothing
    // from this" rather than "this is not built".
    task: 'TASK-092e',
    permission: 'permission.finance.manage',
    children: [
      // P92e · asks `permission.plan.read`, what `GET /admin/fee-schedule/streams`
      // asks; its attribution and partner panels ask `…analytics.view` and say
      // so when refused. Its fee-row forms are drawn on `…finance.manage`.
      { label: 'Revenue Streams', permission: 'permission.plan.read' },
      // P79 · the auction is explained from `GET /admin/ads/rules` with the rest
      // of Advertising (TASK-095's P79 line).
      // P95 · explained from `GET /admin/ads/rules`, which asks `permission.ad.read`.
      { label: 'Ad Auction & CPC', task: 'TASK-095', permission: 'permission.ad.read' },
      /*
       * P106l · the partner-keyed commission streams (referral, affiliate,
       * ordering, the syndication share), the rows pricing each and where each
       * is reconciled — read-only over `GET /admin/fee-schedule/streams`, which
       * asks `permission.plan.read`. The rows are written on Revenue Streams.
       */
      {
        label: 'Commissions & Rev-Share',
        task: 'TASK-106l',
        permission: 'permission.plan.read',
      },
      /*
       * P106f · programs, applications and audits, referred jobs and the
       * dispute queue, and statements over P106a/b's `/admin/certified-programs`,
       * `/admin/certifications`, `/admin/referral-jobs` and
       * `/admin/partner-statements`. Every read asks `permission.services.read`
       * (q1100), not the section's `…finance.manage`; the dispute answer asks
       * `…finance.manage` and says so.
       */
      {
        label: 'Certified Partner Program',
        task: 'TASK-106f',
        permission: 'permission.services.read',
      },
      /*
       * P106m · sources, datasets, licences and the delivery audit over P106d's
       * `/admin/dataset-sources`, `/admin/datasets` and `/admin/data-licences`.
       * Every read asks `permission.plan.read` (q1121), not the section's
       * `…finance.manage`; every write asks `…finance.manage` and says so.
       */
      { label: 'Data Licensing', task: 'TASK-106m', permission: 'permission.plan.read' },
      // P91d · the plan builder, invoices and findings over P91a/b's
      // `/admin/api/*`, ahead of the rest of Monetization (TASK-092) — `api_plans`
      // ships empty and nothing else writes a tier. Its reads ask
      // `permission.api.read`, not the section's `…finance.manage`.
      { label: 'API Plans & Metering', task: 'TASK-091d', permission: 'permission.api.read' },
      /*
       * P106l · the registry, contracts, links and the conversions review over
       * P106c's `/admin/partners` and `/admin/affiliate-conversions`. Every read
       * asks `permission.plan.read` (q1114), not the section's
       * `…finance.manage`; every write asks `…finance.manage` and says so.
       */
      {
        label: 'Partnerships/Affiliates',
        task: 'TASK-106l',
        permission: 'permission.plan.read',
      },
      // P92e · the price book, price tests, quote and parity: every read asks
      // `permission.plan.read`, every write `…plan.edit`.
      { label: 'Dynamic Pricing', permission: 'permission.plan.read' },
      /*
       * P102d · `RPS-8`, `MON-1`: the flag and the legal sign-off checklist,
       * the age floor and earn rules, and the coin packs over P102b's
       * `/admin/coin-packs` — which ask `permission.plan.read`, the consumables
       * console's key, not the section's `…finance.manage`. The items are the
       * Games section's asset and skin manager (`permission.games.*`).
       */
      { label: 'Virtual Goods', task: 'TASK-102d', permission: 'permission.plan.read' },
      /*
       * P107e · the tenant manager over P107a/b/i's `/admin/brands`, the
       * operators' payouts at `/admin/brand-payouts` and the `brand` split of
       * `/admin/finance/revenue`. Every registry read asks `permission.plan.read`
       * (q1174), not the section's `…finance.manage`; every write asks
       * `…finance.manage` and says so. The SDK licences are TASK-107j's, beside
       * API Plans & Metering.
       */
      {
        label: 'White-label Brands',
        task: 'TASK-107e',
        permission: 'permission.plan.read',
      },
    ],
  },
  {
    label: 'Money',
    task: 'TASK-095',
    permission: 'permission.finance.manage',
    children: [
      'Transactions',
      'Tickets/Dues/Donations',
      // P76 · `HOME-5`: list, GMV and breakage, refund, retry payout. Inherits
      // `permission.finance.manage` — the finance console's read permission.
      { label: 'Gifts', task: 'TASK-076' },
      // P77 · `CS-8`, `PAY-3`: settlements with their decisions, and three read
      // views over the ledger (refund and payout rows, card disputes). All four
      // read with `permission.finance.manage`, the section's permission.
      { label: 'Cost-Share Settlements', task: 'TASK-077' },
      { label: 'Refunds', task: 'TASK-077' },
      { label: 'Payouts', task: 'TASK-077' },
      { label: 'Disputes', task: 'TASK-077' },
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
      /*
       * Identity verification — `VER-1`'s selfie and government ID — is P70's
       * module and P74's console. **Business** verification is not this node:
       * it is *Businesses ▸ Verification & Licenses*, which this task builds,
       * and conflating the two would put a licence queue in front of a
       * moderator looking for a selfie review.
       */
      { label: 'Verification', task: 'TASK-074', permission: 'permission.verification.read' },
      // The automated detectors are P85's. Until they exist, the signals this
      // screen would rank are not being produced.
      { label: 'Spam/Fraud/Deception', task: 'TASK-085' },
      'Appeals',
      'Rules',
      'History',
    ],
  },
  {
    label: 'Notifications',
    task: 'TASK-032',
    permission: 'permission.notification.read',
    children: [
      'Templates',
      'Email',
      'SMS',
      'Push',
      'Inbox',
      'Triggers',
      /*
       * A campaign is an audience plus a schedule. P31 guessed P88's broadcast
       * engine; P88 built organizer broadcasts, whose audiences are always a
       * group's or an event's, and recorded that a message to a population no
       * organizer owns is `CMS-1`'s "announcements & seasonal campaigns"
       * (PRD §12 q700) — TASK-090, whose line names campaigns (P88f).
       */
      { label: 'Campaigns', task: 'TASK-090' },
    ],
  },
  {
    label: 'CMS',
    task: 'TASK-090',
    /*
     * P90 · `CMS-1`: `/admin/cms` asks `permission.cms.read` for its reads.
     * Until P90 this named `permission.marketing.manage`, a **business**-scoped
     * key no operator holds at the internal scope — the node was invisible to
     * everybody (P55's trap).
     */
    permission: 'permission.cms.read',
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
    // P91d · over P91a's `/admin/api/*` (APIs/Keys/OAuth) and P91c's
    // `/admin/integrations/*` (providers, errors, webhooks). Seven children are
    // one providers list filtered by kind (`lib/integration-consoles.ts`). The
    // node asks the **read** permission its routes ask (the P55 rule), so the
    // Read-only Auditor sees it.
    task: 'TASK-091d',
    permission: 'permission.api.read',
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
    task: SCAFFOLD_TASK,
    permission: 'permission.config.read',
    children: [
      { label: 'Feature Flags', permission: 'permission.flag.read' },
      /*
       * P31 left this a placeholder naming TASK-105, as its prompt asked.
       * TASK-105a built `/admin/experiments` (ADR-160) and TASK-105d drew the
       * manager over it; its routes ask `permission.flag.read`.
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
      built: isBuilt(task),
      permission: entry.permission === undefined ? source.permission : entry.permission,
    } satisfies NavNode;
  });

  return {
    label: source.label,
    slug,
    path,
    task: source.task,
    built: isBuilt(source.task),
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
