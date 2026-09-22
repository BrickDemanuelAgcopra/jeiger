/**
 * Trust & Safety — reports, cases, enforcement and appeals (`TS-1`, `TS-2`).
 *
 * Feature map §31 is four rows and this file is the vocabulary of all four:
 * what may be reported, what a case looks like, what may be done about one, and
 * how an appeal moves. PDD §5.2 names the table —
 *
 * ```sql
 * cases(id, entity_type, entity_id, reporter_id, reason_id, priority,
 *       assignee_id, status, evidence_json, actions_json, appeal_status,
 *       created_at)
 * ```
 *
 * — and every column's legal values are here rather than in `apps/api`, because
 * the migration writes them as `CHECK` constraints, the service branches on
 * them, and the admin console renders them. Three copies of a vocabulary is
 * three places it can drift.
 *
 * ## Four things this file decides, and why each is decided *here*
 *
 * 1. **A status machine is a table, not a chain of `if`s.** `CASE_TRANSITIONS`
 *    and `APPEAL_TRANSITIONS` are total maps from a state to the states
 *    reachable from it, so "may this move" is a lookup and the acceptance test
 *    ("appeal state machine") can enumerate every allowed *and* every forbidden
 *    pair without knowing how the service is written.
 *
 * 2. **Which permission an action needs is data.** `ENFORCEMENT_PERMISSION`
 *    maps each of feature map §31's twelve enforcement actions onto a
 *    permission that already exists in `rbac.ts`. No role gains a power it did
 *    not have; the console is a *composition* of §38's role list rather than a
 *    sixteenth door into it. The consequence is stated rather than hidden — see
 *    the constant's own note.
 *
 * 3. **A restriction gates feature keys, and only where a feature key exists.**
 *    §31 names "restrict messaging/event creation". Event creation *is* two
 *    feature keys, so `RESTRICTION_GATES` maps it and PDD §6 step 3 refuses the
 *    capability. Messaging and frozen payments are not feature keys and never
 *    will be — a DM is not something a plan sells — so those two are answered
 *    through a port at the point of use. A map that pretended otherwise would
 *    put an unenforceable entry in the pipeline.
 *
 * 4. **A report reason is catalogue content, and its *shape* is code.** P16
 *    shipped `report_reasons` as a `CONTENT_CATALOGS` entry with a deliberately
 *    loose `metadata` record and wrote that "the consuming module (P25 for
 *    reasons) is the one that knows the shape". `ReportReasonMetadataSchema` is
 *    that shape: which entity types a reason may be used for, what priority it
 *    opens a case at, which queue it lands in, and whether it needs a note.
 *    An administrator writes the reasons; nobody invents the fields.
 */

import { z } from 'zod';
import type { FeatureKey } from './feature-keys.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import type { PermissionKey } from './rbac.js';

/*
 * ---------------------------------------------------------------------------
 * What can be reported
 * ---------------------------------------------------------------------------
 */

/**
 * Every entity feature map §31 row 1 lists, in its order.
 *
 * > "Report: user, business, group, event, message, comment, discussion,
 * > photo/video, review, response, Q&A, collection, listing, Talk post, call,
 * > product, gift"
 *
 * Seventeen names, transcribed with two spellings normalised: "photo/video" is
 * `media`, which is what `modules/content` calls the row, and "Q&A" is `qa`
 * because a key with an ampersand in it is a key somebody will URL-encode
 * wrongly. `response` is a review reply and `listing` is a business's
 * *submitted* listing as distinct from the live `business` — §8's queue — which
 * is why both appear.
 *
 * The set is closed, and it is closed for the reason `USER_REPORT_REASONS` is:
 * a routing rule written against `message` must not stop matching because
 * somebody posted `Message`. A type nobody has built yet is still catalogued,
 * because a case queue that cannot *name* the thing it is about is a queue that
 * has to grow a column later.
 */
export const CASE_ENTITY_TYPES = [
  'user',
  'business',
  'group',
  'event',
  'message',
  'comment',
  'discussion',
  'media',
  'review',
  'response',
  'qa',
  'collection',
  'listing',
  'talk_post',
  'call',
  'product',
  'gift',
  /*
   * P82 · `PAGE-1`. Feature map §31 row 1 does **not** list either of these,
   * and they are here because `trust.action`'s `targetType` is a
   * `CaseEntityType`: without an entry there is no way to report a business
   * post or a portfolio album, and — more importantly — no way for Trust &
   * Safety to *name* one in a `remove_content` decision. The alternative the
   * documents allow is "readers report the business, not the post", which
   * loses per-row removal on the one surface a business writes freely.
   * Recorded as PRD §12 q548.
   */
  'business_post',
  'portfolio_album',
] as const;
export const CaseEntityTypeSchema = z.enum(CASE_ENTITY_TYPES);
export type CaseEntityType = z.infer<typeof CaseEntityTypeSchema>;

export function isCaseEntityType(value: string): value is CaseEntityType {
  return (CASE_ENTITY_TYPES as readonly string[]).includes(value);
}

/*
 * ---------------------------------------------------------------------------
 * Queues, priority and tier — feature map §31 row 2's "routing, escalation,
 * tiered review"
 * ---------------------------------------------------------------------------
 */

/**
 * Which console section a case lands in.
 *
 * Four, and they are not an invention: they are feature map §38's *roles*, read
 * backwards. A Content Moderator "works the content moderation queue", a Review
 * Moderator "works reported reviews and recommendations", Business Verification
 * works §8's submission and listing queues, and Trust & Safety works "the whole
 * enforcement ladder". A fifth queue would mean a role nobody has.
 */
export const CASE_QUEUES = ['content', 'reviews', 'business', 'trust_safety'] as const;
export const CaseQueueSchema = z.enum(CASE_QUEUES);
export type CaseQueue = z.infer<typeof CaseQueueSchema>;

/**
 * The permission that lets somebody *work* a queue.
 *
 * This is where feature map §38's role separation actually happens, and it is
 * deliberately not the route decorator. `permission.case.work` is the entry
 * ticket to the case console — held by all four moderation roles and granting
 * nothing on its own — and *this* map is what stops a Review Moderator acting
 * on a reported photo. The alternative, a permission per route, would need four
 * copies of every route.
 *
 * `business` maps to `permission.business.verify` rather than to a new key,
 * because §8's queue already exists in `modules/business` behind exactly that
 * permission and two keys for one desk is how they diverge. `trust_safety` maps
 * to `permission.case.manage`, which after P25 means that desk and not the
 * console as a whole.
 */
export const CASE_QUEUE_PERMISSION = {
  content: 'permission.content.moderate',
  reviews: 'permission.review.moderate',
  business: 'permission.business.verify',
  trust_safety: 'permission.case.manage',
} as const satisfies Record<CaseQueue, PermissionKey>;

/**
 * Where a report lands when no routing rule says otherwise.
 *
 * Derived from the entity, because the entity is the one thing every report
 * carries. A reported *person* is Trust & Safety's whatever the reason says —
 * an account is not content — and everything that is a piece of writing or a
 * picture is the content queue. Reviews and their replies have their own
 * moderator in §38, so they have their own queue.
 *
 * A routing rule (`trust.routing_rules`) overrides this; the table ships empty,
 * so this map is what the platform actually does today.
 */
export const DEFAULT_QUEUE_FOR_ENTITY = {
  user: 'trust_safety',
  business: 'business',
  listing: 'business',
  group: 'trust_safety',
  event: 'trust_safety',
  call: 'trust_safety',
  gift: 'trust_safety',
  message: 'content',
  comment: 'content',
  discussion: 'content',
  media: 'content',
  collection: 'content',
  talk_post: 'content',
  product: 'content',
  qa: 'content',
  review: 'reviews',
  response: 'reviews',
  // P82: a business's own page copy. `content` rather than `business`, because
  // what is being judged is a post, not the listing behind it — the same
  // reading that puts `product` in `content` and `listing` in `business`.
  business_post: 'content',
  portfolio_album: 'content',
} as const satisfies Record<CaseEntityType, CaseQueue>;

/**
 * How urgent a case is. Ordered worst-first, which is the order the queue sorts
 * in and the order `raisePriority` compares on.
 */
export const CASE_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export const CasePrioritySchema = z.enum(CASE_PRIORITIES);
export type CasePriority = z.infer<typeof CasePrioritySchema>;

/** Higher is worse. Exported so the store can order by it without a CASE expression. */
export const CASE_PRIORITY_RANK: Readonly<Record<CasePriority, number>> = {
  urgent: 3,
  high: 2,
  normal: 1,
  low: 0,
};

/**
 * The worse of two priorities.
 *
 * A second report on an open case may raise its priority and may never lower
 * it: somebody reporting a picture as "low — off topic" after somebody else
 * reported it as "urgent — child safety" must not de-escalate the case.
 */
export function worstPriority(a: CasePriority, b: CasePriority): CasePriority {
  return CASE_PRIORITY_RANK[a] >= CASE_PRIORITY_RANK[b] ? a : b;
}

/** The first tier of review. Escalation counts upward from here. */
export const CASE_MIN_TIER = 1;

/*
 * ---------------------------------------------------------------------------
 * The case state machine
 * ---------------------------------------------------------------------------
 */

/**
 * Six states, and no document names them.
 *
 * Feature map §31 gives the *columns* ("priority, assignee, status, actions,
 * notes, appeal") and the *verbs* ("routing, escalation, tiered review,
 * appeals"); PDD §5.2 gives the column and no vocabulary. So these six are a
 * PDD §21 working default recorded in PRD §12, chosen to be the smallest set in
 * which every verb §31 names has a state to be in:
 *
 * - `open` — nobody has picked it up. What every report opens at.
 * - `in_review` — somebody owns it. Entered by assigning, left by unassigning.
 * - `escalated` — tiered review. The tier went up and the assignee was cleared,
 *   so it is *not* the same as `open`: the queue shows it above untouched work.
 * - `actioned` — a decision was taken and at least one action recorded.
 * - `dismissed` — a decision was taken and the answer was "nothing to do".
 *   Distinct from `actioned` because §34's moderation numbers count them apart
 *   and because an appeal against a dismissal is a different conversation.
 * - `reopened` — a closed case is live again: an appeal was upheld, or new
 *   evidence arrived. Deliberately not a return to `open`, because "this was
 *   decided once already" is what the next moderator most needs to know.
 */
export const CASE_STATUSES = [
  'open',
  'in_review',
  'escalated',
  'actioned',
  'dismissed',
  'reopened',
] as const;
export const CaseStatusSchema = z.enum(CASE_STATUSES);
export type CaseStatus = z.infer<typeof CaseStatusSchema>;

/** The two states a case rests in. A queue hides them; an appeal reopens them. */
export const CLOSED_CASE_STATUSES: readonly CaseStatus[] = ['actioned', 'dismissed'];

export function isClosedCaseStatus(status: CaseStatus): boolean {
  return CLOSED_CASE_STATUSES.includes(status);
}

/**
 * Every legal move, as a total map.
 *
 * Total on purpose: a state with no exits is written as an empty array rather
 * than left out, so `CASE_TRANSITIONS[status]` is never `undefined` and a
 * status added later fails to compile until somebody says what it can become.
 *
 * Three properties worth reading off it:
 *
 * - **A closed case cannot be worked.** `actioned` and `dismissed` lead only to
 *   `reopened`, so a moderator cannot quietly add an action to a case that was
 *   decided last week — they reopen it, which is a recorded event.
 * - **Escalation is not a dead end.** `escalated` goes back to `in_review` when
 *   the senior moderator picks it up, which is what "tiered review" means.
 * - **`open` can be decided without assignment.** A spam report that is
 *   obviously spam should not need two steps.
 */
export const CASE_TRANSITIONS = {
  open: ['in_review', 'escalated', 'actioned', 'dismissed'],
  in_review: ['open', 'escalated', 'actioned', 'dismissed'],
  escalated: ['in_review', 'actioned', 'dismissed'],
  actioned: ['reopened'],
  dismissed: ['reopened'],
  reopened: ['in_review', 'escalated', 'actioned', 'dismissed'],
} as const satisfies Record<CaseStatus, readonly CaseStatus[]>;

export function canTransitionCase(from: CaseStatus, to: CaseStatus): boolean {
  return (CASE_TRANSITIONS[from] as readonly CaseStatus[]).includes(to);
}

/*
 * ---------------------------------------------------------------------------
 * Appeals
 * ---------------------------------------------------------------------------
 */

/**
 * `cases.appeal_status`, which PDD §5.2 names and gives no values.
 *
 * `none` is a value rather than a null, because "nobody appealed" and "we do
 * not know" are different facts and only one of them should be possible. The
 * rest are the smallest loop that can be fair: somebody asks, somebody looks,
 * and the answer either leaves the decision standing (`upheld` — the *original
 * decision* is upheld, which is the reading every appeals process uses) or
 * takes it back (`overturned`, which reopens the case). `withdrawn` exists
 * because a person who appealed and then thought better of it should not
 * occupy a reviewer's queue.
 */
export const APPEAL_STATUSES = [
  'none',
  'requested',
  'under_review',
  'upheld',
  'overturned',
  'withdrawn',
] as const;
export const AppealStatusSchema = z.enum(APPEAL_STATUSES);
export type AppealStatus = z.infer<typeof AppealStatusSchema>;

/**
 * Total, for `CASE_TRANSITIONS`'s reason.
 *
 * **`upheld` and `overturned` are terminal, and `none` is not reachable from
 * anywhere.** Both are deliberate. An appeal that could be re-opened by the
 * person who lost it is an appeal with no end, so a second appeal is refused by
 * `trust.appeal_max_per_case` at the service rather than by pretending the
 * first one un-happened. And nothing returns to `none` because "there was never
 * an appeal" stops being true the moment there is one.
 *
 * `withdrawn` allows a fresh `requested` — withdrawing is not spending the
 * appeal, it is declining to use it now — bounded by the same config ceiling.
 */
export const APPEAL_TRANSITIONS = {
  none: ['requested'],
  requested: ['under_review', 'withdrawn'],
  under_review: ['upheld', 'overturned', 'withdrawn'],
  upheld: [],
  overturned: [],
  withdrawn: ['requested'],
} as const satisfies Record<AppealStatus, readonly AppealStatus[]>;

export function canTransitionAppeal(from: AppealStatus, to: AppealStatus): boolean {
  return (APPEAL_TRANSITIONS[from] as readonly AppealStatus[]).includes(to);
}

/** The appeal outcomes that end the process. */
export const TERMINAL_APPEAL_STATUSES: readonly AppealStatus[] = ['upheld', 'overturned'];

/*
 * ---------------------------------------------------------------------------
 * Enforcement — feature map §31 row 3 (`TS-2`)
 * ---------------------------------------------------------------------------
 */

/**
 * The twelve actions §31 row 3 lists, in its order.
 *
 * > "ignore, warn, remove content, suspend, ban, suspend/close group, cancel
 * > event, restrict messaging/event creation, freeze payments, refund
 * > attendees, revoke badges"
 *
 * Transcribed with the three compound entries split, because "suspend/close
 * group" is two decisions with different reversibility and "restrict
 * messaging/event creation" is two restrictions a moderator picks between.
 * `suspend` and `ban` are named `suspend_user` and `ban_user` so they cannot be
 * confused with the group pair at a call site.
 *
 * `ignore` is an action rather than the absence of one: §31 lists it, and a
 * case dismissed with a recorded "we looked and this is fine" is the difference
 * between a moderation process and a backlog.
 */
export const ENFORCEMENT_ACTIONS = [
  'ignore',
  'warn',
  'remove_content',
  'suspend_user',
  'ban_user',
  'suspend_group',
  'close_group',
  'cancel_event',
  'restrict_messaging',
  'restrict_event_creation',
  'freeze_payments',
  'refund_attendees',
  'revoke_badges',
] as const;
export const EnforcementActionSchema = z.enum(ENFORCEMENT_ACTIONS);
export type EnforcementAction = z.infer<typeof EnforcementActionSchema>;

/**
 * What each action needs, from the permissions `rbac.ts` already catalogues.
 *
 * **No role gains a power here.** The enforcement console composes feature map
 * §38's role list rather than becoming a sixteenth door into it, and the
 * consequence is worth stating in full rather than discovering in production:
 * Trust & Safety holds `permission.case.manage`, `permission.content.moderate`,
 * `permission.review.moderate`, `permission.user.suspend` and
 * `permission.user.ban` — so it can warn, remove, restrict, suspend and ban,
 * which is the ladder §38's own description of that role emphasises. It does
 * **not** hold `permission.badge.manage` (Community Manager's — a recognition
 * is awarded, not enforced), `permission.community.manage` (official groups and
 * events), `permission.finance.manage` or `permission.refund.issue`
 * (Finance/Billing's). Those four actions are therefore a hand-off, and the
 * console says so rather than failing silently. PRD §12 records the question.
 *
 * The three levels of the case permission split show up here too: `ignore` and
 * `warn` are `permission.case.work`, so a Content Moderator can finish a case on
 * their own desk; **restricting an account is `permission.case.manage`**,
 * because taking somebody's messaging or event creation away is an enforcement
 * decision about a *person* rather than about the item that was reported.
 *
 * `ignore` is gated at all — rather than being free — because dismissing a
 * report *is* a moderation decision and §31 lists it beside the rest.
 */
export const ENFORCEMENT_PERMISSION = {
  ignore: 'permission.case.work',
  warn: 'permission.case.work',
  remove_content: 'permission.content.moderate',
  suspend_user: 'permission.user.suspend',
  ban_user: 'permission.user.ban',
  suspend_group: 'permission.community.manage',
  close_group: 'permission.community.manage',
  cancel_event: 'permission.community.manage',
  restrict_messaging: 'permission.case.manage',
  restrict_event_creation: 'permission.case.manage',
  freeze_payments: 'permission.finance.manage',
  refund_attendees: 'permission.refund.issue',
  revoke_badges: 'permission.badge.manage',
} as const satisfies Record<EnforcementAction, PermissionKey>;

/**
 * Which actions close a case as `actioned` rather than `dismissed`.
 *
 * Only `ignore` dismisses. Everything else did something to somebody, and a
 * case that suspended an account must not be counted in §34's "dismissed"
 * column.
 */
export const DISMISSING_ACTIONS: readonly EnforcementAction[] = ['ignore'];

/**
 * The actions whose effect belongs to a module that is not `trust`.
 *
 * `trust` may not write `users.status`, `user_badges`, `events` or `groups` —
 * CLAUDE.md's module rule — so these are recorded, audited and published as
 * `trust.action`, and the owning module reacts. Listing them here rather than
 * leaving it implicit is what makes the gap visible: an action in this set with
 * no consumer in the running process is an action that is *recorded and never
 * carried out*, which is a materially different thing from one that fails.
 *
 * Consumers today: `modules/identity` for the two account states,
 * `modules/profile` for badges. `cancel_event`, `suspend_group`, `close_group`
 * and `refund_attendees` have none until P42, P43 and P77.
 *
 * **`remove_content` joined the list in P50.** Until then it was counted as
 * trust's own action and recorded `delivered: true` — but the content it names
 * is a comment, a discussion, a photo or a review, and not one of those rows is
 * trust's. P50's event comments and group discussions consume it; media,
 * reviews and messages still remove through their own consoles, so a case
 * about one of those publishes an action nothing applies (PRD §12 q292).
 */
export const DELEGATED_ACTIONS: readonly EnforcementAction[] = [
  'remove_content',
  'suspend_user',
  'ban_user',
  'suspend_group',
  'close_group',
  'cancel_event',
  'refund_attendees',
  'revoke_badges',
];

/*
 * ---------------------------------------------------------------------------
 * Restrictions — the live half of enforcement
 * ---------------------------------------------------------------------------
 */

/**
 * What can be taken away from an account without suspending it.
 *
 * Three, and each is named by feature map §31 row 3: "restrict messaging",
 * "restrict … event creation", "freeze payments". They are a *row* rather than
 * a case field because they outlive the case that imposed them and because
 * something has to ask "is this in force right now" on every send, every event
 * form and every charge.
 */
export const RESTRICTION_KINDS = ['messaging', 'event_creation', 'payments_frozen'] as const;
export const RestrictionKindSchema = z.enum(RESTRICTION_KINDS);
export type RestrictionKind = z.infer<typeof RestrictionKindSchema>;

/** The enforcement action that imposes each restriction. */
export const RESTRICTION_FOR_ACTION = {
  restrict_messaging: 'messaging',
  restrict_event_creation: 'event_creation',
  freeze_payments: 'payments_frozen',
} as const satisfies Partial<Record<EnforcementAction, RestrictionKind>>;

/**
 * Which `FeatureKey`s each restriction refuses, through PDD §6 step 3.
 *
 * **Two of the three gate nothing, and that is not an omission.** A direct
 * message is not a feature key and never should be — feature keys are what a
 * plan sells, and `dm.unlimited` is a *ceiling* on messaging rather than
 * permission to message at all — so a messaging restriction is answered by the
 * `RESTRICTIONS` port at the point of send. Frozen payments are the same: a
 * charge is not a capability the pipeline resolves. Putting either in this map
 * would make `can()` claim an enforcement it cannot deliver.
 *
 * Event creation *is* two feature keys, so it is here, and a restricted account
 * is refused with PDD §6's `mode` reason — before the plan step, because "you
 * are restricted" is not an upselling opportunity.
 */
export const RESTRICTION_GATES = {
  messaging: [],
  event_creation: ['event.create.meetup', 'event.create.date'],
  payments_frozen: [],
} as const satisfies Record<RestrictionKind, readonly FeatureKey[]>;

/** Every feature key any restriction gates — what the PDD §6 hook declares. */
export const RESTRICTED_FEATURE_KEYS: readonly FeatureKey[] = [
  ...new Set(Object.values(RESTRICTION_GATES).flat()),
];

/*
 * ---------------------------------------------------------------------------
 * Report reasons — the `report_reasons` content catalogue's `metadata`
 * ---------------------------------------------------------------------------
 */

/**
 * What a `catalog_items` row in the `report_reasons` catalogue carries beyond
 * its label.
 *
 * P16 built `metadata` as an open record and named this prompt as the one that
 * would give it a shape. Four fields, and each answers a question the intake
 * has to answer before it can write a row:
 *
 * - `entityTypes` — **which entity types this reason may be used for**, which
 *   is the "report_reasons CMS (per entity type)" of the P25 prompt. An empty
 *   list means *every* type, so an administrator who does not care need not
 *   enumerate seventeen. A reason listing `['review']` cannot be used to report
 *   a person, which is what stops a console offering "fake review" on a photo.
 * - `priority` — what a case opens at. Absent means `normal`.
 * - `queue` — an override of `DEFAULT_QUEUE_FOR_ENTITY`, for a reason that
 *   belongs somewhere other than its entity's usual desk: "impersonation" on a
 *   business listing is Trust & Safety's, not Business Verification's.
 * - `requiresNote` — the per-reason form of `social.report_note_required_for`,
 *   which P24 made a config row when there was no catalogue to hang it on. Both
 *   are honoured; either one requiring a note requires a note.
 *
 * Every field is optional because the catalogue ships empty and an
 * administrator writing their first reason should not have to fill in four
 * things to get a working one.
 */
export const ReportReasonMetadataSchema = z
  .object({
    entityTypes: z.array(CaseEntityTypeSchema).default([]),
    priority: CasePrioritySchema.optional(),
    queue: CaseQueueSchema.optional(),
    requiresNote: z.boolean().default(false),
  })
  .strict();
export type ReportReasonMetadata = z.infer<typeof ReportReasonMetadataSchema>;

/**
 * One reason as a client sees it — the catalogue row plus its parsed metadata.
 *
 * `key` is the catalogue key, which is what a report carries. It is *not* a
 * foreign key in the database, for the reason `media_reports.reason` records:
 * a constraint against an empty catalogue refuses every report.
 */
export const ReportReasonSchema = z
  .object({
    key: z.string().min(1).max(120),
    label: z.string().min(1).max(500),
    description: z.string().max(2000).nullable(),
    position: z.int().min(0),
    requiresNote: z.boolean(),
  })
  .strict();
export type ReportReason = z.infer<typeof ReportReasonSchema>;

/*
 * ---------------------------------------------------------------------------
 * Reporting — `POST /reports`, from any client
 * ---------------------------------------------------------------------------
 */

/**
 * A piece of evidence a reporter or a moderator attached.
 *
 * Deliberately narrow: a kind, an id or a URL, and a caption. It is **not** a
 * place to put text a reporter typed, which is what `note` is for, and it is
 * not a file upload — media goes through `modules/content` and arrives here as
 * a `media` id. A moderation console that rendered arbitrary reporter-supplied
 * URLs would be a phishing surface pointed at the people with the most
 * privileges in the platform, so `url` is stored, shown as text, and never made
 * a link by the API.
 */
export const CaseEvidenceSchema = z
  .object({
    kind: z.enum(['media', 'message', 'url', 'text']),
    /** The referenced row, when the evidence is something the platform holds. */
    refId: IdSchema.nullish(),
    value: z.string().trim().min(1).max(2000),
    addedBy: IdSchema.nullish(),
    addedAt: IsoDateTimeSchema.optional(),
  })
  .strict();
export type CaseEvidence = z.infer<typeof CaseEvidenceSchema>;

/**
 * The one intake shape, for every entity type and every client (`TS-1`).
 *
 * The reporter is the authenticated principal and is never in the payload, for
 * the reason every request DTO in this repository gives: a payload that can
 * name its own actor can name somebody else's.
 */
export const ReportInputSchema = z
  .object({
    entityType: CaseEntityTypeSchema,
    /**
     * `EntityIdSchema` is not used: every reportable entity in this platform
     * has a surrogate uuid, and accepting a slug here would give the queue two
     * spellings of one subject and therefore two cases.
     */
    entityId: IdSchema,
    /** A `report_reasons` catalogue key. */
    reason: z.string().trim().min(1).max(120),
    note: z.string().trim().max(2000).optional(),
    evidence: z.array(CaseEvidenceSchema).max(20).optional(),
  })
  .strict();
export type ReportInput = z.infer<typeof ReportInputSchema>;

/**
 * What the reporter is told back.
 *
 * **It does not name the case.** A reporter learning the case id would learn
 * that their report joined an existing one — which is how many other people
 * complained about this account, and therefore something about somebody else's
 * behaviour. `state` is the reporter's own view of their own row and nothing
 * more; the outcome reaches them, when there is one, through
 * `reviews_content.moderation_result`.
 */
export const REPORT_STATES = ['open', 'actioned', 'dismissed'] as const;
export const ReportStateSchema = z.enum(REPORT_STATES);
export type ReportState = z.infer<typeof ReportStateSchema>;

export const ReportReceiptSchema = z
  .object({
    id: IdSchema,
    entityType: CaseEntityTypeSchema,
    entityId: IdSchema,
    reason: z.string(),
    state: ReportStateSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ReportReceipt = z.infer<typeof ReportReceiptSchema>;

/*
 * ---------------------------------------------------------------------------
 * Routing rules — `trust.routing_rules`
 * ---------------------------------------------------------------------------
 */

/**
 * One administrator-written routing rule.
 *
 * The first rule whose conditions all match wins, and a rule with no conditions
 * matches everything — which is how "send all of it to Trust & Safety while we
 * are short-staffed" is written as one row. Every condition is a *narrowing*,
 * so an empty array means "do not narrow on this" rather than "match nothing";
 * the opposite reading would make a half-filled rule silently dead.
 *
 * A rule may set the queue, the priority and the opening tier. It may not set
 * an assignee: routing decides which desk, and who on that desk is a person's
 * decision or a later prompt's round-robin.
 */
export const CaseRoutingRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    entityTypes: z.array(CaseEntityTypeSchema).default([]),
    reasons: z.array(z.string().trim().min(1).max(120)).default([]),
    /** Matches once a case has at least this many reports. */
    minReports: z.int().min(1).optional(),
    queue: CaseQueueSchema.optional(),
    priority: CasePrioritySchema.optional(),
    tier: z.int().min(1).max(10).optional(),
    enabled: z.boolean().default(true),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type CaseRoutingRule = z.infer<typeof CaseRoutingRuleSchema>;

export const CaseRoutingRulesSchema = z.array(CaseRoutingRuleSchema).max(200);

/** What routing decides. Pure, so it is testable with no database. */
export interface CaseRouting {
  readonly queue: CaseQueue;
  readonly priority: CasePriority;
  readonly tier: number;
  /** The rule that decided, when one did — rendered in the console. */
  readonly ruleId?: string;
}

/**
 * Decide where a case goes.
 *
 * The order is deliberate and is the same order every resolver in this
 * repository uses: the most specific statement wins. A matching rule overrides
 * the reason's catalogue metadata, which overrides the entity's default desk.
 * `reportCount` is passed rather than read, because routing is re-run when a
 * second report arrives and the count is the thing that changed.
 */
export function routeCase(
  rules: readonly CaseRoutingRule[],
  input: {
    readonly entityType: CaseEntityType;
    readonly reason: string;
    readonly reportCount: number;
    readonly metadata?: ReportReasonMetadata | undefined;
  },
): CaseRouting {
  const base: CaseRouting = {
    queue: input.metadata?.queue ?? DEFAULT_QUEUE_FOR_ENTITY[input.entityType],
    priority: input.metadata?.priority ?? 'normal',
    tier: CASE_MIN_TIER,
  };

  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.entityTypes.length > 0 && !rule.entityTypes.includes(input.entityType)) continue;
    if (rule.reasons.length > 0 && !rule.reasons.includes(input.reason)) continue;
    if (rule.minReports !== undefined && input.reportCount < rule.minReports) continue;

    return {
      queue: rule.queue ?? base.queue,
      priority: rule.priority ?? base.priority,
      tier: rule.tier ?? base.tier,
      ruleId: rule.id,
    };
  }

  return base;
}

/*
 * ---------------------------------------------------------------------------
 * The case, as the console reads it
 * ---------------------------------------------------------------------------
 */

/** One entry in `cases.actions_json`. Appended, never rewritten. */
export const CaseActionRecordSchema = z
  .object({
    action: EnforcementActionSchema,
    actorId: IdSchema.nullable(),
    reason: z.string().trim().min(1).max(500),
    /** The account or entity the action landed on, when it is not the case's own. */
    targetType: CaseEntityTypeSchema.optional(),
    targetId: IdSchema.optional(),
    /** For a restriction: when it lapses. Null means indefinite. */
    expiresAt: IsoDateTimeSchema.nullish(),
    /** False when the action was recorded but no module in this process carried it out. */
    delivered: z.boolean(),
    at: IsoDateTimeSchema,
  })
  .strict();
export type CaseActionRecord = z.infer<typeof CaseActionRecordSchema>;

/** One entry in `cases.notes`. A moderator's own words, never shown to a reporter. */
export const CaseNoteSchema = z
  .object({
    authorId: IdSchema.nullable(),
    body: z.string().trim().min(1).max(4000),
    at: IsoDateTimeSchema,
  })
  .strict();
export type CaseNote = z.infer<typeof CaseNoteSchema>;

/** A case as `/admin/cases` renders it. Mirrors PDD §5.2's columns exactly. */
export const CaseSchema = z
  .object({
    id: IdSchema,
    entityType: CaseEntityTypeSchema,
    entityId: IdSchema,
    reporterId: IdSchema.nullable(),
    reasonId: z.string().nullable(),
    priority: CasePrioritySchema,
    assigneeId: IdSchema.nullable(),
    status: CaseStatusSchema,
    queue: CaseQueueSchema,
    tier: z.int().min(1),
    reportCount: z.int().min(0),
    evidence: z.array(CaseEvidenceSchema),
    actions: z.array(CaseActionRecordSchema),
    notes: z.array(CaseNoteSchema),
    appealStatus: AppealStatusSchema,
    appealReason: z.string().nullable(),
    appealCount: z.int().min(0),
    appealedAt: IsoDateTimeSchema.nullable(),
    resolvedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Case = z.infer<typeof CaseSchema>;

/*
 * ---------------------------------------------------------------------------
 * Policy scan — feature map §31 row 5's "queues with policy scan"
 * ---------------------------------------------------------------------------
 */

/**
 * What a scan says about a piece of submitted content.
 *
 * `severity` rather than a boolean, because §31 row 4's detectors are
 * confidence-scored and `moderation.thresholds` is keyed by detector: a scan
 * that could only say yes or no would have nowhere to put the number when P85
 * ships the models. Today every finding comes from a rule and scores 1.
 *
 * A scan **never blocks**. It annotates a queue item so a human looks harder,
 * which is what "queues with policy scan" asks for, and which is the posture
 * `rules-only.pass.ts` took for media in P17.
 *
 * Four kinds and two producers today. `PolicyScanService` emits
 * `contact_details` and `external_link`, which are regular expressions.
 * `prohibited_term` and `repeated_submission` are reserved: the first needs a
 * wordlist, which is a policy document rather than code, and the second is
 * already answered by `business.duplicate_thresholds` in the module that owns
 * the submissions. They are named here so P85 and P42 have a vocabulary to emit
 * under rather than inventing one.
 *
 * **P85b added the five text detectors** ({@link TEXT_TRUST_DETECTORS}) as the
 * second producer P25 predicted. `repeated_submission` is still unproduced and
 * still for its original reason: duplicate detection exists in both modules
 * that own a submission queue (`business.duplicate_thresholds`,
 * `group.duplicate_thresholds`), each writes its own `duplicate_of_id` and
 * `duplicate_score` columns, and a weaker second answer here would be a second
 * answer to one question.
 */
export const POLICY_FINDING_KINDS = [
  'contact_details',
  'external_link',
  'prohibited_term',
  'repeated_submission',
  // P85b · `TS-3`. Scored by a model rather than matched by a rule; the
  // `confidence` field is what tells the two apart on a mixed list.
  'spam',
  'scam',
  'hate_harassment',
  'fake_profile',
  'fake_review',
] as const;
export const PolicyFindingKindSchema = z.enum(POLICY_FINDING_KINDS);
export type PolicyFindingKind = z.infer<typeof PolicyFindingKindSchema>;

export const PolicyFindingSchema = z
  .object({
    kind: PolicyFindingKindSchema,
    /** Which field of the submission it was found in. */
    field: z.string().min(1).max(120),
    /** What matched, truncated. Never the whole submission. */
    excerpt: z.string().max(200),
    confidence: z.number().min(0).max(1),
  })
  .strict();
export type PolicyFinding = z.infer<typeof PolicyFindingSchema>;

export const PolicyScanResultSchema = z
  .object({
    findings: z.array(PolicyFindingSchema),
    /** The worst confidence seen, so a queue can sort by it. */
    score: z.number().min(0).max(1),
  })
  .strict();
export type PolicyScanResult = z.infer<typeof PolicyScanResultSchema>;

/*
 * ---------------------------------------------------------------------------
 * Support console — feature map §38's last row
 * ---------------------------------------------------------------------------
 */

/**
 * The sections §38 lists, as a closed set.
 *
 * > "user search (ID/phone/email), profile viewer, account/verification/
 * > subscription/entitlement status, match & conversation viewer (restricted),
 * > device/login/location history, moderation history, appeals, refunds, data
 * > requests"
 *
 * User search is not here because it is a *route* (`/admin/users`, P13) rather
 * than a panel. The rest are, and each is owned by whichever module holds the
 * rows — which is why the console is a registry and not a service that reads
 * nine tables.
 */
export const SUPPORT_SECTIONS = [
  'account',
  'verification',
  'subscription',
  'entitlement',
  'devices',
  'logins',
  'locations',
  'moderation',
  'appeals',
  'refunds',
  'data_requests',
  'conversations',
] as const;
export const SupportSectionSchema = z.enum(SUPPORT_SECTIONS);
export type SupportSection = z.infer<typeof SupportSectionSchema>;

/**
 * One panel of the console.
 *
 * `available: false` with a `reason` rather than an omitted key, because "no
 * module can answer this yet" and "this account has none" are different facts
 * and a support agent needs to tell them apart before telling a customer
 * anything.
 */
export const SupportPanelSchema = z
  .object({
    section: SupportSectionSchema,
    available: z.boolean(),
    reason: z.enum(['unclaimed', 'forbidden', 'failed']).nullable(),
    data: z.unknown(),
  })
  .strict();
export type SupportPanel = z.infer<typeof SupportPanelSchema>;

export const SupportDossierSchema = z
  .object({
    userId: IdSchema,
    panels: z.array(SupportPanelSchema),
  })
  .strict();
export type SupportDossier = z.infer<typeof SupportDossierSchema>;
