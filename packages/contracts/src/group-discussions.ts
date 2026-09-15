/**
 * Group discussions and group statistics — `GRP-4`, and the group half of
 * `SOC-4` (P50 · TASK-050; feature map §10 "Group discussions: create, reply,
 * like, follow, delete, lock, report" / Super Admin "Enable, sorting, moderation
 * queue, notifications", and "Group statistics"; ADR-058).
 *
 * The status and report vocabulary is shared with event comments and imported
 * from `event-comments.ts`.
 */

import { z } from 'zod';

import {
  COMMUNITY_BODY_CEILING,
  COMMUNITY_TITLE_CEILING,
  CommunityAuthorSchema,
  CommunityPostStatusSchema,
  type CommunityPostStatus,
} from './event-comments.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/**
 * §10's "sorting". `activity` is the last reply (or the post itself), which is
 * how a board of conversations is normally read; `top` is likes.
 */
export const DISCUSSION_SORTS = ['activity', 'newest', 'top', 'most_replies'] as const;
export const DiscussionSortSchema = z.enum(DISCUSSION_SORTS);
export type DiscussionSort = z.infer<typeof DiscussionSortSchema>;

/** What a like may land on. */
export const DISCUSSION_LIKE_TARGETS = ['discussion', 'reply'] as const;
export const DiscussionLikeTargetSchema = z.enum(DISCUSSION_LIKE_TARGETS);
export type DiscussionLikeTarget = z.infer<typeof DiscussionLikeTargetSchema>;

export const DiscussionWriteSchema = z
  .object({
    title: z.string().trim().min(1).max(COMMUNITY_TITLE_CEILING),
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING),
  })
  .strict();
export type DiscussionWrite = z.infer<typeof DiscussionWriteSchema>;

export const DiscussionUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(COMMUNITY_TITLE_CEILING).optional(),
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING).optional(),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.body !== undefined, {
    message: 'Change the title, the body, or both.',
  });
export type DiscussionUpdate = z.infer<typeof DiscussionUpdateSchema>;

export const DiscussionReplyWriteSchema = z
  .object({
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING),
    /** A reply to a reply. One level only: a reply's parent is a top-level reply (q290). */
    parentReplyId: IdSchema.optional(),
  })
  .strict();
export type DiscussionReplyWrite = z.infer<typeof DiscussionReplyWriteSchema>;

export const DiscussionReplyUpdateSchema = z
  .object({ body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING) })
  .strict();
export type DiscussionReplyUpdate = z.infer<typeof DiscussionReplyUpdateSchema>;

export const DiscussionQuerySchema = z
  .object({
    sort: DiscussionSortSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).max(10_000).optional(),
  })
  .strict();
export type DiscussionQuery = z.infer<typeof DiscussionQuerySchema>;

export const DiscussionSchema = z
  .object({
    id: IdSchema,
    groupId: IdSchema,
    author: CommunityAuthorSchema.nullable(),
    title: z.string().nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    locked: z.boolean(),
    likeCount: z.int().min(0),
    replyCount: z.int().min(0),
    likedByViewer: z.boolean(),
    followedByViewer: z.boolean(),
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canModerate: z.boolean(),
    canReply: z.boolean(),
    lastActivityAt: IsoDateTimeSchema,
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type Discussion = z.infer<typeof DiscussionSchema>;

export const DiscussionReplySchema = z
  .object({
    id: IdSchema,
    discussionId: IdSchema,
    parentReplyId: IdSchema.nullable(),
    author: CommunityAuthorSchema.nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    likeCount: z.int().min(0),
    likedByViewer: z.boolean(),
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canModerate: z.boolean(),
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type DiscussionReply = z.infer<typeof DiscussionReplySchema>;

/**
 * May this post be replied to or liked by this viewer? A locked discussion is
 * closed to members; the people who moderate it may still write (q291).
 */
export function isDiscussionOpenTo(
  discussion: { readonly status: CommunityPostStatus; readonly locked: boolean },
  moderator: boolean,
): boolean {
  if (discussion.status !== 'published') return false;
  return !discussion.locked || moderator;
}

/* ------------------------------------------------------------- statistics */

/**
 * §10's "Group statistics", as the read model stores it. Every figure is a
 * count or an average that says how many answers it is over; nothing here is
 * about a named person, so no k-anonymity threshold applies (contrast RSVP
 * insights, which describe attendees).
 */
export const GroupStatisticsSchema = z
  .object({
    groupId: IdSchema,
    membersActive: z.int().min(0),
    membersJoinedLast30Days: z.int().min(0),
    membersLeftLast30Days: z.int().min(0),
    discussions: z.int().min(0),
    discussionReplies: z.int().min(0),
    eventsUpcoming: z.int().min(0),
    eventsPast: z.int().min(0),
    eventsCancelled: z.int().min(0),
    /** Going RSVPs across the group's past events. */
    attendance: z.int().min(0),
    /** The group's own displayed rating — `null` below `review.min_reviews_for_display`. */
    rating: z.number().nullable(),
    reviewCount: z.int().min(0),
    computedAt: IsoDateTimeSchema,
  })
  .strict();
export type GroupStatistics = z.infer<typeof GroupStatisticsSchema>;
