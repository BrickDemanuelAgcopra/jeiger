/**
 * The dashboard's navigation, and the permission each section is drawn on.
 *
 * ## Keyed on a permission, never on a role
 *
 * CLAUDE.md forbids branching on plan names or regions in client code, and the
 * same argument applies to roles: "is this person a Manager?" has eight answers
 * that drift, while "may this person edit the listing here?" has one and is the
 * question the API asks on every call. So a node names a `PermissionKey` and
 * `canHere` compares it against `MyBusiness.permissions` — the per-listing list
 * `GET /me/businesses` resolves.
 *
 * This is what makes P33's second acceptance criterion true by construction
 * rather than by a special case: **Billing Only** holds
 * `permission.billing.manage` and nothing else, so it is drawn Billing and
 * nothing else. No code anywhere names that role.
 *
 * ## A hidden node is not a permission check
 *
 * Hiding a link is presentation. The refusal is `RolesGuard` at the API, which
 * re-asks `RbacService.can(userId, permission, businessId)` on every request,
 * and the Server Actions here re-read the membership before they write. A node
 * a client un-hid by editing its own JavaScript reaches a 403.
 *
 * ## Sections a later prompt builds still appear
 *
 * `apps/admin` does the same, and for the same reason: a business owner who
 * cannot find Ads needs to know it is coming rather than to conclude the
 * dashboard is broken. Each such node carries the task that builds it —
 * **TASK-093** for the whole Phase-4 suite — and renders a page saying so
 * instead of an empty table.
 */

import type {
  CategoryEligibilityKey,
  Decision,
  FeatureKey,
  PermissionKey,
} from '@jeiger/contracts';

export type NavTask = `TASK-${string}`;

/** The tasks whose sections render a real screen today. */
export const BUILT_TASKS: readonly NavTask[] = [
  'TASK-033',
  'TASK-054',
  'TASK-076',
  'TASK-077',
  'TASK-081b',
  'TASK-082b',
  'TASK-083d',
  'TASK-089b',
  'TASK-093a',
  'TASK-093b',
  'TASK-093c',
  'TASK-098b',
  'TASK-099c',
  'TASK-106g',
  'TASK-106p',
  'TASK-106r',
  'TASK-107f',
  'TASK-107k',
  'TASK-295',
];

export const THIS_TASK = 'TASK-033' satisfies NavTask;

function isBuilt(task: NavTask): boolean {
  return BUILT_TASKS.includes(task);
}

export interface NavNode {
  /** What the sidebar shows. Translated at render through `messages/`. */
  readonly label: string;
  /** The path segment under `/b/:businessId/`. Empty for the overview. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /** The task that built this node, or the one that will. */
  readonly task: NavTask;
  /** True when {@link task} is shipped, so a real screen exists. */
  readonly built: boolean;
  /**
   * The permission its screens read and write with.
   *
   * `null` means "any member of this business" — the overview, which shows the
   * listing's own status and nothing a permission gates.
   */
  readonly permission: PermissionKey | null;
  /**
   * TASK-242 (`TAX-4`, PRD §12 q1349): the per-category capability the section
   * is for. A listing whose categories `can()` refuses it (`reason: 'mode'`)
   * is not drawn the section — no restaurant screens for a pickleball club.
   */
  readonly categoryKey?: CategoryEligibilityKey;
}

interface NavSource {
  readonly label: string;
  readonly segment: string;
  readonly messageKey: string;
  readonly permission: PermissionKey | null;
  readonly task?: NavTask;
  readonly categoryKey?: CategoryEligibilityKey;
}

/**
 * The sections, in the order a business works through them.
 *
 * Overview first, then the listing and the things attached to it, then the
 * people and the money, then the record. Ads and the rest of Phase 4 sit at the
 * end because they are the part that is not built.
 */
const SECTIONS: readonly NavSource[] = [
  { label: 'Overview', segment: '', messageKey: 'nav.overview', permission: null },
  {
    label: 'Listing',
    segment: 'listing',
    messageKey: 'nav.listing',
    permission: 'permission.business.edit',
  },
  {
    label: 'Hours',
    segment: 'hours',
    messageKey: 'nav.hours',
    permission: 'permission.business.edit',
  },
  {
    label: 'Photos',
    segment: 'media',
    messageKey: 'nav.media',
    permission: 'permission.business.edit',
  },
  {
    label: 'Products',
    segment: 'products',
    messageKey: 'nav.products',
    permission: 'permission.product.manage',
  },
  {
    label: 'Venue',
    segment: 'venue',
    categoryKey: 'venue.book',
    messageKey: 'nav.venue',
    permission: 'permission.business.edit',
  },
  {
    label: 'Inbox',
    segment: 'inbox',
    messageKey: 'nav.inbox',
    permission: 'permission.inbox.manage',
  },
  /*
   * Bookings is `permission.reservation.manage` and Inbox is
   * `permission.inbox.manage`, and the split is deliberate (PRD §12 q231).
   * A Restaurant Host runs the booking book without ever opening the inbox;
   * a Customer Service account reads the thread without being able to answer
   * it. Two nodes, each named after the permission its screens' API routes
   * actually ask for, is what keeps both true without either naming a role.
   *
   * It is not the Phase-4 `reservations` node below: that is the Restaurant
   * Suite's own table book (feature map §22 row 1), while this is an event's
   * venue request (§22's last row).
   */
  {
    label: 'Bookings',
    segment: 'bookings',
    categoryKey: 'venue.book',
    messageKey: 'nav.bookings',
    permission: 'permission.reservation.manage',
    task: 'TASK-054',
  },
  /*
   * P76 · `HOME-5` "business fulfils/redeems": the gifts bought for this
   * business's products and the counter's redeem form. Its own permission
   * (`permission.gift.redeem`) rather than the catalogue's, because the people
   * at the counter — Customer Service, Restaurant Host — do not edit products
   * (PRD §12 q466).
   */
  {
    label: 'Gifts',
    segment: 'gifts',
    messageKey: 'nav.gifts',
    permission: 'permission.gift.redeem',
    task: 'TASK-076',
  },
  {
    label: 'Reviews',
    segment: 'reviews',
    messageKey: 'nav.reviews',
    permission: 'permission.business.edit',
  },
  /*
   * Q&A is **ungated**, and that is what its routes ask (P83d).
   *
   * Feature map §20 puts "Answer" in the Business/Organizer column, but
   * answering a question is a thing any account may do from the listing's own
   * page: `POST /qa/questions/:id/answers` carries no `@Requires()` and no
   * `@RequiresPermission()`, and what distinguishes the shop's answer is the
   * role label derived when it is read. So a node naming, say,
   * `permission.business.edit` would tell a Customer Service staffer they may
   * not do something they demonstrably may — P55's rule that a nav permission
   * must be what its routes actually ask. What this screen adds over the
   * consumer page is the thing a business needs and a visitor does not:
   * everything that has been asked, with the unanswered ones first.
   */
  {
    label: 'Questions',
    segment: 'qa',
    messageKey: 'nav.qa',
    permission: null,
    task: 'TASK-083d',
  },
  {
    label: 'Team',
    segment: 'team',
    messageKey: 'nav.team',
    permission: 'permission.team.manage',
  },
  {
    label: 'Verification',
    segment: 'verification',
    messageKey: 'nav.verification',
    permission: 'permission.business.edit',
  },
  /*
   * TASK-295 · `BIZ-12` D: the seller permits (FDA LTO, Mayor's permit) a
   * business files once, beside its verification, over
   * `/businesses/:id/permits` — every route of which asks
   * `permission.business.edit`. A product's own certifications are on its
   * editor, under the catalogue's permission.
   */
  {
    label: 'Permits',
    segment: 'permits',
    messageKey: 'nav.permits',
    permission: 'permission.business.edit',
    task: 'TASK-295',
  },
  {
    label: 'Billing',
    segment: 'billing',
    messageKey: 'nav.billing',
    permission: 'permission.billing.manage',
  },
  {
    label: 'Activity',
    segment: 'activity',
    messageKey: 'nav.activity',
    permission: 'permission.business.edit',
  },
  {
    label: 'Settings',
    segment: 'settings',
    messageKey: 'nav.settings',
    permission: null,
  },

  /*
   * P89 · `HOME-6`, `ANA-1`: §34's Business dashboard over
   * `GET /businesses/:id/analytics`, which asks `permission.business.analytics`
   * at the business. Built ahead of the rest of Phase 4 because the read model
   * it draws shipped with TASK-089a.
   */
  {
    label: 'Analytics',
    segment: 'analytics',
    messageKey: 'nav.analytics',
    permission: 'permission.business.analytics',
    task: 'TASK-089b',
  },

  /* ------------------------------------------------- Phase 4 (`TASK-093`) */

  /*
   * P93a · `ADS-1`, `ADS-2` (feature map §26 "Campaign wizard & analytics",
   * "Buy"): campaigns, promotions and who pays. Drawn on
   * `permission.marketing.manage`, which is what the campaign and promotion
   * routes ask; the section's Billing tab asks `permission.billing.manage`
   * like its routes do, and is linked from Billing so a Billing Only member
   * reaches it without this node (`lib/ads-nav.ts`).
   */
  {
    label: 'Ads',
    segment: 'ads',
    messageKey: 'nav.ads',
    permission: 'permission.marketing.manage',
    task: 'TASK-093a',
  },
  /*
   * P93b · `SVC-1` (feature map §21): Request a Quote's leads, Nearby Jobs,
   * appointments, response figures and settings, over P80's
   * `/businesses/:id/services/*`. Every one of those routes asks
   * `permission.inbox.manage` at the business — §24 files "leads and quote
   * requests" under the inbox, and it is the permission whose `gates` include
   * `raq` — so a Customer Service member works the quotes and a Marketing
   * member does not. The sub-pages are `lib/quotes-nav.ts`.
   */
  {
    label: 'Quotes',
    segment: 'quotes',
    categoryKey: 'raq',
    messageKey: 'nav.quotes',
    permission: 'permission.inbox.manage',
    task: 'TASK-093b',
  },
  /*
   * P93c · `INT-1`, `MON-3`: P91a's Developer portal (`/businesses/:id/developer/*`,
   * which asks `permission.developer.manage`) — applications, keys, OAuth
   * clients, usage, webhooks and the tiers on sale. Its Billing tab also opens
   * on `permission.billing.manage` (who pays, the invoices), reached from the
   * account's Billing section; the sub-pages are `lib/developer-nav.ts`.
   */
  {
    label: 'Developer',
    segment: 'developer',
    messageKey: 'nav.developer',
    permission: 'permission.developer.manage',
    task: 'TASK-093c',
  },
  /*
   * P81b · `RST-1`: the Restaurant Suite's own table book (feature map §22
   * rows 1, 2 and 4) — the book and its day, the settings, shifts, seating
   * areas and booking links, the waitlist queue and the kiosks.
   *
   * Not the Bookings node above, which is an *event's* venue request (§22's
   * last row). The two share a permission and nothing else: one is a guest
   * asking for a table, the other an organizer asking to hold the room.
   *
   * One node rather than three, though the feature map gives the waitlist and
   * the kiosk rows of their own, because all three ask
   * `permission.reservation.manage` and one person works them in one shift.
   * The sub-pages are `lib/reservation-nav.ts`.
   */
  {
    label: 'Reservations',
    segment: 'reservations',
    categoryKey: 'reservations',
    messageKey: 'nav.reservations',
    permission: 'permission.reservation.manage',
    task: 'TASK-081b',
  },
  /*
   * P98b · `RST-3` (feature map §22 row 5, "Menu & ordering", Business column
   * "Configure/integrate"): menus, sections and dishes, Menu Vision's drafts
   * and the ordering links, over P98a's routes — every one of which asks
   * `permission.menu.manage` at the business, the key the Owner, Manager and
   * Restaurant Host hold. Its own node rather than a Reservations tab because
   * its routes ask a different permission (P55: a node names what its routes
   * ask). The sub-pages are `lib/menus.ts`'s `MENU_TABS`.
   */
  {
    label: 'Menus',
    segment: 'menus',
    categoryKey: 'reservations',
    messageKey: 'nav.menus',
    permission: 'permission.menu.manage',
    task: 'TASK-098b',
  },
  /*
   * P99c · `AIP-1` (feature map §23 "Enable & configure"): the AI
   * receptionist's settings, its dedicated number, the call log and its
   * figures, over P99a's `/businesses/:id/receptionist` — every one of which
   * asks `permission.reservation.manage` at the business, the key whose
   * `gates` carry `receptionist`. Its own node rather than a Reservations tab,
   * though the permission is the same, because the receptionist answers any
   * business's phone and not only a restaurant's (lead qualification, project
   * questions); and "AI Receptionist ▸ Calls" is where the seeded
   * `business.receptionist_message` copy sends the owner. The sub-pages are
   * `lib/receptionist.ts`'s `RECEPTIONIST_TABS`.
   */
  {
    label: 'AI Receptionist',
    segment: 'receptionist',
    categoryKey: 'receptionist',
    messageKey: 'nav.receptionist',
    permission: 'permission.reservation.manage',
    task: 'TASK-099c',
  },
  /*
   * P82b · `PAGE-1`, feature map §25 rows 2 and 3: what a business publishes on
   * its own page and what it shows of its past work.
   *
   * Two nodes rather than one, though both ask `permission.marketing.manage`
   * and §38's Marketing role is described as "Posts, portfolio, branding, ads"
   * in one breath. A post has a schedule, an expiry and a moderation state and
   * is read in a queue; an album is a gallery that is reordered. One screen
   * holding both would be two screens sharing a heading.
   *
   * Retasked from TASK-093, which is where the `Posts` node sat while the
   * routes behind it did not exist. Neither node is `@Requires`-gated: §29's
   * matrix sells no posts tier (PRD §12 q545), and the portfolio's
   * `@Requires('portfolio')` is asked by the API on the write — so the screens
   * are drawn and the write answers, the P81b rule.
   */
  {
    label: 'Posts',
    segment: 'posts',
    messageKey: 'nav.posts',
    permission: 'permission.marketing.manage',
    task: 'TASK-082b',
  },
  {
    label: 'Portfolio',
    segment: 'portfolio',
    categoryKey: 'portfolio',
    messageKey: 'nav.portfolio',
    permission: 'permission.marketing.manage',
    task: 'TASK-082b',
  },
  /*
   * P77 · `CS-8`, `PAY-3` "Receive payouts" (feature map §28): the cost-share
   * payouts a venue is owed and was paid, beside the payout account on Billing
   * and under the same permission. Built ahead of the rest of Phase 4, as Gifts
   * was. It has no ticket half: tickets are an organizer's and are paid to
   * them, never to the venue (TASK-093d, PRD §12 q836); dues are TASK-103.
   */
  {
    label: 'Money',
    segment: 'money',
    messageKey: 'nav.money',
    permission: 'permission.billing.manage',
    task: 'TASK-077',
  },
  /*
   * TASK-106g · `MON-3` (feature map §39 "Apply for certification, pay monthly
   * membership, accept referred jobs, report job value"): the Certified Partner
   * Program over P106a/b's routes, every one of which asks
   * `permission.billing.manage` at the business (PRD §12 q1100) — applying
   * commits the business to a membership and a commission. So Billing Only
   * works it, the way it works Money. Named exactly what the seeded
   * `business.partner_payment_failed` copy tells the member to open. The
   * sub-pages are `lib/certified-nav.ts`.
   */
  {
    label: 'Certified Partner',
    segment: 'certified',
    messageKey: 'nav.certified',
    permission: 'permission.billing.manage',
    task: 'TASK-106g',
  },
  /*
   * TASK-106p · `MON-4` (feature map §39 "Affiliate link generation for
   * businesses"): P106c's dashboard routes ask two permissions (PRD §12
   * q1114) — applying and the earnings `permission.billing.manage`, the links
   * and the standing `permission.marketing.manage` — so two nodes, each named
   * after what its routes ask (the TASK-054 rule). An owner sees both; Billing
   * Only the program, Marketing the links. `lib/affiliate-view.ts` holds both
   * keys so a test can hold each node to its routes.
   */
  {
    label: 'Affiliate program',
    segment: 'affiliate',
    messageKey: 'nav.affiliate',
    permission: 'permission.billing.manage',
    task: 'TASK-106p',
  },
  {
    label: 'Affiliate links',
    segment: 'affiliate-links',
    messageKey: 'nav.affiliateLinks',
    permission: 'permission.marketing.manage',
    task: 'TASK-106p',
  },
  /*
   * TASK-106r · `MON-3` (feature map §39 "Data licensing": Enterprises
   * "Request dataset / license"): P106d's routes read on
   * `permission.business.analytics` and commit on `permission.billing.manage`
   * (PRD §12 q1121), but both halves act on one record only the read can
   * show, so one node, drawn on the read, with the writes drawn for members
   * who also hold billing (`lib/data-licensing-view.ts`). Billing Only reads
   * nothing here and gets no node (q1145).
   */
  {
    label: 'Data licensing',
    segment: 'data-licensing',
    messageKey: 'nav.dataLicensing',
    permission: 'permission.business.analytics',
    task: 'TASK-106r',
  },
  /*
   * TASK-107f · `MON-4` (feature map §39 "White-label / multi-brand
   * deployments … Brand admin"): the brands this business operates — their
   * domains, theme, feature set, revenue and the operator's share — over
   * P107a/b/i's `/businesses/:id/brands/*`, every one of which asks
   * `permission.brand.manage` at the business (Owner and Administrator by
   * derivation, PRD §12 q1174). Drawn for every holder, as Certified Partner
   * is: a business that operates no brand reads an empty list and who
   * registers one (`lib/brands-view.ts`).
   */
  {
    label: 'White-label brands',
    segment: 'brands',
    messageKey: 'nav.brands',
    permission: 'permission.brand.manage',
    task: 'TASK-107f',
  },
  /*
   * TASK-107k · `MON-4` (feature map §39 "Third-party technology / SDK
   * licensing": Third parties "Partner console"): the SDK licences JEIGER
   * issued this business — their keys, usage and bills — over TASK-107c/d's
   * `/businesses/:id/sdk/licences/*`. The licences, keys and usage ask
   * `permission.developer.manage` (q1189) and the bills
   * `permission.billing.manage` (ADR-173); one record, so one node on the
   * first, with the bills' writes drawn for members who also hold billing
   * (`lib/sdk-view.ts`). Billing Only gets no node (PRD §12 q1201).
   */
  {
    label: 'SDK licences',
    segment: 'sdk',
    messageKey: 'nav.sdk',
    permission: 'permission.developer.manage',
    task: 'TASK-107k',
  },
];

export const NAV_NODES: readonly NavNode[] = SECTIONS.map((section) => {
  const node: NavNode = {
    label: section.label,
    segment: section.segment,
    messageKey: section.messageKey,
    task: section.task ?? THIS_TASK,
    built: isBuilt(section.task ?? THIS_TASK),
    permission: section.permission,
  };
  return section.categoryKey === undefined
    ? node
    : Object.assign(node, { categoryKey: section.categoryKey });
});

/** The nodes this prompt actually implements — what `e2e/a11y.spec.ts` sweeps. */
export const BUILT_NODES: readonly NavNode[] = NAV_NODES.filter((node) => node.built);

/**
 * Whether a membership may *read* a section.
 *
 * Presentation only — see the header. The name says "here" because the
 * permission list it is given is the one resolved at this listing; passing a
 * flattened platform-wide list would silently draw a chain's whole navigation
 * at a branch where the person is only a Manager.
 */
export function canHere(permissions: readonly string[], permission: PermissionKey | null): boolean {
  if (permission === null) return true;
  return permissions.includes(permission);
}

/**
 * The sections this membership may see, in order.
 *
 * `refused` (TASK-242): the `TAX-4` keys this listing's categories are not
 * eligible for; a section for one of them is left out. Empty — the flag off,
 * or nothing refused — draws by permission alone.
 */
export function visibleNodes(
  permissions: readonly string[],
  refused: readonly CategoryEligibilityKey[] = [],
): readonly NavNode[] {
  return NAV_NODES.filter(
    (node) =>
      canHere(permissions, node.permission) &&
      (node.categoryKey === undefined || !refused.includes(node.categoryKey)),
  );
}

/** The `TAX-4` keys the sections are for, each once — what the layout asks `can()`. */
export const SECTION_CATEGORY_KEYS: readonly CategoryEligibilityKey[] = [
  ...new Set(
    NAV_NODES.flatMap((node) => (node.categoryKey === undefined ? [] : [node.categoryKey])),
  ),
];

/** A refusal the sidebar acts on: the listing's category's, or the capability's flag. */
const HIDING_REASONS: ReadonlySet<string> = new Set(['mode', 'flag']);

/**
 * The `TAX-4` keys to leave out, from one `/me/can` batch (TASK-242, PRD §12
 * q1349 and its revision).
 *
 * A `mode` or `flag` refusal leaves a section out. **A failed read leaves
 * nothing out**: the SDK answers an unreachable API with `{ allowed: false,
 * reason: 'flag' }` for every key, which is a flag refusal in shape.
 * `venue.book` has no flag gating it, so a real answer always holds at least
 * one decision of another shape; a batch with none is treated as a failed
 * read, because a missing screen is worse than an extra one.
 */
export function refusedOf(
  decisions: Partial<Record<FeatureKey, Decision>>,
): CategoryEligibilityKey[] {
  const reached = SECTION_CATEGORY_KEYS.some((key) => {
    const decision = decisions[key];
    return decision !== undefined && (decision.allowed || decision.reason !== 'flag');
  });
  if (!reached) return [];
  return SECTION_CATEGORY_KEYS.filter((key) => {
    const decision = decisions[key];
    return decision !== undefined && !decision.allowed && HIDING_REASONS.has(decision.reason);
  });
}

/** The node a path is under, or `undefined` for a path outside the tree. */
export function nodeForSegment(segment: string): NavNode | undefined {
  return NAV_NODES.find((node) => node.segment === segment);
}
