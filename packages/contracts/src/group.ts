/**
 * Groups and communities — `GRP-1`, `GRP-2`, `GRP-3` (feature map §10, PDD §4
 * `group`).
 *
 * Shapes, and four **rules** that are here rather than in `apps/api` for the
 * reason `scoreBusinessDuplicate` and `evaluateCategoryEligibility` are: each
 * is a decision that must read identically in the API, in the admin console
 * previewing a threshold change, and in a unit test with no database.
 *
 *  - **`canTransitionGroup`** — §10's "approval workflow (pending →
 *    approved/rejected)" plus close, restore, suspend and delete, as a table
 *    rather than as a chain of `if`s spread across a service.
 *  - **`groupVisibilityFor`** — §10's "Public vs private groups (hide member
 *    list/descriptions/locations/discussions/albums)". One function answers
 *    what a given viewer may see, so the detail route, the member directory,
 *    the search document and P51's UI cannot disagree about it.
 *  - **`isGroupSlugValid`** — §10's "custom URL … slug rules". A group's URL is
 *    *chosen*, unlike a business's, which is derived from its name — so the
 *    rules are an administrator's and the check is a pure predicate.
 *  - **`scoreGroupDuplicate`** — §10's "duplicate detection". Name and
 *    proximity only, and **no auto-reject verdict**: §10 lists duplicate
 *    detection beside "reviewer notes", which makes it an annotation on a queue
 *    item rather than a refusal. That is the one place it deliberately differs
 *    from `scoreBusinessDuplicate`, whose `autoRejectScore` exists because §8's
 *    submission queue is allowed to turn a listing away outright.
 *
 * What is deliberately *not* here: a flagged-keyword list. §10 asks the
 * approval workflow to surface "flagged keywords", and the wordlist is a
 * *policy* document that differs by jurisdiction, brand and language — so it is
 * the `moderation.prohibited_terms` config row that `PolicyScanService` reads,
 * shipped empty, and the finding comes back as `POLICY_FINDING_KINDS`'
 * `prohibited_term`. The same argument `profile.display_name_pattern` and
 * `product.url_policy`'s `blockedHosts` each record.
 */

import { z } from 'zod';
import { nameSimilarity, haversineMetres } from './business.js';
import { GroupUpgradesSchema, PublicSponsorSchema } from './business-page.js';
import type { Coordinates } from './geo.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabularies
 * ---------------------------------------------------------------------------
 */

/**
 * The lifecycle of a group.
 *
 * Six states, and each answers a different question about why a group is not
 * live — the same argument `BUSINESS_STATUSES` makes for having six rather than
 * two:
 *
 * - `pending` — created and waiting for §10's approval queue. Only its
 *   organizers can see it.
 * - `approved` — live.
 * - `rejected` — a reviewer turned it down. Terminal; the organizer creates a
 *   new one rather than resubmitting, because the reviewer's decision names
 *   *this* submission and an edit-and-retry loop would make the decision note
 *   meaningless.
 * - `closed` — the organizer ended it. §10 pairs "close" with "restore", so
 *   this is the one non-terminal way out of `approved`.
 * - `suspended` — a Trust & Safety action (`ENFORCEMENT_ACTIONS.suspend_group`).
 *   Distinct from `closed` because an organizer may restore what they closed
 *   and may not lift a suspension.
 * - `deleted` — soft. The row stays so the slug is not recycled onto somebody
 *   else's URL and so `admin_audit` still resolves what it names.
 */
export const GROUP_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'closed',
  'suspended',
  'deleted',
] as const;
export const GroupStatusSchema = z.enum(GROUP_STATUSES);
export type GroupStatus = z.infer<typeof GroupStatusSchema>;

/** The statuses a group is reachable by somebody who is not one of its organizers. */
export const PUBLIC_GROUP_STATUSES: readonly GroupStatus[] = ['approved'];

/**
 * Who may reach a group at all (`GRP-2`).
 *
 * `private` is not "invisible": §10's hide options are what decide *which parts*
 * a non-member cannot see, and they are a separate field. What `private` itself
 * decides is search — see `GROUP_HIDDEN_SECTIONS`.
 */
export const GROUP_VISIBILITIES = ['public', 'private'] as const;
export const GroupVisibilitySchema = z.enum(GROUP_VISIBILITIES);
export type GroupVisibility = z.infer<typeof GroupVisibilitySchema>;

/**
 * §10's five hide options, verbatim: "hide member list/descriptions/locations/
 * discussions/albums".
 *
 * A closed set rather than free-form flags, because each name is a section of
 * the group page that a renderer has to know about, and one nobody renders is a
 * setting that silently does nothing.
 */
export const GROUP_HIDDEN_SECTIONS = [
  'member_list',
  'descriptions',
  'locations',
  'discussions',
  'albums',
] as const;
export const GroupHiddenSectionSchema = z.enum(GROUP_HIDDEN_SECTIONS);
export type GroupHiddenSection = z.infer<typeof GroupHiddenSectionSchema>;

/** §10's "open vs approval" membership. */
export const GROUP_MEMBERSHIP_POLICIES = ['open', 'approval'] as const;
export const GroupMembershipPolicySchema = z.enum(GROUP_MEMBERSHIP_POLICIES);
export type GroupMembershipPolicy = z.infer<typeof GroupMembershipPolicySchema>;

/**
 * Where one person stands with one group.
 *
 * `removed` and `banned` are two values rather than a `banned` boolean because
 * §10 asks for "remove/ban/reinstate" as three verbs: a removed person may ask
 * to join again, a banned one may not, and reinstating is the transition out of
 * either. `left` is separate from `removed` so a directory can tell somebody who
 * walked from somebody who was shown the door.
 */
export const GROUP_MEMBER_STATUSES = ['pending', 'active', 'left', 'removed', 'banned'] as const;
export const GroupMemberStatusSchema = z.enum(GROUP_MEMBER_STATUSES);
export type GroupMemberStatus = z.infer<typeof GroupMemberStatusSchema>;

/*
 * ---------------------------------------------------------------------------
 * The approval and lifecycle state machine (`GRP-1`)
 * ---------------------------------------------------------------------------
 */

/**
 * Every legal move, as data.
 *
 * Written as a table so that "which transitions exist" is a thing a reader can
 * check against feature map §10 in one glance, and so the exhaustive test is a
 * loop rather than thirty hand-written cases. A state absent from a row's list
 * is refused; a state with an empty list is terminal.
 *
 * `rejected` and `deleted` are terminal on purpose. Reversing a rejection would
 * mean a decision note attached to a group that is now live and may have been
 * edited since; reversing a delete would resurrect a URL somebody may have
 * been told was gone. Both are "create a new group", which is one row rather
 * than an audit trail nobody can read.
 */
export const GROUP_STATUS_TRANSITIONS: Readonly<Record<GroupStatus, readonly GroupStatus[]>> = {
  pending: ['approved', 'rejected', 'deleted'],
  approved: ['closed', 'suspended', 'deleted'],
  // A reviewer's refusal stands. See the header.
  rejected: [],
  // §10's "close/restore": `closed → approved` is the restore.
  closed: ['approved', 'suspended', 'deleted'],
  // Only Trust & Safety leaves a suspension, and it leaves it to `approved`.
  suspended: ['approved', 'deleted'],
  deleted: [],
};

/** May this group move from `from` to `to`? A move to the same state is not a move. */
export function canTransitionGroup(from: GroupStatus, to: GroupStatus): boolean {
  return GROUP_STATUS_TRANSITIONS[from].includes(to);
}

/*
 * ---------------------------------------------------------------------------
 * Privacy (`GRP-2`)
 * ---------------------------------------------------------------------------
 */

/** What a group's privacy settings are, as the row stores them. */
export const GroupPrivacySchema = z
  .object({
    visibility: GroupVisibilitySchema,
    /** Only meaningful while `private`; kept across a change so nothing is lost. */
    hidden: z.array(GroupHiddenSectionSchema).max(GROUP_HIDDEN_SECTIONS.length),
    /**
     * §10 calls the change to `private` permanent. Once true, the group cannot
     * go back to `public`.
     */
    locked: z.boolean(),
  })
  .strict();
export type GroupPrivacy = z.infer<typeof GroupPrivacySchema>;

/** How the person asking relates to the group. */
export type GroupViewerRelation = 'organizer' | 'member' | 'outsider';

/** What one viewer may see of one group. */
export interface GroupVisibilityDecision {
  /** False means the group itself is a 404 for this viewer. */
  readonly canSee: boolean;
  /** The sections this viewer must not be shown. Empty for an organizer. */
  readonly hidden: readonly GroupHiddenSection[];
  /** Whether this group belongs in `group_index` at all. */
  readonly indexable: boolean;
}

/**
 * §10's privacy row, as one function.
 *
 * Three rules, and stating them together is the point — spread across a detail
 * route, a directory route and a search contributor they would drift:
 *
 * 1. **Status decides existence.** Only an organizer sees a group that is not
 *    `approved`; everybody else gets the same answer they would get for an id
 *    that was never real.
 * 2. **A private group hides its sections from outsiders only.** A member of a
 *    private group is inside it, and §10's hide options are about people who
 *    are not — hiding the member list from the members would make the setting
 *    useless rather than private.
 * 3. **Indexable means `approved` and `public`.** A private group is *removed*
 *    from `group_index` rather than kept in it with `searchable: false`.
 *    `searchable: false` exists for a source that still wants the document
 *    available to a privileged reader (P65's `people_index`); a private group
 *    has no such reader, and a document nobody may ever match is a copy of the
 *    group's name and description sitting in a store that does not need it.
 */
export function groupVisibilityFor(
  group: Pick<GroupPrivacy, 'visibility' | 'hidden'> & { readonly status: GroupStatus },
  relation: GroupViewerRelation,
): GroupVisibilityDecision {
  const live = PUBLIC_GROUP_STATUSES.includes(group.status);
  const indexable = live && group.visibility === 'public';

  if (relation === 'organizer') {
    return { canSee: group.status !== 'deleted', hidden: [], indexable };
  }
  if (!live) return { canSee: false, hidden: [...group.hidden], indexable };

  return {
    canSee: true,
    hidden: relation === 'member' || group.visibility === 'public' ? [] : [...group.hidden],
    indexable,
  };
}

/*
 * ---------------------------------------------------------------------------
 * Slug rules (`GRP-1`, feature map §10 "custom URL … slug rules")
 * ---------------------------------------------------------------------------
 */

/**
 * The shape of the `group.slug_rules` config row.
 *
 * A group's URL is *chosen by its organizer*, which is the difference from a
 * business's — `BusinessService.uniqueSlug` derives one from the name and
 * appends a number on collision, and nobody ever types it. So a group needs a
 * *validator* rather than a generator, and §10 puts the rules in the Super
 * Admin column.
 *
 * `reserved` ships **empty**. A reserved-word list is an editorial decision —
 * which names the platform keeps for itself — and inventing one here would be
 * the trap `blockedHosts` and `business.highlight_keys` each record. The gate
 * is real; the list is an administrator's.
 */
export const GroupSlugRulesSchema = z
  .object({
    minLength: z.int().min(1).max(200),
    maxLength: z.int().min(1).max(200),
    /** Slugs nobody may take. Compared exactly, after normalisation. */
    reserved: z.array(z.string().trim().toLowerCase().min(1).max(200)).max(10_000),
  })
  .strict()
  .refine((rules) => rules.maxLength >= rules.minLength, {
    message: 'maxLength must be at least minLength',
    path: ['maxLength'],
  });
export type GroupSlugRules = z.infer<typeof GroupSlugRulesSchema>;

/** Why a chosen URL was refused. Each reaches the organizer as a field error. */
export type GroupSlugProblem = 'too_short' | 'too_long' | 'malformed' | 'reserved';

/**
 * Is this a URL an organizer may take?
 *
 * The shape check is the same one `TaxonomySlugSchema` applies — lower-case
 * kebab starting with an alphanumeric — because a group URL sits beside a
 * category URL in the same address space and two answers to "what is a slug"
 * is one too many. Length and the reserved list come from configuration.
 *
 * Order matters: shape is reported before length, so somebody who typed
 * `My Group!` is told the characters are wrong rather than that it is two
 * characters too long.
 */
export function groupSlugProblem(
  slug: string,
  rules: GroupSlugRules,
): GroupSlugProblem | undefined {
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(slug)) return 'malformed';
  if (slug.length < rules.minLength) return 'too_short';
  if (slug.length > rules.maxLength) return 'too_long';
  if (rules.reserved.includes(slug)) return 'reserved';
  return undefined;
}

export function isGroupSlugValid(slug: string, rules: GroupSlugRules): boolean {
  return groupSlugProblem(slug, rules) === undefined;
}

/*
 * ---------------------------------------------------------------------------
 * Social links and the allowed-domain policy (feature map §10)
 * ---------------------------------------------------------------------------
 */

/**
 * The shape of the `group.allowed_domains` config row — §10's Super Admin
 * "allowed domains".
 *
 * Two halves with different arguments, exactly as `ProductUrlPolicySchema`
 * records:
 *
 * - `schemes` ships as `['https']`, which is a *security posture* rather than a
 *   product decision: an `http` link on a public group page is a downgrade, and
 *   a `javascript:` one is an attack the moment it reaches an anchor.
 * - `hosts` ships **empty, and empty means unrestricted**. No document names a
 *   single permitted domain, so a non-empty default would be an editorial
 *   decision; and defaulting an *allow*-list to "nothing is allowed" would ship
 *   a group page that cannot carry the social links §10 asks it to carry.
 */
export const GroupAllowedDomainsSchema = z
  .object({
    /** Lower-case, without the colon. */
    schemes: z.array(z.string().trim().toLowerCase().min(2).max(20)).min(1).max(10),
    /** Empty means every host. Otherwise a host equal to one of these, or a subdomain of it. */
    hosts: z.array(z.string().trim().toLowerCase().min(1).max(253)).max(10_000),
  })
  .strict();
export type GroupAllowedDomains = z.infer<typeof GroupAllowedDomainsSchema>;

/**
 * Does this link pass the policy?
 *
 * Parsed with `URL` rather than matched with a pattern, so the host compared
 * against the list is the host a browser would navigate to — the whole class of
 * bug where `https://evil.test\@good.test/` reads one way to a regular
 * expression and another to the browser. A **subdomain of an allowed host is
 * allowed**, on a label boundary, so allowing `example.test` also allows
 * `www.example.test` and does not allow `notexample.test`.
 *
 * Anything that does not parse is refused: this function stands between an
 * organizer's typing and an anchor on a public page, and "I could not tell" has
 * to mean no.
 */
export function isGroupLinkAllowed(url: string, policy: GroupAllowedDomains): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  const scheme = parsed.protocol.replace(/:$/u, '').toLowerCase();
  if (!policy.schemes.includes(scheme)) return false;
  if (policy.hosts.length === 0) return true;

  const host = parsed.hostname.toLowerCase();
  return policy.hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** One entry of §10's "social links". */
export const GroupSocialLinkSchema = z
  .object({
    /** What the organizer calls it: `Instagram`, `Our site`. Rendered as the link text. */
    label: z.string().trim().min(1).max(60),
    url: z.url().max(2000),
  })
  .strict();
export type GroupSocialLink = z.infer<typeof GroupSocialLinkSchema>;

/*
 * ---------------------------------------------------------------------------
 * Duplicate detection (feature map §10)
 * ---------------------------------------------------------------------------
 */

/**
 * The shape of the `group.duplicate_thresholds` config row.
 *
 * Three numbers rather than `DuplicateThresholdsSchema`'s four, and the missing
 * one is the point: there is **no `autoRejectScore`**. §10 lists duplicate
 * detection beside "flagged keywords" and "reviewer notes", which are both
 * annotations on a queue item — so a likely duplicate goes to a human with the
 * match attached, and never straight back to the organizer. §8's business
 * submission queue is allowed to refuse outright because a duplicate listing is
 * a directory error; two similarly named running clubs in one city are two
 * running clubs.
 */
export const GroupDuplicateThresholdsSchema = z
  .object({
    /** How alike two folded names must be before name is a signal at all. */
    nameSimilarity: z.number().min(0).max(1),
    /** How close two groups' locations must be before proximity is a signal. */
    distanceM: z.int().min(1).max(1_000_000),
    /** At or above this score the match is shown to the reviewer. */
    reviewScore: z.number().min(0).max(1),
  })
  .strict();
export type GroupDuplicateThresholds = z.infer<typeof GroupDuplicateThresholdsSchema>;

/** The half of a group that duplicate detection compares. */
export interface GroupDuplicateCandidate {
  readonly name: string;
  readonly coordinates?: Coordinates | null | undefined;
}

export interface GroupDuplicateSignals {
  readonly nameSimilarity: number;
  /** `null` when either side has no pin — unknown, which is not the same as far. */
  readonly distanceM: number | null;
}

export interface GroupDuplicateScore {
  readonly score: number;
  readonly signals: GroupDuplicateSignals;
  readonly verdict: 'distinct' | 'review';
}

/**
 * How alike two groups are.
 *
 * **Name and proximity are a conjunction**, the same shape
 * `scoreBusinessDuplicate` uses and for the same reason: a common name in
 * another country is not a duplicate, and two unrelated groups meeting in one
 * city are not either. So the score is the name similarity, and it only counts
 * when the two are close enough to be the same community.
 *
 * **A missing pin does not make two groups near.** An online group and a
 * Berlin group with identical names score zero here rather than one, because
 * "we do not know where either is" is not evidence that they are the same. The
 * cost is a duplicate a reviewer has to notice by hand; the alternative cost is
 * every same-named online group being flagged against every other, which is a
 * queue nobody reads.
 */
export function scoreGroupDuplicate(
  subject: GroupDuplicateCandidate,
  candidate: GroupDuplicateCandidate,
  thresholds: GroupDuplicateThresholds,
): GroupDuplicateScore {
  const similarity = nameSimilarity(subject.name, candidate.name);
  const distanceM =
    subject.coordinates == null || candidate.coordinates == null
      ? null
      : Math.round(haversineMetres(subject.coordinates, candidate.coordinates));

  const near = distanceM !== null && distanceM <= thresholds.distanceM;
  const score = near && similarity >= thresholds.nameSimilarity ? similarity : 0;

  return {
    score,
    signals: { nameSimilarity: similarity, distanceM },
    verdict: score >= thresholds.reviewScore ? 'review' : 'distinct',
  };
}

/** The strongest match in a candidate set, or `undefined` if none reached review. */
export function strongestGroupDuplicate<T extends { readonly score: GroupDuplicateScore }>(
  scored: readonly T[],
): T | undefined {
  return scored
    .filter((entry) => entry.score.verdict === 'review')
    .reduce<T | undefined>(
      (best, entry) => (best === undefined || entry.score.score > best.score.score ? entry : best),
      undefined,
    );
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

/** One of §10's "up to 5 membership questions". */
export const GroupMembershipQuestionSchema = z
  .object({
    id: IdSchema,
    position: z.int().min(0),
    prompt: z.string().trim().min(1).max(300),
    required: z.boolean(),
  })
  .strict();
export type GroupMembershipQuestion = z.infer<typeof GroupMembershipQuestionSchema>;

/** One person's answers, keyed by question id. */
export const GroupMembershipAnswersSchema = z.record(IdSchema, z.string().trim().max(4000));
export type GroupMembershipAnswers = z.infer<typeof GroupMembershipAnswersSchema>;

/**
 * One group, **as the API sends it** (`GroupResponse` in `apps/api`).
 *
 * P51 corrected this shape: until then it described the row (a `privacy`
 * object, a non-null `memberCount`) rather than the wire, and nothing parsed
 * with it, so nothing noticed. The difference that matters is privacy
 * presentation — `memberCount` is `null`, not zero, when the member list is
 * hidden from this viewer, and `hiddenForViewer` names what was withheld so a
 * client says "the organizers have hidden this" instead of drawing an empty
 * section.
 */
export const GroupSchema = z
  .object({
    id: IdSchema,
    slug: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    description: z.string().nullable(),
    coverMediaId: IdSchema.nullable(),
    /**
     * §25 row 4's two additions (P82). Present only while the group holds
     * `can('branding')`, resolved on the primary organizer's plan — the columns
     * are never cleared by a lapse, so buying the plan again brings the logo
     * back (ADR-090 §2). An administrator's read carries the row itself.
     */
    logoMediaId: IdSchema.nullable(),
    websiteUrl: z.url().max(2_048).nullable(),
    /** §25 row 5: approved sponsors in the organizer's order, or none. */
    sponsors: z.array(PublicSponsorSchema),
    /**
     * Which §25 upgrades this page carries, resolved on the primary
     * organizer's plan. An **organizer** reading their own group gets the
     * stored `logoMediaId` and `websiteUrl` whatever these say, so their
     * console can tell "not included at the moment" from "never set" —
     * the `hiddenSections` arrangement, one field along.
     */
    upgrades: GroupUpgradesSchema,
    categoryId: IdSchema.nullable(),
    locationId: IdSchema.nullable(),
    currency: CurrencyCodeSchema,
    topicIds: z.array(IdSchema),
    socialLinks: z.array(GroupSocialLinkSchema),
    status: GroupStatusSchema,
    visibility: GroupVisibilitySchema,
    /** §10's permanent privacy change, once made. */
    privacyLocked: z.boolean(),
    membershipPolicy: GroupMembershipPolicySchema,
    /** §10's "photo requirement": a joiner must have a profile photo. */
    photoRequired: z.boolean(),
    primaryOrganizerId: IdSchema.nullable(),
    /** `null` — never zero — when the member list is hidden from this viewer. */
    memberCount: z.int().min(0).nullable(),
    /** The sections this viewer must not be shown; `groupVisibilityFor`'s answer. */
    hiddenForViewer: z.array(GroupHiddenSectionSchema),
    /** The configured hide options — sent to an organizer only. */
    hiddenSections: z.array(GroupHiddenSectionSchema).optional(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Group = z.infer<typeof GroupSchema>;

export const GroupMemberSchema = z
  .object({
    id: IdSchema,
    groupId: IdSchema,
    userId: IdSchema,
    /** The profile display name (P51), or `null` for somebody who has none. */
    displayName: z.string().nullable(),
    status: GroupMemberStatusSchema,
    /** §10's "custom titles". */
    customTitle: z.string().min(1).max(200).nullable(),
    /** The organizer roles this member holds at this group, from `user_roles`. */
    roles: z.array(z.string()),
    joinedAt: IsoDateTimeSchema.nullable(),
    lastActiveAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    /** Present only for a viewer holding `permission.membership.manage`. */
    answers: z.record(z.string(), z.string()).optional(),
  })
  .strict();
export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const GroupMemberListSchema = z
  .object({ items: z.array(GroupMemberSchema), total: z.int().min(0) })
  .strict();
export type GroupMemberList = z.infer<typeof GroupMemberListSchema>;

export const GroupQuestionListSchema = z.array(GroupMembershipQuestionSchema);

export const GROUP_VIEWER_RELATIONS = ['organizer', 'member', 'outsider'] as const;

/**
 * `GET /groups/:groupId/members/me` — how the caller stands with a group (P51).
 *
 * `relation` is what `groupVisibilityFor` is asked with; `membership` is the
 * row, which is what tells "asked and waiting" (`pending`) from "never asked"
 * (`null`) — both of which `relation` folds into `outsider`.
 */
export const GroupViewerSchema = z
  .object({
    relation: z.enum(GROUP_VIEWER_RELATIONS),
    membership: GroupMemberSchema.nullable(),
  })
  .strict();
export type GroupViewer = z.infer<typeof GroupViewerSchema>;

/**
 * `GET /me/groups` — one group the caller holds an organizer role at (P51).
 *
 * The group twin of `MyBusinessSchema`, for the same reason: a console scoped
 * to one group has to know what this account may do **there**, and
 * `GET /me/roles` flattens scope on purpose.
 */
export const MyGroupSchema = z
  .object({
    id: IdSchema,
    slug: z.string(),
    name: z.string(),
    status: GroupStatusSchema,
    visibility: GroupVisibilitySchema,
    memberCount: z.int().min(0),
    /** Group-scoped role keys held **at this group**. */
    roles: z.array(z.string()),
    /** What those roles confer **here**. The console gates on these. */
    permissions: z.array(z.string()),
  })
  .strict();
export type MyGroup = z.infer<typeof MyGroupSchema>;

export const MyGroupsSchema = z.object({ items: z.array(MyGroupSchema) }).strict();
export type MyGroups = z.infer<typeof MyGroupsSchema>;

/*
 * ---------------------------------------------------------------------------
 * Form inputs (P51)
 *
 * What a Server Action may send. The API re-validates every one with its own
 * DTO; these exist so a malformed submission comes back as field errors before
 * it leaves the app. **Ceilings only**: the product limits
 * (`group.membership_questions_max`, `group.slug_rules`,
 * `group.allowed_domains`) are config rows the API resolves, and restating
 * them here would be a second answer that drifts.
 * ---------------------------------------------------------------------------
 */

const GroupSocialLinkInputSchema = z
  .object({
    label: z.string().trim().min(1).max(60),
    url: z.url().max(2_000),
  })
  .strict();

export const GroupCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    slug: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(100_000).optional(),
    currency: CurrencyCodeSchema.optional(),
    membershipPolicy: GroupMembershipPolicySchema,
    photoRequired: z.boolean(),
    socialLinks: z.array(GroupSocialLinkInputSchema).max(50).optional(),
  })
  .strict();
export type GroupCreateInput = z.infer<typeof GroupCreateInputSchema>;

export const GroupUpdateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    slug: z.string().trim().min(1).max(200),
    description: z.string().trim().max(100_000).nullable(),
    membershipPolicy: GroupMembershipPolicySchema,
    photoRequired: z.boolean(),
    socialLinks: z.array(GroupSocialLinkInputSchema).max(50),
  })
  .strict();
export type GroupUpdateInput = z.infer<typeof GroupUpdateInputSchema>;

export const GroupPrivacyInputSchema = z
  .object({
    visibility: GroupVisibilitySchema,
    hidden: z.array(GroupHiddenSectionSchema).max(GROUP_HIDDEN_SECTIONS.length),
  })
  .strict();
export type GroupPrivacyInput = z.infer<typeof GroupPrivacyInputSchema>;

/** The API's engineering ceiling on one form; the product limit is config. */
export const GROUP_QUESTIONS_CEILING = 20;

export const GroupQuestionsInputSchema = z
  .object({
    questions: z
      .array(
        z.object({ prompt: z.string().trim().min(1).max(300), required: z.boolean() }).strict(),
      )
      .max(GROUP_QUESTIONS_CEILING),
  })
  .strict();
export type GroupQuestionsInput = z.infer<typeof GroupQuestionsInputSchema>;

export const GroupJoinInputSchema = z.object({ answers: GroupMembershipAnswersSchema }).strict();
export type GroupJoinInput = z.infer<typeof GroupJoinInputSchema>;

export const MembershipDecisionInputSchema = z
  .object({
    userId: IdSchema,
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().min(1).max(4_000).optional(),
  })
  .strict();
export type MembershipDecisionInput = z.infer<typeof MembershipDecisionInputSchema>;

/** §10's "remove/ban/reinstate", as the status each one writes. */
export const MEMBER_STATUS_CHANGES = ['removed', 'banned', 'active'] as const;

export const MemberStatusInputSchema = z
  .object({
    userId: IdSchema,
    status: z.enum(MEMBER_STATUS_CHANGES),
    note: z.string().trim().min(1).max(4_000).optional(),
  })
  .strict();
export type MemberStatusInput = z.infer<typeof MemberStatusInputSchema>;

export const MemberTitleInputSchema = z
  .object({ userId: IdSchema, customTitle: z.string().trim().min(1).max(200).nullable() })
  .strict();
export type MemberTitleInput = z.infer<typeof MemberTitleInputSchema>;

export const GroupTransferInputSchema = z.object({ userId: IdSchema }).strict();
export type GroupTransferInput = z.infer<typeof GroupTransferInputSchema>;

/**
 * The organizer roles a group may hand out through its own routes.
 *
 * `group.primary_organizer` is absent, and that is the rule rather than an
 * oversight: there is exactly one, and moving it is `permission.group.transfer`
 * — a different decision with a different permission and a different audit
 * entry. A grant route that could also mint a second owner would make the
 * transfer route decorative.
 */
export const ASSIGNABLE_GROUP_ROLES = [
  'group.co_organizer',
  'group.assistant_organizer',
  'group.event_organizer',
  'group.event_host',
] as const;
export type AssignableGroupRole = (typeof ASSIGNABLE_GROUP_ROLES)[number];

export function isAssignableGroupRole(value: string): value is AssignableGroupRole {
  return (ASSIGNABLE_GROUP_ROLES as readonly string[]).includes(value);
}

/** The role the creator of a group holds, and the one a transfer moves. */
export const PRIMARY_ORGANIZER_ROLE = 'group.primary_organizer';

export const OrganizerGrantInputSchema = z
  .object({ userId: IdSchema, role: z.enum(ASSIGNABLE_GROUP_ROLES) })
  .strict();
export type OrganizerGrantInput = z.infer<typeof OrganizerGrantInputSchema>;
