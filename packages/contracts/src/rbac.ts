/**
 * The role and permission catalogue (`CFG-2`, `AUTH-7`).
 *
 * The same arrangement as `CONFIG_KEYS` and `FLAG_KEYS`: this file is not the
 * `roles` / `permissions` / `role_permissions` tables, it is the **set of rows
 * those tables may hold**. A permission exists because a route asks for it, so
 * it ships with that route; a role exists because feature map §38 or §10 names
 * it, so the list is fixed here and seeded from here. An uncatalogued key is
 * refused by `/admin/roles`, which is what stops a typo from creating a role
 * that looks granted and permits nothing.
 *
 * Three rules keep it honest.
 *
 * 1. **Nothing here is unsourced.** Every role is named verbatim by feature map
 *    §38 (the sixteen internal roles, the eight-step business ladder) or §10
 *    (the six organizer roles), and every permission names the feature-map row
 *    whose verb it is. The two the P13 prompt writes out —
 *    `permission.group.edit` and `permission.event.cancel` — are here under
 *    those exact names.
 *
 * 2. **`mutating` is the whole of the Read-only Auditor.** §38's last internal
 *    role is "Read-only Auditor", and the acceptance criterion is that it
 *    cannot mutate anything. Rather than hand-listing what it may hold — a list
 *    that would go stale the first time somebody adds a permission and forgets
 *    it — the role is **derived**: every internal-scoped permission whose
 *    `mutating` flag is false, and nothing else. A new mutating permission is
 *    therefore outside the auditor's grant the moment it is catalogued, with
 *    nothing to remember.
 *
 * 3. **`gates` is derived, and only where it is unambiguous.** PDD §6 step 5 is
 *    `rbac.allows(ctx.roles, key)` — it takes a *`FeatureKey`* — while roles are
 *    written in a different vocabulary, and nothing in the design documents
 *    maps one to the other. This is the same gap `FLAG_KEYS.gates` closes for
 *    step 1, and it is closed the same way: a permission lists the feature keys
 *    it governs, populated only where the key's audience is **exclusively
 *    `business`** and feature map §38's ladder plainly says which team member
 *    may act. Every consumer- or organizer-reachable key is left ungated,
 *    because JEIGER consumers hold no roles at all and a gate nobody can
 *    satisfy is a capability nobody can use. See PRD §12 question 30 and
 *    `docs/adr/ADR-020-rbac-and-impersonation.md`.
 *
 * **Scope.** A role is granted at a scope: an internal role platform-wide, a
 * business role on one business, an organizer role on one group, a network role
 * on one network — `user_roles(user_id, role_id, scope_id NULL)`. A NULL
 * `scope_id` means *every* scope, which is what makes the Super Admin work
 * everywhere without a special case in the resolver.
 */

import { z } from 'zod';
import { FEATURE_KEY_META, type FeatureKey } from './feature-keys.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Scopes
 * ---------------------------------------------------------------------------
 */

/**
 * `roles.scope` — the four the P13 prompt names.
 *
 * `internal` is the platform's own staff (feature map §38), `business` a
 * business account's team (§38's ladder, §27 multi-location), `group` a
 * Meetup-style group's organizers (§10) and `network` a Pro Network's admins
 * (§27). They are separate rather than one list because the *subject* of the
 * grant differs: a business role is meaningless without a business id, and an
 * internal role is meaningless with one.
 */
export const ROLE_SCOPES = ['internal', 'business', 'group', 'network'] as const;
export const RoleScopeSchema = z.enum(ROLE_SCOPES);
export type RoleScope = z.infer<typeof RoleScopeSchema>;

/*
 * ---------------------------------------------------------------------------
 * Permissions
 * ---------------------------------------------------------------------------
 */

/**
 * The dashboard sections a business team member's access can be narrowed to —
 * feature map §38's "per-module access".
 *
 * A closed list, because it is rendered as a set of checkboxes and a string
 * invented at a call site would name a module nothing checks. Each entry is
 * exactly one business-scoped permission's `module`, asserted by the matrix
 * test, so a module and the permission it narrows cannot drift apart.
 */
export const BUSINESS_MODULES = [
  'listing',
  'products',
  'inbox',
  'reservations',
  'menu',
  'gifts',
  'marketing',
  'analytics',
  'billing',
  'team',
  // P91: the developer portal — API applications, keys and OAuth clients.
  'developer',
  // P107a: a white-label brand the business operates — theme, domains, feature set.
  'brand',
] as const;
export const BusinessModuleSchema = z.enum(BUSINESS_MODULES);
export type BusinessModule = z.infer<typeof BusinessModuleSchema>;

export interface PermissionDefinition<TKey extends string = string> {
  /** `permission.<domain>.<verb>`, as the P13 prompt writes them. */
  readonly key: TKey;
  readonly label: string;
  readonly description: string;
  /**
   * Whether holding this permission lets the holder *change* something.
   *
   * The Read-only Auditor is every internal permission with this false, so the
   * flag is load-bearing rather than documentation: getting it wrong on a new
   * permission grants the auditor a mutation, and the matrix test says so.
   */
  readonly mutating: boolean;
  /** Which role scopes may hold it. A role may hold nothing outside its scope. */
  readonly scopes: readonly RoleScope[];
  /**
   * The `FeatureKey`s this permission governs in PDD §6 step 5. Empty for every
   * permission that governs a surface with no feature key of its own — which is
   * most of them. See rule 3 in the header.
   */
  readonly gates: readonly FeatureKey[];
  /**
   * The dashboard section this permission is reached through, for a
   * business-scoped permission and nothing else.
   *
   * It is what makes feature map §38's "per-module access" enforceable rather
   * than decorative: a grant listing `['inbox']` narrows the role to the
   * permissions whose module is `inbox`, and a permission with no module — every
   * internal and group one — cannot be narrowed because there is no section to
   * tick.
   */
  readonly module?: BusinessModule;
  /** Which feature-map row the verb comes from — checked by review. */
  readonly source: string;
}

/** Identity, pinning the literal key so `PermissionKey` is a closed union. */
function permission<const TKey extends string>(
  definition: PermissionDefinition<TKey>,
): PermissionDefinition<TKey> {
  return definition;
}

const INTERNAL: readonly RoleScope[] = ['internal'];
const BUSINESS: readonly RoleScope[] = ['business'];
const GROUPS: readonly RoleScope[] = ['group', 'network'];

/*
 * The platform's own consoles — feature map §38 and §1, one permission per
 * console verb. Read and write are separate keys throughout, because that split
 * *is* the Read-only Auditor.
 */
const internalPermissions = [
  permission({
    key: 'permission.admin.access',
    label: 'Open the admin console',
    description: 'Reach the Super Admin surface at all. Every internal role holds it.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §38 (internal admin roles); §40 Super Admin navigation',
  }),
  permission({
    key: 'permission.config.read',
    label: 'Read central settings',
    description: 'View the configuration catalogue and every stored override.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §38 ("Central settings")',
  }),
  permission({
    key: 'permission.config.edit',
    label: 'Change central settings',
    description: 'Set or clear a configuration override at any scope.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §38 ("Central settings")',
  }),
  permission({
    key: 'permission.flag.read',
    label: 'Read feature flags',
    description: 'View flag states, rollout percentages and targeting rules.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §37 ("Feature flags & experiments"); §38',
  }),
  permission({
    key: 'permission.flag.edit',
    label: 'Change feature flags',
    description: 'Enable, disable, roll out or target a feature flag.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §37; §38',
  }),
  permission({
    key: 'permission.role.read',
    label: 'Read roles and grants',
    description: 'View the role catalogue, the permission matrix and who holds what.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §38 ("Roles & permissions")',
  }),
  permission({
    key: 'permission.role.assign',
    label: 'Grant and revoke roles',
    description: 'Give a user a role at a scope, or take one away.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §38 ("Roles & permissions"); PRD CFG-2',
  }),
  permission({
    key: 'permission.audit.read',
    label: 'Read the admin audit log',
    description: 'Search the append-only record of every administrative action.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §38 ("Immutable audit log of every admin action")',
  }),
  permission({
    key: 'permission.eligibility.read',
    label: 'Read eligibility rules',
    description: 'View the country and age rules that gate capabilities.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §1 ("Geo availability manager; age & eligibility rules engine")',
  }),
  permission({
    key: 'permission.eligibility.edit',
    label: 'Change eligibility rules',
    description: 'Create, amend or remove a country or age eligibility rule.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §1; PRD AUTH-7 ("set country/age eligibility")',
  }),
  permission({
    key: 'permission.location.read',
    label: 'Read the geo database',
    description:
      'View the location hierarchy, boundaries, featured cities, unsupported locations, ' +
      'service areas and the regional availability rules.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §4 ("Geo database CRUD …"); §40 "Locations"',
  }),
  permission({
    key: 'permission.location.edit',
    /*
     * Separate from `permission.eligibility.edit` even though both write PDD §6
     * step 2. An eligibility rule is a legal or age decision about *people*; a
     * geo feature rule is a market-availability decision about a *place*, and
     * the two are written by different desks — the first by whoever answers to
     * a regulator, the second by whoever launches a city. Neither is held by
     * any of feature map §38's sixteen named roles beyond Super Admin, so both
     * reach the console the same way and the Read-only Auditor gets the read
     * half by derivation.
     */
    description:
      'Create, amend or remove a location, upload a boundary, mark a city featured or a ' +
      'location unsupported, edit a service area, and set regional feature availability.',
    label: 'Change the geo database',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source:
      'Feature map §4 ("neighborhood polygons, featured cities, unsupported locations, overrides"); PRD GEO-1',
  }),
  permission({
    key: 'permission.taxonomy.read',
    label: 'Read the taxonomy',
    description:
      'View the category hierarchy, topics, the attribute schema and the per-category feature ' +
      'eligibility rules.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §3 ("Category CRUD …", "Topic CRUD …"); §40 "Businesses ▸ Categories"',
  }),
  permission({
    key: 'permission.taxonomy.edit',
    /*
     * One permission for four tables, unlike location/eligibility which are
     * deliberately split. The split there exists because a market decision and
     * a legal decision are made by different desks; a category, its attributes,
     * its topics and what it is eligible for are one desk's work and one
     * console's screen, and separating them would produce a role that can add a
     * category but not the attributes that make it usable.
     */
    label: 'Change the taxonomy',
    description:
      'Create, amend, disable or merge a category, topic, attribute group, attribute or option, ' +
      'and set which capabilities a category is eligible for.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD TAX-1, TAX-2, TAX-3, TAX-4; feature map §3, §40',
  }),
  permission({
    key: 'permission.catalog.read',
    label: 'Read the content catalogs',
    description:
      'View the profile field catalogue and the curated lists — prompts, interests, Opening ' +
      'Moves, qualities, causes, "Looking to", Question Game, snooze statuses, report reasons.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §3 (profile field catalog manager), §35 (Content CMS); §40 "Profiles"',
  }),
  permission({
    key: 'permission.catalog.edit',
    /*
     * Separate from `permission.taxonomy.edit` because §40 puts them under
     * different consoles — "Profiles ▸ Field Catalog / Prompts & Opening Moves"
     * against "Businesses ▸ Categories/Attributes" — and because the copy in
     * these rows is user-facing product writing, which is a content desk's job
     * rather than a taxonomy one.
     */
    label: 'Change the content catalogs',
    description:
      'Edit a profile field’s options, visibility, limits, region rules and premium flag, and ' +
      'write or retire an item in any content catalogue.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD PROF-3; feature map §2, §3, §35, §40',
  }),
  permission({
    key: 'permission.search.read',
    /*
     * Read covers two screens that look unrelated and are not: §40's
     * "Discovery ▸ Search / Filters / Featured" console, and §5's "Query
     * analytics dashboard". They are one permission because the second is
     * unreadable without the first — a top-queries table means nothing to
     * somebody who cannot see which synonyms and index rules produced it.
     *
     * Non-mutating, so the Read-only Auditor holds it by derivation.
     */
    label: 'Read the search configuration',
    description:
      'View synonyms, typo tolerance, index rules, editorial featured slots and the query-analytics dashboard.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD SRCH-1, SRCH-5; feature map §5, §40 (Discovery)',
  }),
  permission({
    key: 'permission.search.edit',
    /*
     * Deliberately not folded into `permission.taxonomy.edit`, although a
     * filter *is* an attribute. The taxonomy decides what a business can say
     * about itself; this decides what the platform shows and in what order —
     * including a paid-looking placement — and §40 puts them under different
     * consoles for that reason. It also carries the reindex trigger, which is
     * a cluster-wide operation rather than a row edit.
     */
    label: 'Change the search configuration',
    description:
      'Edit synonyms, typo tolerance and index rules, pin or retire an editorial featured slot, and trigger a reindex.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD SRCH-1, SRCH-5; feature map §5 (Super Admin column), §40 (Discovery)',
  }),
  permission({
    key: 'permission.feed.read',
    /*
     * Its own pair rather than `permission.config.*`, although the masonry
     * rules are `config` rows — the argument `permission.search.*` makes and
     * the same evidence: §40 gives *Home Feed* its own console
     * (`Masonry Rules ├ Featured Products ├ Card Actions`), and
     * `permission.config.edit` is "set or clear a configuration override at any
     * scope", which is the whole platform. A person tuning the home page's
     * ranking should not thereby hold the password policy.
     *
     * Non-mutating, so the Read-only Auditor holds it by derivation.
     */
    label: 'Read the home feed rules',
    description:
      'View the masonry ranking weights, the featured interleave, the seed rotation, the column ladder and the list of featured products.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD HOME-7; feature map §6 (Super Admin column), §40 (Home Feed)',
  }),
  permission({
    key: 'permission.feed.edit',
    /*
     * The write half. It changes what every visitor's home page shows and in
     * what order, which is why it is separated from reading it at all.
     *
     * It deliberately does **not** carry "feature this product": paid
     * placement is `masonry.featured.buy`, a plan entitlement checked against
     * the owning business's limit, and an administrator flipping the column
     * from here would be the placement with nothing paid. The console lists
     * featured products; it does not create them. ADR-027, ADR-030.
     */
    label: 'Change the home feed rules',
    description:
      'Edit the masonry ranking weights, featured ratio, freshness and proximity scales, seed rotation, column ladder and paging bounds.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD HOME-7; feature map §6 (Super Admin column), §40 (Home Feed)',
  }),
  permission({
    key: 'permission.cms.read',
    /*
     * P90 · `CMS-1`. §40's CMS node had named `permission.marketing.manage`
     * since P31 — a **business**-scoped key, which no operator can hold at the
     * internal scope, so the node was invisible to everybody (P55's trap). The
     * CMS is the platform's own copy, not a business's marketing.
     *
     * Its own pair, the `permission.feed.*` argument: §35's column is "Super
     * Admin" and names no desk, so neither half is granted to any role
     * explicitly — the Super Admin holds both by derivation and the Read-only
     * Auditor this one (PRD §12 q725 records which desk should).
     */
    label: 'Read the CMS',
    description:
      'View every page, legal document, homepage band, navigation menu, announcement and SEO entry — drafts, revisions and acceptance counts.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD CMS-1; feature map §35, §40 (CMS)',
  }),
  permission({
    key: 'permission.cms.manage',
    label: 'Edit and publish the CMS',
    description:
      'Write drafts, publish, unpublish, restore and delete CMS documents — including the legal documents every account is asked to accept.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD CMS-1; feature map §35, §40 (CMS)',
  }),
  permission({
    key: 'permission.notification.read',
    label: 'Read notification templates',
    description: 'View the template catalogue and every stored version.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §32 (template manager); §38',
  }),
  permission({
    key: 'permission.notification.edit',
    label: 'Edit notification templates',
    description: 'Write or retire a template version for a channel and locale.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §32; §38',
  }),
  permission({
    key: 'permission.campaign.send',
    label: 'Send marketing campaigns',
    description:
      'Send an email and push campaign to every account in a country or a city that opted in to marketing. ' +
      'Reading campaigns is permission.notification.read.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §35 row 6, §40 (Notifications ▸ Campaigns); PRD §12 q731, q741',
  }),
  permission({
    key: 'permission.user.read',
    label: 'Search and view accounts',
    description: 'The support console: find an account by id, phone or address and read its state.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §38 ("Customer support console: user search (ID/phone/email)")',
  }),
  permission({
    key: 'permission.support.manage',
    label: 'Work support requests',
    description:
      'Take, return and close requests in the support queue. Reading the queue is the support console’s floor, `permission.user.read`.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §39 ("support-tier routing (priority queue SLA)"), §38; TASK-092g',
  }),
  permission({
    key: 'permission.user.suspend',
    label: 'Suspend and lift a suspension',
    description: 'Put an account out of use temporarily, with a reason, and reverse it.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §1 ("Suspend, ban, unban, reinstate"); PRD AUTH-7',
  }),
  permission({
    key: 'permission.user.ban',
    label: 'Ban and unban',
    description: 'End an account’s access, with a reason, and reverse it.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §1; PRD AUTH-7',
  }),
  permission({
    key: 'permission.user.reinstate',
    label: 'Reinstate an account',
    description: 'Return a suspended or banned account to active, with a reason.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §1; PRD AUTH-7',
  }),
  permission({
    key: 'permission.user.impersonate',
    label: 'Impersonate a user',
    description:
      'Open a short-lived, banner-flagged session as another account. Requires a reason and is ' +
      'audited at both ends.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §1 ("Secure admin impersonation with audit"); PRD AUTH-7',
  }),
  permission({
    key: 'permission.user.data_request',
    label: 'Handle data-subject requests',
    description: 'Work the export, erasure and account-recovery queue.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §1 ("Subject-access-request manager"); §38 support console',
  }),
  permission({
    key: 'permission.business.read',
    label: 'Read the business console',
    description:
      'Read every listing, product, submission, report, closure request and verification in ' +
      '§40’s Businesses section, including listings and products that are not published.',
    /*
     * Non-mutating, so the Read-only Auditor holds it by derivation — which is
     * the reason it exists as its own key rather than being folded into
     * `permission.business.verify`. §40 gives the Businesses console its own
     * section, and a console nobody may read without also being able to approve
     * claims is a console with one audience.
     */
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §40 ("Businesses ├ All/Pending/Claimed …"); §7, §8',
  }),
  permission({
    key: 'permission.business.verify',
    label: 'Verify and administer businesses',
    /*
     * P19 widened this description and not the key. Feature map §7 and §8 give
     * the *same* Super Admin column the claim queue, the submission queue, the
     * duplicate and edit-review queues, closure approval, name-change approval
     * and the holiday-template editor, and §38 gives all of it to one role.
     * A second key would be a second role nobody named.
     */
    description:
      'Approve or reject business claims, submissions, name changes, closures and licence ' +
      'verification; work the duplicate, fraud, edit-review and product-moderation queues; ' +
      'edit any listing and maintain the holiday templates the hours engine applies.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source:
      'Feature map §7 (hours engine, closures, badges, products), §8 (add/claim/verification/reports), §40 ("Businesses ├ … ├ Products"); §38 role "Business Verification"',
  }),
  permission({
    key: 'permission.content.moderate',
    label: 'Moderate content',
    description: 'Work the content moderation queue and act on reported media and posts.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §31 (Trust, Safety & Moderation); §38 role "Content Moderator"',
  }),
  permission({
    key: 'permission.badge.manage',
    label: 'Grant and revoke badges',
    description:
      'Approve and revoke profile badges — Elite, Meetup+, Super Organizer and the two ' +
      'verification badges. Every decision carries a reason and writes admin_audit.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    /*
     * Its own permission rather than `permission.user.*` or
     * `permission.content.moderate`, because §40 files badges under
     * **Users ▸ Elite/Recognitions** and §16 gives that console its own
     * "approve/revoke" — a recognition decision, not an enforcement one. A
     * moderator who can remove a photo should not thereby be able to hand out
     * Elite, and support who can suspend an account should not be able to take
     * a badge off it.
     */
    source:
      'Feature map §2 ("Badge manager"), §16 ("approve/revoke"), §40 (Users ▸ Elite/Recognitions); PROF-5',
  }),
  permission({
    key: 'permission.review.moderate',
    label: 'Moderate reviews',
    description: 'Act on reported reviews, recommendations and ratings.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §16, §31; §38 role "Review Moderator"',
  }),
  permission({
    key: 'permission.case.read',
    label: 'Read moderation cases',
    description:
      'Open the case console and read a case, its evidence, its actions and an account’s ' +
      'moderation history. Reading only — acting on a case is `permission.case.work`.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    /*
     * Its own key rather than folding the console's reads into
     * `permission.case.work`, and the reason is the reason every other
     * read/write pair in this catalogue is split: the Read-only Auditor is
     * *derived* from the `mutating` flag, and an auditor who cannot read the
     * moderation queue cannot audit the thing §38 most wants audited. Customer
     * Support holds it too — §38 puts "moderation history" in the support
     * console — without holding any power to decide a case.
     */
    source: 'Feature map §31 (case model), §38 ("Customer support console: … moderation history")',
  }),
  permission({
    key: 'permission.case.work',
    label: 'Work a moderation queue',
    description:
      'Assign, annotate, escalate and decide a case — in the queues the holder’s other ' +
      'permissions open, and no others. The entry ticket to the case console.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    /*
     * The middle of a three-level split, and the level that makes feature map
     * §38's four moderation roles one console instead of four.
     *
     * `permission.case.read` opens the door, this key lets somebody act, and
     * *which* cases they may act on is the case's **queue** — `content` asks
     * for `permission.content.moderate`, `reviews` for
     * `permission.review.moderate`, `business` for `permission.business.verify`
     * and `trust_safety` for `permission.case.manage`. So a Review Moderator
     * holding this key still cannot touch a reported photo, and a Content
     * Moderator cannot open a case about an account.
     *
     * It exists rather than being folded into `permission.case.manage` because
     * a route has to name *one* mutating permission for
     * `admin-routes.e2e.test.ts` to check, and the only permission all four
     * moderation roles can share is one that grants nothing on its own.
     */
    source:
      'Feature map §31 ("Moderation queue, routing, escalation, tiered review"); §38 roles "Content Moderator", "Review Moderator", "Business Verification", "Trust & Safety"',
  }),
  permission({
    key: 'permission.case.manage',
    label: 'Work Trust & Safety cases',
    description:
      'The `trust_safety` queue — cases about accounts, groups, events, calls and gifts — ' +
      'plus the account restrictions and the appeal decisions. Trust & Safety’s own desk.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    /*
     * Narrowed by P25 from "own reports, cases, enforcement actions and
     * appeals" to the queue and the two powers that are only ever Trust &
     * Safety's: restricting an account, and deciding an appeal. The rest of
     * what the old wording covered is `permission.case.read` and
     * `permission.case.work`, which three other roles hold. Nothing was
     * widened — Trust & Safety holds all three.
     */
    source: 'Feature map §31; §38 role "Trust & Safety"',
  }),
  permission({
    key: 'permission.ad.read',
    label: 'Read the advertising consoles',
    description:
      'Advertisers, campaigns, promotion packages, the review queue and the auction rules. ' +
      'Reading only; deciding is `permission.ad.manage`.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    // P79: the P55 split — a non-mutating key is what lets the derived
    // Read-only Auditor see §40's Advertising section at all.
    source: 'Feature map §26, §40 (Advertising); P55 (read/manage split)',
  }),
  permission({
    key: 'permission.ad.manage',
    label: 'Administer advertising',
    description: 'Campaigns, placements, pacing and invalid-click review.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §26; §38 role "Advertising"',
  }),
  permission({
    key: 'permission.services.read',
    label: 'Read the services marketplace',
    description:
      'Request-a-Quote projects, leads, quotes, appointments, questionnaires and the matching, ' +
      'metrics and guarantee rules. Reading only; deciding is `permission.services.manage`.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    // P80: the P55 split — a non-mutating key is what lets the derived
    // Read-only Auditor see §40's Services Marketplace at all.
    source: 'Feature map §21, §40 (Services Marketplace); P55 (read/manage split)',
  }),
  permission({
    key: 'permission.services.manage',
    label: 'Administer the services marketplace',
    description:
      'The Request-a-Quote questionnaires per category (feature map §21 "dynamic form builder").',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §21 (Super Admin: "Category eligibility, dynamic form builder"), §40',
  }),
  permission({
    key: 'permission.restaurant.read',
    label: 'Read the restaurant suite',
    description:
      'Reservations, waitlists and kiosks platform-wide, and the booking, waitlist and estimate ' +
      'rules as they resolve. Reading only; configuration is `permission.restaurant.manage`.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    // P81: the P55 split — a non-mutating key is what lets the derived
    // Read-only Auditor see §40's Restaurants section at all.
    source: 'Feature map §22, §40 (Restaurants); P55 (read/manage split)',
  }),
  permission({
    key: 'permission.restaurant.manage',
    label: 'Administer the restaurant suite',
    description: 'Reservation, waitlist, guest-manager and kiosk configuration platform-wide.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §22; §38 role "Restaurant"',
  }),
  permission({
    key: 'permission.finance.manage',
    label: 'Administer finance',
    description: 'Fee schedules, payouts, settlements, disputes and the ledger’s read models.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §28, §39; §38 role "Finance/Billing"',
  }),
  permission({
    key: 'permission.plan.read',
    label: 'Read the plan builder',
    description:
      'Plans, the entitlement matrix, quotas and pricing, read-only — feature map §40 ' +
      '"Subscriptions → Plans / Entitlements / Quotas".',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §29, §40; PRD PLAN-1',
  }),
  permission({
    key: 'permission.plan.edit',
    label: 'Edit plans and entitlements',
    /*
     * Separate from `permission.finance.manage` even though Finance/Billing
     * holds both. A fee schedule prices one transaction; an entitlement cell
     * decides who may reach a capability at all, so the two answer to different
     * consoles and a later prompt may well split the roles that hold them.
     */
    description: 'Create and edit plans, write the entitlement matrix, and set quota allowances.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source:
      'Feature map §29 ("Plan builder … Feature-to-plan mapping, quotas"); PRD PLAN-1, PLAN-2',
  }),
  permission({
    key: 'permission.refund.issue',
    label: 'Issue a refund',
    description: 'Return money on a transaction from the support or finance console.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §38 (support console: "refunds"); §28',
  }),
  permission({
    key: 'permission.community.read',
    label: 'Read the community consoles',
    description:
      'Open §40’s Groups, Events and RSVPs & Attendance consoles and read what is in them — ' +
      'groups and their review evidence, events of every kind, cost-share proposals and their ' +
      'round history, venue bookings and RSVPs. Reading only; deciding is ' +
      '`permission.community.manage`.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    /*
     * P55 closes PRD §12 q220, which P42 raised and deferred to exactly this
     * task.
     *
     * P42 gated every `/admin/groups` route on `permission.community.manage`,
     * which is `mutating: true` — and the Read-only Auditor's grant is
     * *derived* as every internal permission that is not. So the one role whose
     * entire job is reading could not open the console `CS-9` calls an admin
     * visualization, and neither could Analytics.
     *
     * q220 wrote down what the answer would have to be if §40's Groups nav
     * should be auditor-readable: "a new non-mutating catalogue entry, not a
     * widening of `permission.community.manage`". This is that entry, and it is
     * the same read/write split this catalogue already makes eight times over
     * (`config`, `flag`, `role`, `location`, `taxonomy`, `catalog`, `feed`,
     * `plan`).
     *
     * It covers five consoles rather than one because they are one console's
     * worth of subject — a group, its events, their cost shares, the venue
     * bookings those produce and the RSVPs against them — read by the same
     * people for the same reasons. Splitting it per module would give an
     * auditor five grants to hold and the Community Manager five to lose.
     */
    source: 'Feature map §40 (Groups, Events, RSVPs & Attendance); §10, §11, §14; PRD §12 q220',
  }),
  permission({
    key: 'permission.community.manage',
    label: 'Administer communities',
    description:
      'Decide on official groups and events, organizer relations and platform broadcasts. The ' +
      'reads these decisions are made from are `permission.community.read`.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §19, §10; §38 role "Community Manager"',
  }),
  permission({
    key: 'permission.games.read',
    label: 'Read the Games console',
    description:
      'Open §40’s Games console and read what is in it — live RPS rooms and the game server’s ' +
      'heartbeat, results and forfeits, the leaderboards as built, and the cheat-report feed. ' +
      'Reading only; the rules are `permission.config.edit` rows and a cheat report’s decision ' +
      'is its Trust & Safety case.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    /*
     * P64 · `RPS-7`. The same read/write split P55 made for the community
     * consoles, for the same reason: non-mutating, so the Read-only Auditor and
     * Analytics hold it by derivation, and one key for the whole subject rather
     * than one per screen. Until P64 the nav node borrowed
     * `permission.analytics.view`, which no route asked.
     */
    source: 'Feature map §40 (Games); §13; PRD RPS-7',
  }),
  permission({
    key: 'permission.dating.read',
    label: 'Read the Dating consoles',
    description:
      'Open §40’s Dating consoles and read what is in them — today the People Feed rules as ' +
      'resolved (the like quota rows, the reset schedule, the two grants, the engine keys). ' +
      'Reading only: every rule is a `permission.config.edit` row and every grant a plan cell.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    /*
     * P66 · `DATE-1`. The P55/P64 read/write split, for the same reason: one
     * non-mutating key for the whole subject, so the Read-only Auditor and
     * Analytics hold it by derivation, and so TASK-074's console has a
     * permission its routes actually ask rather than the `permission.config.read`
     * the nav node borrows until then. No `permission.dating.manage` yet: no
     * document names a decision an operator takes in this console.
     */
    source: 'Feature map §40 (Dating); §15; PRD DATE-1',
  }),
  permission({
    key: 'permission.dating.manage',
    label: 'Administer Share Date links',
    description:
      'Revoke a Share Date link — feature map §15’s "link security" for the Share Date manager. ' +
      'The one decision the Dating consoles offer; every rule there is a `permission.config.edit` ' +
      'row and the flag a `/admin/flags` state. Audited with a reason.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    /*
     * P69 · `DATE-6`. P66 recorded "no `permission.dating.manage` yet: no document
     * names a decision an operator takes in this console". Feature map §15's
     * Share Date row names one — "link security" — and a link to where somebody
     * will be tonight is the thing Trust & Safety must be able to turn off
     * (PRD §12 q403).
     */
    source:
      'Feature map §15 (Share Date: "feature manager, link security"), §40 (Dating ▸ Share Date)',
  }),
  /*
   * P70 · `VER-1`. The P55/P64 read/decide split for §30's verification
   * console: reading the queue and an account's history is non-mutating, so
   * the Read-only Auditor holds it by derivation; deciding an attempt and
   * asking a person to verify again changes a badge. Neither is
   * `permission.business.verify` — a face is not a trading licence (the
   * `verifications` entity's own header says why they are separate).
   */
  permission({
    key: 'permission.verification.read',
    label: 'Read person verifications',
    description:
      'Open the verification review queue and read an account’s selfie and ID attempts, with ' +
      'the selfie and profile photos behind short-lived signed URLs. Reading only.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §30 ("Console … review queue"), §40 (Trust & Safety ▸ Verification)',
  }),
  permission({
    key: 'permission.verification.review',
    label: 'Decide person verifications',
    description:
      'Approve or reject a selfie or ID attempt waiting for a person, and ask an account to ' +
      'verify again (risk-triggered re-verification), which takes its badge off. Every decision ' +
      'carries a reason and writes admin_audit.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source:
      'Feature map §30 ("review queue, retry/enforcement", "risk-triggered"), §40 (Trust & Safety ▸ Verification)',
  }),
  permission({
    key: 'permission.games.manage',
    label: 'Administer games',
    description:
      'Rebuild the RPS leaderboards on demand. The one write the Games console offers; ' +
      'every other figure there is a rule (`permission.config.edit`) or a case (`permission.case.*`).',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §13 ("Gamification config"), §40 (Games ▸ Leaderboards); PRD RPS-7',
  }),
  permission({
    key: 'permission.tournament.rulesets',
    label: 'Administer tournament rulesets',
    description:
      'Create, edit, version, publish and retire the sport rulesets tournaments are played ' +
      'under (§40 Events ▸ Tournament Rulesets). A published version is immutable; a ' +
      'tournament snapshots the version it was published with. Reading tournaments is ' +
      '`permission.community.read`.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'PRD TRN-2, §12 q1353; PDD §8.14 ("Admin"); ADR-182 §2 (TASK-244b)',
  }),
  permission({
    key: 'permission.ai.manage',
    label: 'Administer AI',
    description: 'Models, prompts, guardrails, the kill switch and usage or cost review.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §33; §38 role "AI"',
  }),
  permission({
    key: 'permission.analytics.view',
    label: 'View platform analytics',
    description: 'Read the super-admin dashboards and reports.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §34; §38 role "Analytics"',
  }),
  /*
   * P100a · `NET-1`: the read half of Enterprise & Networks — non-mutating, so
   * the Read-only Auditor (derived) can see the Pro Networks queue, the P55
   * split `permission.api.read` made for the API consoles.
   */
  permission({
    key: 'permission.enterprise.read',
    label: 'View enterprise accounts and Pro Networks',
    description: 'Pro Networks, their groups and their admins; enterprise hierarchies.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §27 (Super Admin: "Approve/manage"); §40 Enterprise & Networks',
  }),
  permission({
    key: 'permission.enterprise.manage',
    label: 'Administer enterprise accounts',
    description: 'Parent-child hierarchies, bulk imports, lead routing and data feeds.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §27; §38 role "Enterprise Account Manager"',
  }),
  /*
   * P91: the read half of the Integrations and API consoles — non-mutating, so
   * the Read-only Auditor (derived) can see them (the P55 split).
   */
  permission({
    key: 'permission.api.read',
    label: 'View integrations and the public API',
    description: 'API tiers, applications, credentials (never their secrets) and metered usage.',
    mutating: false,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §36; §39 ("usage dashboards"); §38 role "Developer/API"',
  }),
  permission({
    key: 'permission.api.manage',
    label: 'Administer integrations and the public API',
    description: 'Integration console, webhooks, API tiers, keys and metering.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §36; §38 role "Developer/API"',
  }),
  permission({
    key: 'permission.security.manage',
    label: 'Administer security',
    description: 'Auth and security policy, session and device administration, key rotation.',
    mutating: true,
    scopes: INTERNAL,
    gates: [],
    source: 'Feature map §1 (session & device administration); §38 ("security"), role "Security"',
  }),
] as const;

/*
 * Groups, networks and their events — feature map §10's own verbs. The P13
 * prompt names two of these keys directly.
 */
const groupPermissions = [
  permission({
    key: 'permission.group.edit',
    label: 'Edit a group',
    description: 'Name, description, cover, logo, location, topics, category, links and sponsors.',
    mutating: true,
    scopes: GROUPS,
    // P82 writes §25's group logo and sponsor list from this permission and
    // gates neither key, for the reason `permission.marketing.manage` records:
    // `branding` and `sponsors` are organizer-reachable, and step 5 gates only
    // exclusively-business keys.
    gates: [],
    source: 'Feature map §10 ("RBAC permission matrix (`permission.group.edit` …)"), §25',
  }),
  permission({
    key: 'permission.group.close',
    label: 'Close, restore or delete a group',
    description: 'End a group’s life, or bring it back.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 ("close/restore/delete")',
  }),
  permission({
    key: 'permission.group.transfer',
    label: 'Transfer a group',
    description: 'Hand primary organizership to somebody else.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 ("transfer; force transfer")',
  }),
  permission({
    key: 'permission.group.privacy',
    label: 'Change group privacy',
    description: 'Public or private, and what a private group hides. Permanent once narrowed.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 ("Public vs private groups … permanent privacy change")',
  }),
  permission({
    key: 'permission.group.roles',
    label: 'Assign organizer roles',
    /*
     * P42 fills in the one cell of §10's matrix that had no key. The Roles row
     * gives the Business/Organizer column the verb "Assign" and the Super Admin
     * column "RBAC permission matrix (`permission.group.edit`,
     * `permission.event.cancel`…)" — the two named keys are examples, and
     * neither covers this: `permission.group.edit` is explicitly the group's
     * *content* (name, description, cover, location, topics, category, links)
     * and `permission.membership.manage` is explicitly its *members*. Handing
     * somebody the power to cancel events is neither.
     *
     * Because `group.primary_organizer`'s permission list is *derived* from
     * this array, adding the key here grants it to the Primary Organizer and to
     * nobody else — Co-Organizer, Assistant Organizer and Network Admin all
     * carry explicit lists. That is the intended reading of §10's own
     * description of the ladder, and it closes the escalation a Co-Organizer
     * would otherwise have: granting themselves a stronger role.
     *
     * Handing on the *primary* organizership is not this permission. It is
     * `permission.group.transfer`, which is a different decision with a
     * different audit entry — and a grant route that could mint a second owner
     * would make the transfer route decorative.
     */
    description:
      'Make somebody a Co-, Assistant or Event Organizer, or an Event Host — and take it back.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 (Roles row, Business/Organizer column: "Assign")',
  }),
  /*
   * P103a · `RSVP-5`. §14's dues row gives the organizer "Configure" and no
   * key covers it: `permission.group.edit` is the group's *content*, and a dues
   * plan is a price charged to every member and paid into **one person's**
   * Connect account — the Primary Organizer's (`groups.primary_organizer_id`).
   * Setting that price, forgiving a period and handing money back are decisions
   * about that person's money, so — like `permission.group.roles` — the key is
   * derived onto the Primary Organizer and onto nobody with an explicit list
   * (PRD §12 q1027).
   */
  permission({
    key: 'permission.group.dues',
    label: 'Manage membership dues',
    description:
      'Set the dues plan (amount, interval, trial), retire it, waive a member’s period and ' +
      'refund a dues payment.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §14 ("Membership dues … Configure"); §28 row 4',
  }),
  permission({
    key: 'permission.membership.manage',
    label: 'Manage membership',
    description: 'Approve joins, remove, ban, reinstate, set custom titles.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 ("Membership: … remove/ban/reinstate, custom titles")',
  }),
  permission({
    key: 'permission.discussion.moderate',
    label: 'Moderate discussions',
    description: 'Delete, lock and act on reported group discussions.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 ("Group discussions: … delete, lock, report")',
  }),
  /*
   * P88a · §32's "Organizer broadcasts" row gives the Super Admin column
   * "Permissions", and messaging every member is not what any existing key
   * says: `membership.manage` decides who is a member, `event.host` covers one
   * event's day. So it is its own key, held by the three organizer roles that
   * run the group as a whole and by a Network Admin — not by an Event
   * Organizer or an Event Host, whose reach is their events (an event
   * broadcast asks `EVENT_RSVPS.roleOf` instead). PRD §12 q693.
   */
  permission({
    key: 'permission.group.broadcast',
    label: 'Message all members',
    description:
      'Send a broadcast to every member of the group, or to members picked by name, and export ' +
      'the member list the broadcast would reach.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §32 ("Organizer broadcasts … Permissions"); §10',
  }),
  permission({
    key: 'permission.group.analytics',
    label: 'View group statistics',
    description: 'Read a group’s own membership and event analytics.',
    mutating: false,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 ("Group statistics")',
  }),
  permission({
    key: 'permission.event.create',
    label: 'Create an event',
    description: 'Draft and publish an event in this group or network.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §11 (unified event engine); §10 role "Event Organizer"',
  }),
  permission({
    key: 'permission.event.edit',
    label: 'Edit an event',
    description: 'Change an event’s details after it exists.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §11; §10 role "Event Organizer"',
  }),
  permission({
    key: 'permission.event.cancel',
    label: 'Cancel an event',
    description: 'End a scheduled event and notify everyone holding a place.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 ("RBAC permission matrix (… `permission.event.cancel`)")',
  }),
  permission({
    key: 'permission.event.host',
    label: 'Host an event',
    description: 'Run the day: attendee list, check-in, on-the-day messages.',
    mutating: true,
    scopes: GROUPS,
    gates: [],
    source: 'Feature map §10 (role "Event Host"); §14 (check-in)',
  }),
  permission({
    key: 'permission.network.manage',
    label: 'Administer a Pro Network',
    description: 'Network profile, its groups, its admins and cross-group events.',
    mutating: true,
    scopes: ['network'],
    gates: [],
    source: 'Feature map §27 ("Pro Network: … network admins"); §10 role "Network Admin"',
  }),
] as const;

/*
 * A business account's team — feature map §38's ladder, §7, §22, §24, §25, §34.
 *
 * These are the ten permissions that carry `gates`, and the rule is stated once
 * in the header: a feature key is role-gated only where its audience is
 * exclusively `business`, because those are the capabilities exercised from a
 * dashboard by a named team member rather than by a person on their own account.
 */
const businessPermissions = [
  permission({
    key: 'permission.business.edit',
    label: 'Edit the listing',
    description: 'Name, category, hours, location, photos, attributes and highlights.',
    mutating: true,
    scopes: BUSINESS,
    gates: ['licenses', 'highlights'],
    module: 'listing',
    source: 'Feature map §7 (business listing management); §38 ladder',
  }),
  permission({
    key: 'permission.product.manage',
    label: 'Manage products',
    description: 'The catalogue behind the masonry feed: create, price, feature, retire.',
    mutating: true,
    scopes: BUSINESS,
    gates: [],
    module: 'products',
    source: 'Feature map §7, §6 (product masonry); PRD BIZ-3',
  }),
  permission({
    key: 'permission.team.manage',
    label: 'Manage the team',
    description: 'Invite and remove team members, set job title, locations and module access.',
    mutating: true,
    scopes: BUSINESS,
    gates: [],
    module: 'team',
    source: 'Feature map §38 ("team invite/remove, location access, job title, per-module access")',
  }),
  permission({
    key: 'permission.billing.manage',
    label: 'Manage billing',
    description: 'Plans, payment methods, invoices and payout details.',
    mutating: true,
    scopes: BUSINESS,
    gates: [],
    module: 'billing',
    source: 'Feature map §28, §29; §38 role "Billing Only"',
  }),
  permission({
    key: 'permission.inbox.manage',
    label: 'Work the inbox',
    description: 'Business messages, leads and quote requests.',
    mutating: true,
    scopes: BUSINESS,
    gates: ['raq'],
    module: 'inbox',
    source: 'Feature map §24 (business messaging & lead inbox), §21 (Request a Quote)',
  }),
  permission({
    key: 'permission.marketing.manage',
    label: 'Run marketing',
    description: 'Posts, portfolio, branding, sponsors, ads and featured placement.',
    mutating: true,
    scopes: BUSINESS,
    /*
     * P82 · `PAGE-1` writes §25's upgrade package — the logo, the custom call
     * to action and the photo slideshow — from this console, and `branding` is
     * deliberately **not** added here. `gates` may only carry a key whose plan
     * audience is exactly `['business']` (the catalogue header's rule, asserted
     * by `rbac.test.ts`), and `branding` is reachable by an organizer too. A
     * key no permission gates passes `can()` step 5 for everyone, which is the
     * right answer: who may write the logo is this permission, asked by
     * `@RequiresPermission`, and whether the plan sells it is `@Requires`.
     */
    gates: ['masonry.featured.buy', 'ads.campaigns', 'portfolio'],
    module: 'marketing',
    source: 'Feature map §25 (page upgrades, posts, portfolio, branding), §26 (advertising)',
  }),
  permission({
    key: 'permission.reservation.manage',
    label: 'Run front of house',
    description: 'Reservations, waitlist, guest manager, kiosk and the AI host.',
    mutating: true,
    scopes: BUSINESS,
    gates: ['reservations', 'kiosk', 'guest_manager', 'receptionist'],
    module: 'reservations',
    source:
      'Feature map §22 (restaurant suite), §23 (AI phone systems); §38 role "Restaurant Host"',
  }),
  permission({
    key: 'permission.menu.manage',
    label: 'Manage the menu',
    description: 'Menu items, sections, availability and Menu Vision imports.',
    mutating: true,
    scopes: BUSINESS,
    gates: ['menu_vision'],
    module: 'menu',
    source: 'Feature map §22 ("Menu & ordering", "Menu Vision")',
  }),
  /*
   * P76 · `HOME-5` ("business fulfils/redeems"). Its own permission rather than
   * `permission.product.manage`: redeeming happens at the counter, and the
   * Customer Service and Restaurant Host roles that stand there do not edit
   * the catalogue (PRD §12 q466). P101p (q987) gave the same people a sponsored
   * offer's counter code to redeem: one till, one permission.
   */
  permission({
    key: 'permission.gift.redeem',
    label: 'Redeem gifts',
    description:
      'See the gifts bought for this business’s products, redeem a gift’s code and a sponsored offer’s counter code.',
    mutating: true,
    scopes: BUSINESS,
    gates: [],
    module: 'gifts',
    source: 'Feature map §6 (Gift this — Dashboard: "Fulfil/redeem gift"); PRD HOME-5',
  }),
  permission({
    key: 'permission.business.analytics',
    label: 'View business analytics',
    description: 'Read this business’s own dashboards and exports.',
    mutating: false,
    scopes: BUSINESS,
    gates: [],
    module: 'analytics',
    source: 'Feature map §34; §38 role "Analyst"',
  }),
  /*
   * P91 · `INT-1`: the developer portal. Its own permission rather than
   * `billing.manage` or `inbox.manage`, because a key is a credential that reads
   * the business's leads *and* spends its money on overage — two things no
   * existing rung grants together. Owner and Administrator hold it by the
   * ladder's derivation (PRD §12 q748).
   */
  permission({
    key: 'permission.developer.manage',
    label: 'Manage API access',
    description: 'API applications, keys and OAuth clients, and the usage they are billed for.',
    mutating: true,
    scopes: BUSINESS,
    gates: [],
    module: 'developer',
    source:
      'Feature map §36 row 2 ("Developer console"); §39 ("Developer portal: pick plan, keys, usage & billing")',
  }),
  /*
   * P107a · `MON-4`: a white-label brand's operator. Its own permission rather
   * than `marketing.manage`, because a brand's domains and feature set decide
   * what a whole storefront's customers are offered — far beyond one listing's
   * page. Owner and Administrator hold it by the ladder's derivation (PRD §12
   * q1174).
   */
  permission({
    key: 'permission.brand.manage',
    label: 'Run a white-label brand',
    description: 'The theme, domains and feature set of a brand this business operates.',
    mutating: true,
    scopes: BUSINESS,
    gates: [],
    module: 'brand',
    source:
      'Feature map §39 ("White-label / multi-brand deployments … Brand admin"; "domain, theme, feature set")',
  }),
] as const;

/** Every permission, in one list. */
export const PERMISSIONS = [
  ...internalPermissions,
  ...groupPermissions,
  ...businessPermissions,
] as const;

export type PermissionKey =
  | (typeof internalPermissions)[number]['key']
  | (typeof groupPermissions)[number]['key']
  | (typeof businessPermissions)[number]['key'];

export const PermissionKeySchema = z.enum(
  PERMISSIONS.map((entry) => entry.key) as [PermissionKey, ...PermissionKey[]],
);

/** Look one up. `undefined` for an uncatalogued key — callers refuse those. */
export function permissionDefinition(key: string): PermissionDefinition<PermissionKey> | undefined {
  return PERMISSIONS.find((entry) => entry.key === key) as
    PermissionDefinition<PermissionKey> | undefined;
}

export function isPermissionKey(value: string): value is PermissionKey {
  return PERMISSIONS.some((entry) => entry.key === value);
}

/** Every permission that changes nothing. The Read-only Auditor is derived from it. */
export const READ_ONLY_PERMISSIONS: readonly PermissionKey[] = PERMISSIONS.filter(
  (entry) => !entry.mutating,
).map((entry) => entry.key);

/** Every permission that changes something — what a mutating admin route may ask for. */
export const MUTATING_PERMISSIONS: readonly PermissionKey[] = PERMISSIONS.filter(
  (entry) => entry.mutating,
).map((entry) => entry.key);

/**
 * Feature key → the permissions that gate it, for PDD §6 step 5.
 *
 * Built from `gates` rather than written twice, so a permission and the keys it
 * governs cannot drift apart. A key absent from this map is gated by nothing.
 */
export const PERMISSIONS_GATING: ReadonlyMap<FeatureKey, readonly PermissionKey[]> = (() => {
  const map = new Map<FeatureKey, PermissionKey[]>();
  for (const entry of PERMISSIONS) {
    for (const featureKey of entry.gates) {
      const existing = map.get(featureKey);
      if (existing === undefined) map.set(featureKey, [entry.key]);
      else existing.push(entry.key);
    }
  }
  return map;
})();

/*
 * ---------------------------------------------------------------------------
 * Roles
 * ---------------------------------------------------------------------------
 */

export interface RoleDefinition<TKey extends string = string> {
  /** Internal roles are bare (`super_admin`); every other scope is prefixed. */
  readonly key: TKey;
  readonly scope: RoleScope;
  readonly label: string;
  readonly description: string;
  readonly permissions: readonly PermissionKey[];
  readonly source: string;
}

function role<const TKey extends string>(definition: RoleDefinition<TKey>): RoleDefinition<TKey> {
  return definition;
}

const ALL_PERMISSIONS: readonly PermissionKey[] = PERMISSIONS.map((entry) => entry.key);

/** Every internal permission that changes nothing — the Read-only Auditor's grant. */
const READ_ONLY_INTERNAL: readonly PermissionKey[] = PERMISSIONS.filter(
  (entry) => !entry.mutating && entry.scopes.includes('internal'),
).map((entry) => entry.key);

/**
 * The sixteen internal roles of feature map §38, in the order §38 lists them.
 *
 * Two are derived rather than enumerated, and that is the point of both:
 * `super_admin` holds everything (so a permission added later is already
 * theirs), and `readonly_auditor` holds every internal permission that changes
 * nothing (so a *mutating* permission added later is already not theirs).
 */
const internalRoles = [
  role({
    key: 'super_admin',
    scope: 'internal',
    label: 'Super Admin',
    description: 'Everything, at every scope. Grants are `scope_id NULL`, which means every scope.',
    permissions: ALL_PERMISSIONS,
    source: 'Feature map §38 ("Internal admin roles: Super Admin, …")',
  }),
  role({
    key: 'business_verification',
    scope: 'internal',
    label: 'Business Verification',
    description:
      'Works §40’s Businesses console: the claim, submission, duplicate, edit-review and ' +
      'licence-verification queues, closure approval and the holiday templates.',
    permissions: [
      'permission.admin.access',
      'permission.user.read',
      'permission.business.read',
      'permission.business.verify',
      // P25: §8's submission, duplicate and edit-review queues are cases in the
      // unified model, so this role reaches them the way every other queue is
      // reached. `permission.business.verify` is what opens the `business`
      // queue and nothing else.
      'permission.case.read',
      'permission.case.work',
    ],
    source: 'Feature map §38; §7, §8, §40',
  }),
  role({
    key: 'content_moderator',
    scope: 'internal',
    label: 'Content Moderator',
    description:
      'Works the content moderation queue. Reaches the case console and may act only on cases ' +
      'in the `content` queue, which is the only queue `permission.content.moderate` opens.',
    permissions: [
      'permission.admin.access',
      'permission.user.read',
      'permission.content.moderate',
      // P25: a queue is worked *as a case*. Without these two the role could
      // see the moderation surface §38 names and touch nothing on it.
      'permission.case.read',
      'permission.case.work',
    ],
    source: 'Feature map §38; §31',
  }),
  role({
    key: 'review_moderator',
    scope: 'internal',
    label: 'Review Moderator',
    description: 'Works reported reviews and recommendations — the `reviews` queue and no other.',
    permissions: [
      'permission.admin.access',
      'permission.user.read',
      'permission.review.moderate',
      'permission.case.read',
      'permission.case.work',
    ],
    source: 'Feature map §38; §16, §31',
  }),
  role({
    key: 'customer_support',
    scope: 'internal',
    label: 'Customer Support',
    description:
      'The support console: find an account, read its state, suspend it and lift that suspension, ' +
      'impersonate it with a reason, work its data requests and issue a refund. Banning is Trust & ' +
      'Safety’s — an enforcement decision rather than a support one.',
    permissions: [
      'permission.admin.access',
      'permission.user.read',
      'permission.user.suspend',
      // The other half of a suspension. A role that can suspend and cannot undo
      // it turns every mistaken suspension into a Trust & Safety ticket.
      'permission.user.reinstate',
      'permission.user.impersonate',
      'permission.user.data_request',
      'permission.refund.issue',
      // TASK-092g · the queue `support.priority` routes — the support desk's own work.
      'permission.support.manage',
      // §38's support console lists "moderation history" and "appeals" as
      // panels. Reading, never deciding: a support agent who could work a case
      // would be an enforcement role by another name.
      'permission.case.read',
      // §38's support console answers "why did this account run out of
      // likes?"; the Dating ▸ People Feed view (P66) is where the quota rule
      // and its reset schedule are read. Reading only.
      'permission.dating.read',
      // §38's support console has a "verification … status" panel (P70):
      // why is this account not verified? Reading only — deciding is T&S's.
      'permission.verification.read',
    ],
    source: 'Feature map §38 ("Customer support console"); §1 ("Support impersonation")',
  }),
  role({
    key: 'advertising',
    scope: 'internal',
    label: 'Advertising',
    description: 'Campaigns, placements, pacing and invalid-click review.',
    permissions: [
      'permission.admin.access',
      'permission.ad.read',
      'permission.ad.manage',
      'permission.analytics.view',
    ],
    source: 'Feature map §38; §26',
  }),
  role({
    key: 'restaurant',
    scope: 'internal',
    label: 'Restaurant',
    description: 'Platform-wide restaurant-suite configuration and support.',
    permissions: [
      'permission.admin.access',
      'permission.restaurant.read',
      'permission.restaurant.manage',
    ],
    source: 'Feature map §38; §22',
  }),
  role({
    key: 'finance_billing',
    scope: 'internal',
    label: 'Finance/Billing',
    description: 'Fee schedules, payouts, settlements, disputes and refunds.',
    permissions: [
      'permission.admin.access',
      'permission.finance.manage',
      'permission.refund.issue',
      'permission.plan.read',
      'permission.plan.edit',
      'permission.analytics.view',
    ],
    source: 'Feature map §38; §28, §39; §29 (the plan builder)',
  }),
  role({
    key: 'community_manager',
    scope: 'internal',
    label: 'Community Manager',
    description:
      'Official groups and events, organizer relations, platform broadcasts, and the ' +
      'recognitions console — Elite, Meetup+ and Super Organizer are community decisions.',
    permissions: [
      'permission.admin.access',
      // Explicit, though the Read-only Auditor gets it by derivation: a
      // Community Manager's console is unusable without its reads, and a
      // derivation that happens to cover them is not the same as holding them.
      'permission.community.read',
      'permission.community.manage',
      'permission.content.moderate',
      // §40's Users ▸ Elite/Recognitions. Granted here rather than to Customer
      // Support or Content Moderator because a recognition is awarded, not
      // enforced, and §16 puts its rule engine beside organizer reputation.
      'permission.badge.manage',
      // §40's Games (P64). §16 files the RPS badges with the recognitions this
      // role owns, and the leaderboard rebuild is a gamification decision of
      // the same kind — not enforcement, which stays with Trust & Safety.
      'permission.games.read',
      'permission.games.manage',
      // TASK-244b · `TRN-2`: §40's Events ▸ Tournament Rulesets — the rules
      // organizers' tournaments are played under, a community decision.
      'permission.tournament.rulesets',
      // §40's Dating ▸ People Feed (P66): the rules the feed runs on, read
      // beside the community consoles. Reading only.
      'permission.dating.read',
    ],
    source: 'Feature map §38; §19, §10, §16 (recognitions), §40 (Users ▸ Elite/Recognitions)',
  }),
  role({
    key: 'ai',
    scope: 'internal',
    label: 'AI',
    description: 'Models, prompts, guardrails, the kill switch, usage and cost.',
    permissions: ['permission.admin.access', 'permission.ai.manage'],
    source: 'Feature map §38; §33',
  }),
  role({
    key: 'analytics',
    scope: 'internal',
    label: 'Analytics',
    description: 'Reads every platform dashboard and changes nothing.',
    permissions: [
      'permission.admin.access',
      'permission.analytics.view',
      // §5 files "Query analytics dashboard" under the Super Admin column, and
      // this is the role §38 gives every platform dashboard to. Read-only, so
      // it cannot touch the synonyms the numbers describe.
      'permission.search.read',
      // §40's Analytics ▸ Events & RPS reads the same figures the Games
      // console shows (P64); explicit, as `permission.community.read` is above.
      'permission.games.read',
      // §37's dating funnels (P66) are read beside the feed rules that shaped
      // them — the like quota, the reset schedule. Reading only.
      'permission.dating.read',
    ],
    source: 'Feature map §38; §34; §5 (query analytics)',
  }),
  role({
    key: 'enterprise_account_manager',
    scope: 'internal',
    label: 'Enterprise Account Manager',
    description: 'Multi-location hierarchies, bulk imports, lead routing, data feeds.',
    permissions: [
      'permission.admin.access',
      'permission.enterprise.read',
      'permission.enterprise.manage',
      'permission.user.read',
      'permission.analytics.view',
    ],
    source: 'Feature map §38; §27',
  }),
  role({
    key: 'developer_api',
    scope: 'internal',
    label: 'Developer/API',
    description: 'Integration console, webhooks, API tiers, keys and metering.',
    permissions: ['permission.admin.access', 'permission.api.read', 'permission.api.manage'],
    source: 'Feature map §38; §36',
  }),
  role({
    key: 'security',
    scope: 'internal',
    label: 'Security',
    description:
      'Auth and security policy, session and device administration, the audit log. May suspend an ' +
      'account under attack and lift that suspension; may not ban, which is an enforcement decision.',
    permissions: [
      'permission.admin.access',
      'permission.security.manage',
      'permission.audit.read',
      'permission.user.read',
      'permission.user.suspend',
      'permission.user.reinstate',
    ],
    source: 'Feature map §38 ("security"); §1 (session & device administration)',
  }),
  role({
    key: 'trust_safety',
    scope: 'internal',
    label: 'Trust & Safety',
    description: 'Reports, cases, enforcement and appeals — the whole enforcement ladder.',
    permissions: [
      'permission.admin.access',
      'permission.user.read',
      'permission.user.suspend',
      'permission.user.ban',
      'permission.user.reinstate',
      'permission.case.read',
      'permission.case.work',
      'permission.case.manage',
      'permission.content.moderate',
      'permission.review.moderate',
      // §40's Games ▸ Cheat Reports (P64): the feed a finding is filed from,
      // read beside the case it opened. Reading only — the decision is the case.
      'permission.games.read',
      // §40's Dating consoles (P66): a report about a dater is read beside
      // the feed rules that governed them. Reading only.
      'permission.dating.read',
      // P69: revoke a Share Date link — the link-security half of §15's manager.
      'permission.dating.manage',
      // P70: §30's verification review queue and risk-triggered re-verification.
      'permission.verification.read',
      'permission.verification.review',
    ],
    source: 'Feature map §38; §31',
  }),
  role({
    key: 'readonly_auditor',
    scope: 'internal',
    label: 'Read-only Auditor',
    description:
      'Reads every internal console and changes nothing. Derived from the catalogue, so a ' +
      'mutating permission added later is already outside this grant.',
    permissions: READ_ONLY_INTERNAL,
    source: 'Feature map §38 ("… Security, Trust & Safety, Read-only Auditor")',
  }),
] as const;

/**
 * Feature map §38's business ladder, "Owner → Administrator → Manager →
 * Marketing → Customer Service → Restaurant Host → Analyst → Billing Only".
 *
 * The arrow is a *privilege* ordering and not a total one: reading it as
 * strictly nested would give a Restaurant Host the billing screen, which is
 * plainly not what a list ending in a role called "Billing Only" means. So the
 * first three nest — Owner ⊇ Administrator ⊇ Manager — and the last five are
 * specialists. Owner is a superset of every other business role, which is the
 * invariant the matrix test asserts.
 *
 * Billing is the axis that separates Owner from Administrator: money belongs to
 * whoever owns the account, and §38 giving "Billing Only" its own rung is the
 * document saying billing is separable.
 */
const businessRoles = [
  role({
    key: 'business.owner',
    scope: 'business',
    label: 'Owner',
    description: 'Everything about this business, billing included.',
    permissions: businessPermissions.map((entry) => entry.key),
    source: 'Feature map §38 ("Business-side RBAC: Owner → …")',
  }),
  role({
    key: 'business.administrator',
    scope: 'business',
    label: 'Administrator',
    description: 'Everything except billing.',
    permissions: businessPermissions
      .map((entry) => entry.key)
      .filter((key) => key !== 'permission.billing.manage'),
    source: 'Feature map §38',
  }),
  role({
    key: 'business.manager',
    scope: 'business',
    label: 'Manager',
    description: 'Runs the business day to day; cannot change the team or the billing.',
    permissions: [
      'permission.business.edit',
      'permission.product.manage',
      'permission.inbox.manage',
      'permission.marketing.manage',
      'permission.reservation.manage',
      'permission.menu.manage',
      'permission.gift.redeem',
      'permission.business.analytics',
    ],
    source: 'Feature map §38',
  }),
  role({
    key: 'business.marketing',
    scope: 'business',
    label: 'Marketing',
    description: 'Posts, portfolio, branding, ads, featured placement and the product catalogue.',
    permissions: [
      'permission.marketing.manage',
      'permission.product.manage',
      'permission.business.analytics',
    ],
    source: 'Feature map §38; §25, §26',
  }),
  role({
    key: 'business.customer_service',
    scope: 'business',
    label: 'Customer Service',
    description: 'The inbox and the booking book.',
    permissions: [
      'permission.inbox.manage',
      'permission.reservation.manage',
      'permission.gift.redeem',
    ],
    source: 'Feature map §38; §24; P76 (gift redemption at the counter)',
  }),
  role({
    key: 'business.restaurant_host',
    scope: 'business',
    label: 'Restaurant Host',
    description: 'Front of house: reservations, waitlist, guest manager, kiosk and the menu.',
    permissions: [
      'permission.reservation.manage',
      'permission.menu.manage',
      'permission.gift.redeem',
    ],
    source: 'Feature map §38; §22; P76 (gift redemption at the counter)',
  }),
  role({
    key: 'business.analyst',
    scope: 'business',
    label: 'Analyst',
    description: 'Reads this business’s dashboards and changes nothing.',
    permissions: ['permission.business.analytics'],
    source: 'Feature map §38; §34',
  }),
  role({
    key: 'business.billing_only',
    scope: 'business',
    label: 'Billing Only',
    description: 'Plans, invoices and payout details, and nothing else.',
    permissions: ['permission.billing.manage'],
    source: 'Feature map §38 ("… → Billing Only")',
  }),
] as const;

/**
 * Feature map §10's six: "Primary Organizer, Co-Organizer, Assistant Organizer,
 * Event Organizer, Event Host, Network Admin".
 *
 * Five are `group`-scoped and the sixth is `network`-scoped, because §27's Pro
 * Network spans groups — a network admin's grant names the network, not one of
 * its groups.
 */
const organizerRoles = [
  role({
    key: 'group.primary_organizer',
    scope: 'group',
    label: 'Primary Organizer',
    description: 'The group’s owner: everything, including closing it and handing it on.',
    permissions: groupPermissions
      .map((entry) => entry.key)
      .filter((key) => key !== 'permission.network.manage'),
    source: 'Feature map §10 ("Roles: Primary Organizer, …")',
  }),
  role({
    key: 'group.co_organizer',
    scope: 'group',
    label: 'Co-Organizer',
    description:
      'Runs the group alongside the Primary Organizer. Cannot close it, hand it on, or make its ' +
      'privacy change — §10 calls that change permanent, so it stays with the owner.',
    permissions: [
      'permission.group.edit',
      'permission.membership.manage',
      'permission.group.broadcast',
      'permission.discussion.moderate',
      'permission.group.analytics',
      'permission.event.create',
      'permission.event.edit',
      'permission.event.cancel',
      'permission.event.host',
    ],
    source: 'Feature map §10',
  }),
  role({
    key: 'group.assistant_organizer',
    scope: 'group',
    label: 'Assistant Organizer',
    description: 'Helps run members and events; cannot edit the group or cancel an event.',
    permissions: [
      'permission.membership.manage',
      'permission.group.broadcast',
      'permission.discussion.moderate',
      'permission.group.analytics',
      'permission.event.create',
      'permission.event.edit',
      'permission.event.host',
    ],
    source: 'Feature map §10',
  }),
  role({
    key: 'group.event_organizer',
    scope: 'group',
    label: 'Event Organizer',
    description: 'Owns events and nothing else about the group.',
    permissions: [
      'permission.event.create',
      'permission.event.edit',
      'permission.event.cancel',
      'permission.event.host',
    ],
    source: 'Feature map §10',
  }),
  role({
    key: 'group.event_host',
    scope: 'group',
    label: 'Event Host',
    description: 'Runs the day: attendee list, check-in, on-the-day messages.',
    permissions: ['permission.event.host'],
    source: 'Feature map §10; §14 (check-in)',
  }),
  role({
    key: 'network.admin',
    scope: 'network',
    label: 'Network Admin',
    description: 'Administers a Pro Network, its groups and its cross-group events.',
    permissions: [
      'permission.network.manage',
      'permission.group.edit',
      'permission.group.analytics',
      'permission.membership.manage',
      'permission.group.broadcast',
      'permission.discussion.moderate',
      'permission.event.create',
      'permission.event.edit',
      'permission.event.cancel',
      'permission.event.host',
    ],
    source: 'Feature map §10 ("Network Admin"); §27 ("network admins")',
  }),
] as const;

/** Every role JEIGER ships with. */
export const ROLES = [...internalRoles, ...businessRoles, ...organizerRoles] as const;

export type RoleKey =
  | (typeof internalRoles)[number]['key']
  | (typeof businessRoles)[number]['key']
  | (typeof organizerRoles)[number]['key'];

export const RoleKeySchema = z.enum(ROLES.map((entry) => entry.key) as [RoleKey, ...RoleKey[]]);

/** The role that holds everything; `AdminGuard` has compared against it since P07. */
export const SUPER_ADMIN_ROLE = 'super_admin' satisfies RoleKey;

/** Every internal role key — what "does this principal work here" means. */
export const INTERNAL_ROLE_KEYS: readonly RoleKey[] = ROLES.filter(
  (entry) => entry.scope === 'internal',
).map((entry) => entry.key);

export function roleDefinition(key: string): RoleDefinition<RoleKey> | undefined {
  return ROLES.find((entry) => entry.key === key) as RoleDefinition<RoleKey> | undefined;
}

export function isRoleKey(value: string): value is RoleKey {
  return ROLES.some((entry) => entry.key === value);
}

/** Every role at one scope, for the admin console's grouped picker. */
export function rolesInScope(scope: RoleScope): readonly RoleDefinition<RoleKey>[] {
  return ROLES.filter((entry) => entry.scope === scope) as readonly RoleDefinition<RoleKey>[];
}

/*
 * ---------------------------------------------------------------------------
 * Resolution
 * ---------------------------------------------------------------------------
 */

/**
 * The union of what these roles grant.
 *
 * Pure and catalogue-only, so the matrix is testable with no database and the
 * API's cache can be checked against it. An unknown role key contributes
 * nothing rather than throwing: a row for a role removed from a later release
 * must not take an authenticated request down with it.
 */
export function permissionsForRoles(roleKeys: readonly string[]): readonly PermissionKey[] {
  const granted = new Set<PermissionKey>();
  for (const key of roleKeys) {
    const definition = roleDefinition(key);
    if (definition === undefined) continue;
    for (const entry of definition.permissions) granted.add(entry);
  }
  return [...granted];
}

/** Does this set of roles carry this permission? */
export function rolesHavePermission(
  roleKeys: readonly string[],
  permissionKey: PermissionKey,
): boolean {
  return permissionsForRoles(roleKeys).includes(permissionKey);
}

/**
 * One `user_roles` row, as the resolver needs it.
 *
 * Deliberately not the entity: the pure functions below are what the API's
 * cache, its guard and its unit tests all share, and none of them should have
 * to know about a database column.
 */
export interface RoleGrant {
  readonly role: string;
  /** `null` means every scope — see the catalogue header. */
  readonly scopeId: string | null;
  /** Feature map §38's per-module access. Empty means everything the role allows. */
  readonly modules?: readonly string[];
}

/** Which dashboard section a permission is reached through, if any. */
export function moduleOf(permissionKey: string): BusinessModule | undefined {
  return permissionDefinition(permissionKey)?.module;
}

/**
 * Does one grant confer this permission, here?
 *
 * Three conditions, and the order is the cheap one first: the role has to carry
 * the permission, the grant has to cover this scope, and the module narrowing
 * has to admit it.
 *
 * `scopeId` is what the caller is asking *about* — a business id on a dashboard
 * route. Omitting it asks the platform-wide question, which only a `null` grant
 * can answer; passing one is satisfied by a `null` grant too, because a
 * platform-wide grant covers every scope.
 */
export function grantAllows(
  grant: RoleGrant,
  permissionKey: PermissionKey,
  scopeId?: string,
): boolean {
  const definition = roleDefinition(grant.role);
  if (definition === undefined) return false;
  if (!definition.permissions.includes(permissionKey)) return false;

  if (grant.scopeId !== null && grant.scopeId !== scopeId) return false;

  // A narrowed grant takes away; an empty list takes away nothing. A permission
  // with no module — every internal and group one — has no section to tick and
  // so cannot be narrowed.
  const narrowed = grant.modules ?? [];
  if (narrowed.length === 0) return true;

  const module = moduleOf(permissionKey);
  return module === undefined || narrowed.includes(module);
}

/** Does any of these grants confer this permission, at this scope? */
export function grantsAllow(
  grants: readonly RoleGrant[],
  permissionKey: PermissionKey,
  scopeId?: string,
): boolean {
  return grants.some((grant) => grantAllows(grant, permissionKey, scopeId));
}

/**
 * Role scopes whose grants reach the subjects **beneath** their own
 * (P100a · `NET-1`; ADR-135).
 *
 * A Network Admin's role carries `permission.group.edit`, `permission.event.create`
 * and the rest of §10's organizer verbs, and those are asked at a **group**
 * (`can(userId, 'permission.group.edit', groupId)`). A grant's scope id is the
 * network's, so the exact match above can never answer yes for a group — which
 * is what made the role catalogued and inert since P13. A group role at a group
 * is already the subject it is asked about, and a Super Admin's `NULL` scope
 * needs no parent.
 *
 * P101a · `ADS-3` (ADR-141) adds `business`: §38's business ladder granted at
 * an **enterprise organization** (or one of its location groups) is asked at
 * each of its locations. A business role at a business still answers through
 * the exact match; at an organization id it answers only through a parent the
 * `business` module's contributor names, so the ladder, its module narrowing
 * and every route asking `permission.business.edit` at a listing serve
 * "user/location permissions" without a second set of roles.
 */
export const PARENT_ROLE_SCOPES = ['network', 'business'] as const satisfies readonly RoleScope[];

/**
 * The grants that could confer `permissionKey` at a subject beneath their own
 * scope — the ones worth asking the subject's parents about.
 *
 * Pure, so `RbacService.can` asks the parent lookup (a query) only for an
 * account that holds such a grant at all: every other account pays nothing.
 * A grant with a `NULL` scope is left out — it already answered through
 * {@link grantsAllow}.
 */
export function grantsReachingChildren(
  grants: readonly RoleGrant[],
  permissionKey: PermissionKey,
): readonly RoleGrant[] {
  return grants.filter((grant) => {
    if (grant.scopeId === null) return false;
    const definition = roleDefinition(grant.role);
    if (definition === undefined) return false;
    if (!(PARENT_ROLE_SCOPES as readonly RoleScope[]).includes(definition.scope)) return false;
    return grantAllows(grant, permissionKey, grant.scopeId);
  });
}

/**
 * Everything these grants confer anywhere, module narrowing applied.
 *
 * The scope-blind answer, which is what an admin route needs: `/admin/config`
 * is not about a business, so "does this person hold `permission.config.edit`
 * at all" is the whole question.
 */
export function permissionsForGrants(grants: readonly RoleGrant[]): readonly PermissionKey[] {
  const granted = new Set<PermissionKey>();
  for (const grant of grants) {
    for (const key of roleDefinition(grant.role)?.permissions ?? []) {
      if (grantAllows(grant, key, grant.scopeId ?? undefined)) granted.add(key);
    }
  }
  return [...granted];
}

/**
 * PDD §6 step 5 — `rbac.allows(ctx.roles, key)`.
 *
 * **A feature key that no permission gates is allowed.** That is the ordinary
 * case: most of JEIGER's capabilities are governed by a plan, and a consumer
 * holds no roles at all, so a default of "deny" would refuse every user every
 * feature. Where a key *is* gated, holding **any one** of its gating
 * permissions is enough — OR within a key, the same shape flag targeting uses
 * within a dimension — because two permissions gating one key means two
 * different roles legitimately reach it.
 *
 * This is a platform-wide answer and deliberately ignores scope: `can()` is
 * asked "may this person do this at all", and *which* business or group is a
 * question the controller answers with `RbacService.can(userId, permission,
 * scopeId)`.
 */
export function rbacAllows(roleKeys: readonly string[], featureKey: FeatureKey): boolean {
  const gating = PERMISSIONS_GATING.get(featureKey);
  if (gating === undefined || gating.length === 0) return true;

  const held = new Set(permissionsForRoles(roleKeys));
  return gating.some((entry) => held.has(entry));
}

/** True when any of these roles is one of the sixteen internal roles. */
export function hasInternalRole(roleKeys: readonly string[]): boolean {
  return roleKeys.some((key) => roleDefinition(key)?.scope === 'internal');
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes — `/admin/roles` and `/admin/users/:id/roles`
 * ---------------------------------------------------------------------------
 */

export const PermissionSummarySchema = z
  .object({
    key: PermissionKeySchema,
    label: z.string(),
    description: z.string(),
    mutating: z.boolean(),
    scopes: z.array(RoleScopeSchema),
  })
  .strict();
export type PermissionSummary = z.infer<typeof PermissionSummarySchema>;

export const RoleSummarySchema = z
  .object({
    key: RoleKeySchema,
    scope: RoleScopeSchema,
    label: z.string(),
    description: z.string(),
    permissions: z.array(PermissionKeySchema),
  })
  .strict();
export type RoleSummary = z.infer<typeof RoleSummarySchema>;

/**
 * One row of `user_roles`, as the console renders it.
 *
 * `scopeId` is `null` for a platform-wide grant. `jobTitle`, `locationIds` and
 * `modules` are feature map §38's business-team columns and are null or empty
 * for every other scope.
 */
export const RoleAssignmentSchema = z
  .object({
    id: IdSchema,
    userId: IdSchema,
    role: RoleKeySchema,
    scope: RoleScopeSchema,
    scopeId: IdSchema.nullable(),
    jobTitle: z.string().nullable(),
    locationIds: z.array(IdSchema),
    modules: z.array(z.string()),
    grantedBy: IdSchema.nullable(),
    grantedAt: IsoDateTimeSchema,
  })
  .strict();
export type RoleAssignment = z.infer<typeof RoleAssignmentSchema>;

/**
 * `GET /me/roles` — what the caller holds, and therefore what a console may
 * draw (`CFG-2`, feature map §38).
 *
 * ## Why this exists at all
 *
 * `Principal.roles` is assembled per request from `RbacService` and is
 * deliberately **not** a token claim — a revoked role has to take effect on the
 * next request rather than when an access token happens to lapse. It is also
 * not on `AuthenticatedUser`, so until now nothing on the wire could answer
 * "am I staff?". An admin console cannot render its own gate without that, and
 * probing an admin route for a 403 answers the narrower question badly: it says
 * whether you may do *one* thing, not which of sixty permissions you hold.
 *
 * ## It needs no privilege, because it is about yourself
 *
 * The same posture `GET /me/profile` and `GET /me/mfa` take. A caller learns
 * their own grants and nothing about anybody else's; `GET /admin/users/:id/roles`
 * is the route that reads somebody else's and it is gated at
 * `permission.role.read`.
 *
 * ## `permissions` is derived, never stored
 *
 * `permissionsForGrants` walks the catalogue, so a permission added to a role
 * definition tomorrow appears here with no migration — and the Read-only
 * Auditor, which `rbac.ts` derives as every non-mutating internal permission,
 * is correct by construction rather than by a list somebody has to maintain.
 * A console asks "do I hold `permission.config.edit`?" and renders an editor or
 * a value; it never branches on a role name.
 */
export const MyRolesSchema = z
  .object({
    /**
     * The caller's own id.
     *
     * Not a privilege — it is the account asking — and the console needs it for
     * the one question the rest of this payload cannot answer: *which audit
     * rows are mine?* `admin_audit.actor_id` is a user id, so a console that
     * did not know its own would be unable to filter the log by the person
     * reading it.
     */
    userId: IdSchema,
    /**
     * Every role key this account holds, at every scope.
     *
     * `z.string()` and not `RoleKeySchema`, matching `RoleGrant.role`: a
     * `user_roles` row can hold a key the catalogue has since dropped, and that
     * grant confers nothing — `roleDefinition` returns undefined, so it adds no
     * permission and does not make the account internal. Reporting it is more
     * useful than omitting it, because "you hold a role that no longer exists"
     * is the explanation for a console that looks emptier than expected.
     */
    roles: z.array(z.string()),
    /** Every permission those roles grant, de-duplicated. */
    permissions: z.array(PermissionKeySchema),
    /**
     * True when any held role is one of the sixteen internal roles.
     *
     * On the wire rather than left to the client, because "is this person
     * staff" is `roleDefinition(key)?.scope === 'internal'` and a client that
     * recomputed it would need the whole role catalogue to do so.
     */
    internal: z.boolean(),
    /**
     * The administrator acting as this account, when the session is an
     * impersonation (`AUTH-7`); `null` for every ordinary session.
     *
     * Here as well as on the principal because it is what the banner renders,
     * and because an impersonated session reaches no gated route — a console
     * that did not know would draw controls that always refuse.
     */
    impersonatedBy: IdSchema.nullable(),
  })
  .strict();
export type MyRoles = z.infer<typeof MyRolesSchema>;

/*
 * ---------------------------------------------------------------------------
 * Wire shapes — `/admin/audit`
 * ---------------------------------------------------------------------------
 */

/**
 * One `admin_audit` row, as the viewer renders it (`CFG-2`, feature map §38's
 * "Immutable audit log of every admin action").
 *
 * `before` and `after` are the columns the table already carries, and they are
 * `unknown` rather than a shape: every admin mutation in the platform writes
 * here — a config value, a flag's targeting, a role grant, a moderation
 * decision — and they are not one type. The viewer diffs them structurally.
 *
 * `actorId` is nullable because a change made by a job rather than a person has
 * no actor, which is a fact worth keeping rather than papering over with a
 * synthetic id.
 */
export const AuditEntrySchema = z
  .object({
    id: IdSchema,
    actorId: IdSchema.nullable(),
    action: z.string(),
    entityType: z.string(),
    /** Text, not a uuid: a config key and a flag key are both entity ids here. */
    entityId: z.string(),
    before: z.unknown(),
    after: z.unknown(),
    at: IsoDateTimeSchema,
  })
  .strict();
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

/**
 * A page of the log, newest first.
 *
 * Keyset rather than offset, on `(at, id)`: the table only ever grows at the
 * head, so an offset into it skips rows as new ones arrive — and an audit log
 * that silently omits a row while somebody pages through it is the one kind of
 * log that must not.
 */
export const AuditPageSchema = z
  .object({
    items: z.array(AuditEntrySchema),
    /** Opaque. Pass it back as `cursor`; `null` when there is no more. */
    nextCursor: z.string().nullable(),
  })
  .strict();
export type AuditPage = z.infer<typeof AuditPageSchema>;

/** The body of a grant. `scopeId` is required for every scope but `internal`. */
export const GrantRoleSchema = z
  .object({
    role: RoleKeySchema,
    scopeId: IdSchema.optional(),
    jobTitle: z.string().trim().min(1).max(80).optional(),
    locationIds: z.array(IdSchema).max(200).optional(),
    modules: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
  })
  .strict()
  .refine(
    (value) => (roleDefinition(value.role)?.scope === 'internal') === (value.scopeId === undefined),
    {
      message: 'An internal role is granted platform-wide; every other scope needs a scopeId.',
      path: ['scopeId'],
    },
  );
export type GrantRole = z.infer<typeof GrantRoleSchema>;

/*
 * ---------------------------------------------------------------------------
 * Counts, so a miscount is a failing test rather than a silent omission
 * ---------------------------------------------------------------------------
 */

/** Feature map §38 names sixteen internal roles. */
export const INTERNAL_ROLE_COUNT = 16;
/** Feature map §38's business ladder has eight rungs. */
export const BUSINESS_ROLE_COUNT = 8;
/** Feature map §10 names six organizer roles, one of them network-scoped. */
export const ORGANIZER_ROLE_COUNT = 6;

/** Only keys whose audience is exactly `business` may be role-gated — see the header. */
export function gatedFeatureKeys(): readonly FeatureKey[] {
  return [...PERMISSIONS_GATING.keys()];
}

/** True when a key's plan audience is business and nothing else. */
export function isBusinessOnlyFeature(key: FeatureKey): boolean {
  const audience = FEATURE_KEY_META[key].audience;
  return audience.length === 1 && audience[0] === 'business';
}
