/**
 * Event comments, event chat, event photos and event reviews — the content half
 * of `EVT-9` and the event half of `SOC-4` (P50 · TASK-050; feature map §11
 * "Event photos, reviews, comments, chat", §19 "Event comments (replies, likes,
 * delete, report, notifications) & event chat"; ADR-058).
 *
 * The documents name the capabilities and the Super Admin controls ("Enable,
 * threading, reactions, retention", "Content moderation, chat retention") and no
 * number, so every limit is a config row and every rule no document states is a
 * PRD §12 question (q283 onward).
 *
 * The vocabulary a comment and a group discussion share — what a post's status
 * may be, what a report on one looks like, how a removal is asked for — lives
 * here once, and `group-discussions.ts` imports it: two moderators reading two
 * queues should not meet two spellings of "removed".
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------ shared post vocabulary */

/**
 * - `published` — visible to whoever may see the thing it hangs off.
 * - `deleted` — its author withdrew it. The row stays as a tombstone with no
 *   body while it has replies, so a thread keeps its shape (q284).
 * - `removed` — a moderator took it down (the organizer, or Trust & Safety
 *   through `trust.action` `remove_content`). Also bodiless; the reason is kept
 *   on the row for the author's appeal, never shown to other readers.
 */
export const COMMUNITY_POST_STATUSES = ['published', 'deleted', 'removed'] as const;
export const CommunityPostStatusSchema = z.enum(COMMUNITY_POST_STATUSES);
export type CommunityPostStatus = z.infer<typeof CommunityPostStatusSchema>;

/** A report in an organizer's queue: waiting, acted on, or looked at and let stand. */
export const COMMUNITY_REPORT_STATUSES = ['open', 'resolved', 'dismissed'] as const;
export const CommunityReportStatusSchema = z.enum(COMMUNITY_REPORT_STATUSES);
export type CommunityReportStatus = z.infer<typeof CommunityReportStatusSchema>;

/**
 * The schema ceilings. An operator's limit is `event.comment_max_length` and
 * `group.discussion_*_max_length`; these are the bounds no payload may exceed
 * whatever an operator writes, as `REVIEW_TEXT_CEILING` is for reviews.
 */
export const COMMUNITY_BODY_CEILING = 20_000;
export const COMMUNITY_TITLE_CEILING = 500;
/** The deepest a comment thread may ever be configured to go (0 = no replies). */
export const COMMENT_DEPTH_CEILING = 8;

/**
 * A report, as the reporter files it. The same field bounds as trust's
 * `ReportInputSchema`, because the report is forwarded there verbatim.
 */
export const CommunityReportWriteSchema = z
  .object({
    reason: z.string().trim().min(1).max(120),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();
export type CommunityReportWrite = z.infer<typeof CommunityReportWriteSchema>;

/** An organizer taking a post down, or deciding a report. The reason is required. */
export const CommunityModerationWriteSchema = z
  .object({ reason: z.string().trim().min(3).max(500) })
  .strict();
export type CommunityModerationWrite = z.infer<typeof CommunityModerationWriteSchema>;

export const COMMUNITY_REPORT_DECISIONS = ['resolved', 'dismissed'] as const;
export const CommunityReportDecisionSchema = z
  .object({
    decision: z.enum(COMMUNITY_REPORT_DECISIONS),
    /** `resolved` may also take the post down in the same step. */
    removePost: z.boolean().optional(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export type CommunityReportDecision = z.infer<typeof CommunityReportDecisionSchema>;

/** Who wrote something, as a reader sees it. `null` once the author was erased. */
export const CommunityAuthorSchema = z
  .object({ id: IdSchema, displayName: z.string().nullable() })
  .strict();
export type CommunityAuthor = z.infer<typeof CommunityAuthorSchema>;

/**
 * The body a reader is shown: `null` for a tombstone, whatever was stored.
 * One function, so no surface forgets that a removed post has no text.
 */
export function visibleBody(status: CommunityPostStatus, body: string | null): string | null {
  return status === 'published' ? body : null;
}

/* ---------------------------------------------------------------- comments */

/** Top-level comments are depth 0; a reply is its parent's depth plus one. */
export function replyDepth(parentDepth: number): number {
  return parentDepth + 1;
}

/** May a reply be written under a comment at this depth, with this configured maximum? */
export function canReplyAt(parentDepth: number, maxDepth: number): boolean {
  return replyDepth(parentDepth) <= maxDepth;
}

export const EVENT_COMMENT_SORTS = ['newest', 'oldest'] as const;
export const EventCommentSortSchema = z.enum(EVENT_COMMENT_SORTS);
export type EventCommentSort = z.infer<typeof EventCommentSortSchema>;

export const EventCommentWriteSchema = z
  .object({
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING),
    /** Absent for a top-level comment. */
    parentId: IdSchema.optional(),
  })
  .strict();
export type EventCommentWrite = z.infer<typeof EventCommentWriteSchema>;

export const EventCommentUpdateSchema = z
  .object({ body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING) })
  .strict();
export type EventCommentUpdate = z.infer<typeof EventCommentUpdateSchema>;

export const EventCommentSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    parentId: IdSchema.nullable(),
    rootId: IdSchema.nullable(),
    depth: z.int().min(0).max(COMMENT_DEPTH_CEILING),
    author: CommunityAuthorSchema.nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    likeCount: z.int().min(0),
    replyCount: z.int().min(0),
    likedByViewer: z.boolean(),
    /** What the viewer may do with it — so a client renders buttons it can press. */
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canModerate: z.boolean(),
    canReply: z.boolean(),
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type EventComment = z.infer<typeof EventCommentSchema>;

/**
 * When an ended event's comments and chat are deleted, given a retention
 * period in days — `null` (no period configured) means never. `endsAt` is the
 * event's end (`starts_at + duration`).
 */
export function isPastRetention(endsAt: Date, retentionDays: number | null, now: Date): boolean {
  if (retentionDays === null) return false;
  return endsAt.getTime() + retentionDays * 86_400_000 <= now.getTime();
}

/* -------------------------------------------------------- review composer */

/**
 * Why somebody is not offered the review form on an event. `EVT-9`'s review
 * half sits behind the `event_reviews` flag (feature map §37), and "flag off
 * hides the review composer" is P50's acceptance criterion, so the reason is
 * part of the wire contract rather than a guess a client makes.
 *
 * - `disabled` — `event_reviews` is off for this viewer.
 * - `signed_out` — nobody to write it.
 * - `not_started` — the event has not begun (q286).
 * - `not_attended` — the viewer did not attend and `event.review_requires_attendance` is on.
 * - `owner` — the viewer runs the event (`review.self_review_allowed`).
 * - `not_published` — a draft has nothing to review.
 */
export const REVIEW_COMPOSER_REASONS = [
  'disabled',
  'signed_out',
  'not_started',
  'not_attended',
  'owner',
  'not_published',
] as const;
export const ReviewComposerReasonSchema = z.enum(REVIEW_COMPOSER_REASONS);
export type ReviewComposerReason = z.infer<typeof ReviewComposerReasonSchema>;

export const ReviewComposerSchema = z
  .object({ shown: z.boolean(), reason: ReviewComposerReasonSchema.nullable() })
  .strict();
export type ReviewComposer = z.infer<typeof ReviewComposerSchema>;

/** An event's album as the event page summarises it. */
export const EventAlbumSummarySchema = z
  .object({ photoCount: z.int().min(0), canContribute: z.boolean() })
  .strict();
export type EventAlbumSummary = z.infer<typeof EventAlbumSummarySchema>;

/** Joining the event chat answers the conversation to open through `/conversations/:id`. */
export const EventChatJoinSchema = z
  .object({ conversationId: IdSchema, created: z.boolean() })
  .strict();
export type EventChatJoin = z.infer<typeof EventChatJoinSchema>;
