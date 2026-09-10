/**
 * The social graph — friends, followers, blocks and reports (`SOC-1`,
 * feature map §19).
 *
 * Four vocabularies and the shapes built from them. Every one is closed,
 * because every one is a column a migration writes a `CHECK` from.
 *
 * Three decisions are worth reading before the code.
 *
 * **A friendship is one row for a pair, a follow is one row per direction.**
 * They look alike and are not: §19 row 1 asks for "request/accept/decline/
 * remove", which is a *negotiation between two people with one outcome*, while
 * row 2 asks to "Follow" — a thing one person does to another person, a
 * collection or a business, and which the other party is not asked about. So
 * `friendships` is keyed by the normalised pair and holds a state, and `follows`
 * is keyed by (follower, target). The consequence that matters: "are we
 * friends" is one lookup rather than two, and two people cannot each hold a
 * pending request to the other.
 *
 * **`FRIENDSHIP_STATES` has no `blocked` member.** A block is its own row in its
 * own table, and folding it in here would make "unblock" mean "restore the
 * friendship", which is exactly what a person blocking someone did not ask for.
 * Blocking removes the friendship; the block outlives it.
 *
 * **A report is not a moderation case.** `TS-1` (P25) owns cases, queues,
 * enforcement and appeals. What §19 asks of P24 is the *reporting* affordance,
 * so this file carries the reasons a person can pick from and nothing about
 * what happens next — the same split P22 made for `collection_reports`.
 */

import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Friends
 * ---------------------------------------------------------------------------
 */

/**
 * Where a friendship row is in its negotiation.
 *
 * Exactly the four outcomes §19 row 1 names. `declined` is kept rather than
 * deleted so a declined request cannot be re-sent immediately — the row is what
 * the cool-off is measured from — and so "you declined this" is answerable.
 * `removed` is likewise a state rather than a delete, because the pair is
 * unique and a later request has to reuse the row.
 */
export const FRIENDSHIP_STATES = ['pending', 'accepted', 'declined', 'removed'] as const;
export const FriendshipStateSchema = z.enum(FRIENDSHIP_STATES);
export type FriendshipState = z.infer<typeof FriendshipStateSchema>;

/**
 * The transitions the state machine allows, as data.
 *
 * Written here rather than in `apps/api` because the web and mobile clients
 * render the same buttons from it, and two hand-maintained copies of a state
 * machine diverge. A transition absent from this table is refused by
 * `FriendService`; `friend.service.test.ts` walks every pair.
 */
export const FRIENDSHIP_TRANSITIONS: Readonly<Record<FriendshipState, readonly FriendshipState[]>> =
  {
    // Accept, decline, or the requester withdrawing (which is a `removed`).
    pending: ['accepted', 'declined', 'removed'],
    // Either side can unfriend. Nothing else: an accepted friendship cannot go
    // back to pending, which would let one side silently re-open a request.
    accepted: ['removed'],
    // A new request reuses the row. `declined` → `accepted` is deliberately
    // absent: accepting something you already declined has to start over, so
    // the cool-off in `social.friend_request_cooloff_hours` is not skippable.
    declined: ['pending'],
    removed: ['pending'],
  };

/** Whether `from` may become `to` (`SOC-1`; the table above is the source). */
export function isFriendshipTransitionAllowed(from: FriendshipState, to: FriendshipState): boolean {
  return FRIENDSHIP_TRANSITIONS[from].includes(to);
}

/**
 * The two accounts of a friendship, in the order the table stores them.
 *
 * `low`/`high` rather than `a`/`b`: the row is normalised by comparing the two
 * uuids as text, which is what makes the unique index a *pair* index. Exported
 * because both the API store and any client that wants to key a cache by the
 * pair have to agree on the ordering, and "sort them" is a rule that is easy to
 * apply inconsistently.
 */
export function friendshipPair(a: string, b: string): { low: string; high: string } {
  return a < b ? { low: a, high: b } : { low: b, high: a };
}

/** One friend, as a list renders them. */
export const FriendSchema = z
  .object({
    userId: IdSchema,
    state: FriendshipStateSchema,
    /** Who opened the request. A client renders "accept/decline" only to the other one. */
    requestedBy: IdSchema,
    requestedAt: IsoDateTimeSchema,
    respondedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type Friend = z.infer<typeof FriendSchema>;

/**
 * One thing a friend did that is worth surfacing (§19 row 1, "friends' event
 * activity").
 *
 * Deliberately generic — `kind` is an open-ended string rather than an enum —
 * because the module that *owns* the activity contributes it (`event` in P43,
 * and nothing today). An enum here would mean editing this file every time
 * another module has something to say, and the closed sets in this package
 * exist to constrain columns; this is not one.
 */
export const FriendActivitySchema = z
  .object({
    userId: IdSchema,
    kind: z.string().min(1).max(64),
    subjectType: z.string().min(1).max(32),
    subjectId: IdSchema,
    title: z.string().min(1).max(200),
    occurredAt: IsoDateTimeSchema,
  })
  .strict();
export type FriendActivity = z.infer<typeof FriendActivitySchema>;

/*
 * ---------------------------------------------------------------------------
 * Followers
 * ---------------------------------------------------------------------------
 */

/**
 * What may be followed.
 *
 * Feature map §19 row 2 in full: "Followers / follow collections & businesses",
 * plus following a person, which is the row's own subject. Each is claimed by
 * the module that owns the entity through `FollowTargetRegistry` in `apps/api`,
 * so an unclaimed type refuses every follow rather than storing an id whose
 * existence nothing can confirm — the `ContentSubjectRegistry` arrangement.
 */
export const FOLLOW_TARGET_TYPES = ['user', 'collection', 'business'] as const;
export const FollowTargetTypeSchema = z.enum(FOLLOW_TARGET_TYPES);
export type FollowTargetType = z.infer<typeof FollowTargetTypeSchema>;

export function isFollowTargetType(value: string): value is FollowTargetType {
  return (FOLLOW_TARGET_TYPES as readonly string[]).includes(value);
}

export const FollowSchema = z
  .object({
    targetType: FollowTargetTypeSchema,
    targetId: IdSchema,
    followedAt: IsoDateTimeSchema,
  })
  .strict();
export type Follow = z.infer<typeof FollowSchema>;

/*
 * ---------------------------------------------------------------------------
 * Blocks and reports
 * ---------------------------------------------------------------------------
 */

export const BlockSchema = z
  .object({
    blockedUserId: IdSchema,
    blockedAt: IsoDateTimeSchema,
  })
  .strict();
export type Block = z.infer<typeof BlockSchema>;

/**
 * Why somebody reported an account.
 *
 * A closed set because it is a `CHECK` and because the Super Admin's queue
 * groups by it. The six are feature map §31's own moderation vocabulary
 * ("spam, harassment, impersonation, nudity/sexual content, scam/fraud,
 * underage"), narrowed to what a *person* report can mean; `other` carries the
 * free-text note.
 *
 * The set is stated here rather than in `config` because P25 builds its queues
 * and routing rules on top of it, and a reason a rule was written against must
 * not disappear when an administrator edits a list.
 */
export const USER_REPORT_REASONS = [
  'spam',
  'harassment',
  'impersonation',
  'sexual_content',
  'scam',
  'underage',
  'other',
] as const;
export const UserReportReasonSchema = z.enum(USER_REPORT_REASONS);
export type UserReportReason = z.infer<typeof UserReportReasonSchema>;

/** What P25 does with the row. Until then every report sits at `open`. */
export const USER_REPORT_STATES = ['open', 'actioned', 'dismissed'] as const;
export const UserReportStateSchema = z.enum(USER_REPORT_STATES);
export type UserReportState = z.infer<typeof UserReportStateSchema>;

/*
 * ---------------------------------------------------------------------------
 * Request payloads
 * ---------------------------------------------------------------------------
 */

export const FriendRequestInputSchema = z.object({ userId: IdSchema }).strict();
export type FriendRequestInput = z.infer<typeof FriendRequestInputSchema>;

export const FollowInputSchema = z
  .object({ targetType: FollowTargetTypeSchema, targetId: IdSchema })
  .strict();
export type FollowInput = z.infer<typeof FollowInputSchema>;

export const BlockInputSchema = z.object({ userId: IdSchema }).strict();
export type BlockInput = z.infer<typeof BlockInputSchema>;

/**
 * A report of an account.
 *
 * `note` is capped rather than unbounded and is never rendered as HTML
 * anywhere: it is read by a moderator in P25's console, which is a React
 * surface, and the cap is what keeps a report from being a payload.
 */
export const UserReportInputSchema = z
  .object({
    userId: IdSchema,
    reason: UserReportReasonSchema,
    note: z.string().trim().max(1000).optional(),
    /** The conversation the reporter was looking at, when there was one. */
    conversationId: IdSchema.optional(),
  })
  .strict();
export type UserReportInput = z.infer<typeof UserReportInputSchema>;

/**
 * "People near me" (§19 row 1, "nearby discovery").
 *
 * The radius is bounded here as well as by `social.nearby_max_radius_km`,
 * because a schema is the boundary a malformed request meets first and a
 * config row is a product decision about how far *within* that a deployment
 * goes.
 */
export const NearbyPeopleQuerySchema = z
  .object({
    radiusKm: z.coerce.number().positive().max(500).optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .strict();
export type NearbyPeopleQuery = z.infer<typeof NearbyPeopleQuerySchema>;
