/**
 * The Talk forum — the platform-wide half of `SOC-4` (P88b · TASK-088b;
 * feature map §19 "Talk forum (categories/cities, threads, replies, report)",
 * Consumer "Post", Super Admin "Forum admin, taxonomy, moderation"; ADR-113).
 *
 * ## One vocabulary, not two
 *
 * A thread is filed under **one city** (a `locations` row of kind `city`,
 * `modules/geo`) and **one category** (a `categories` row, `modules/taxonomy`).
 * The forum has no category list of its own: §19's "taxonomy" is the Super
 * Admin's existing taxonomy console, and a second list of topics maintained
 * beside it would drift from the one every business, group and event is filed
 * under (PRD §12 q696).
 *
 * ## What is deliberately absent
 *
 * Likes, follows and notifications. §10's group discussions name all three in
 * their row; §19's forum row names threads, replies and report and nothing
 * else, so none of them is built (q698). The status vocabulary and the author
 * shape are the community ones every other post surface uses
 * (`event-comments.ts`), so a moderator never meets a fourth spelling of
 * "removed".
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

/*
 * ---------------------------------------------------------------------------
 * Sorting and limits
 * ---------------------------------------------------------------------------
 */

/**
 * How a board is ordered. `activity` is the newest published reply, or the
 * thread itself. There is no `top`: nothing on a forum post is counted but its
 * replies.
 */
export const FORUM_SORTS = ['activity', 'newest', 'most_replies'] as const;
export const ForumSortSchema = z.enum(FORUM_SORTS);
export type ForumSort = z.infer<typeof ForumSortSchema>;

/**
 * `forum.limits` — the operator's bounds, far inside the wire ceilings.
 *
 * The per-day allowances are anti-spam and counted from the rows, the
 * `qa.limits` arrangement (so a restart hands nobody a fresh allowance).
 */
export const ForumLimitsSchema = z
  .object({
    threadsPerDay: z.int().min(0).max(1_000),
    repliesPerDay: z.int().min(0).max(5_000),
    titleMax: z.int().min(20).max(COMMUNITY_TITLE_CEILING),
    bodyMax: z.int().min(100).max(COMMUNITY_BODY_CEILING),
    replyMax: z.int().min(50).max(COMMUNITY_BODY_CEILING),
  })
  .strict();
export type ForumLimits = z.infer<typeof ForumLimitsSchema>;

/*
 * ---------------------------------------------------------------------------
 * Writes
 * ---------------------------------------------------------------------------
 */

export const ForumThreadWriteSchema = z
  .object({
    cityId: IdSchema,
    categoryId: IdSchema,
    title: z.string().trim().min(1).max(COMMUNITY_TITLE_CEILING),
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING),
  })
  .strict();
export type ForumThreadWrite = z.infer<typeof ForumThreadWriteSchema>;

/**
 * Rewording a thread. The city and the category are not editable: a thread
 * moved between boards takes its replies somewhere their authors did not
 * write them (q697).
 */
export const ForumThreadUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(COMMUNITY_TITLE_CEILING).optional(),
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING).optional(),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.body !== undefined, {
    message: 'Change the title, the body, or both.',
  });
export type ForumThreadUpdate = z.infer<typeof ForumThreadUpdateSchema>;

/** A reply answers the thread. Flat: §19 names no reply-to-a-reply (q698). */
export const ForumReplyWriteSchema = z
  .object({ body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING) })
  .strict();
export type ForumReplyWrite = z.infer<typeof ForumReplyWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * Reads
 * ---------------------------------------------------------------------------
 */

/**
 * The city or the category a thread is filed under, as a reader sees it.
 * `null` on the thread when the taxonomy or geo row it names no longer
 * resolves — the thread stands, the label goes.
 */
export const ForumPlaceSchema = z
  .object({ id: IdSchema, name: z.string(), slug: z.string() })
  .strict();
export type ForumPlace = z.infer<typeof ForumPlaceSchema>;

export const ForumThreadSchema = z
  .object({
    id: IdSchema,
    city: ForumPlaceSchema.nullable(),
    category: ForumPlaceSchema.nullable(),
    author: CommunityAuthorSchema.nullable(),
    title: z.string().nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    locked: z.boolean(),
    replyCount: z.int().min(0),
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canReply: z.boolean(),
    /** False on your own post: you cannot report what you wrote. */
    canReport: z.boolean(),
    lastActivityAt: IsoDateTimeSchema,
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ForumThread = z.infer<typeof ForumThreadSchema>;

export const ForumReplySchema = z
  .object({
    id: IdSchema,
    threadId: IdSchema,
    author: CommunityAuthorSchema.nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    canReport: z.boolean(),
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ForumReply = z.infer<typeof ForumReplySchema>;

export const ForumThreadPageSchema = z
  .object({
    items: z.array(ForumThreadSchema),
    total: z.int().min(0),
    sort: ForumSortSchema,
  })
  .strict();
export type ForumThreadPage = z.infer<typeof ForumThreadPageSchema>;

export const ForumReplyPageSchema = z
  .object({ items: z.array(ForumReplySchema), total: z.int().min(0) })
  .strict();
export type ForumReplyPage = z.infer<typeof ForumReplyPageSchema>;

/**
 * What a composer may not set — read from the owner rather than copied (P83d).
 *
 * `open` is the `talk_forum` flag for this caller and place; `canPost` adds a
 * session. The lengths are `forum.limits`, which sit far below the ceilings a
 * form would otherwise take its `maxlength` from.
 */
export const ForumRulesSchema = z
  .object({
    open: z.boolean(),
    canPost: z.boolean(),
    titleMax: z.int().min(1),
    bodyMax: z.int().min(1),
    replyMax: z.int().min(1),
  })
  .strict();
export type ForumRules = z.infer<typeof ForumRulesSchema>;

/*
 * ---------------------------------------------------------------------------
 * The Super Admin reads — §19's "forum admin, taxonomy, moderation"
 * ---------------------------------------------------------------------------
 */

/** A thread as a moderator sees it: every status, the author's id and the reason. */
export const AdminForumThreadSchema = z
  .object({
    id: IdSchema,
    cityId: IdSchema,
    categoryId: IdSchema,
    authorId: IdSchema.nullable(),
    title: z.string().nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    locked: z.boolean(),
    replyCount: z.int().min(0),
    removalReason: z.string().nullable(),
    lastActivityAt: IsoDateTimeSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminForumThread = z.infer<typeof AdminForumThreadSchema>;

export const AdminForumReplySchema = z
  .object({
    id: IdSchema,
    threadId: IdSchema,
    authorId: IdSchema.nullable(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    removalReason: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminForumReply = z.infer<typeof AdminForumReplySchema>;

/**
 * One row of the taxonomy read: a category or a city and how many published
 * threads are filed under it. `name` is `null` when the row no longer
 * resolves — which is exactly the thing a taxonomy console needs to show.
 */
export const AdminForumTaxonomyEntrySchema = z
  .object({ id: IdSchema, name: z.string().nullable(), threads: z.int().min(0) })
  .strict();
export type AdminForumTaxonomyEntry = z.infer<typeof AdminForumTaxonomyEntrySchema>;

export const AdminForumTaxonomySchema = z
  .object({
    categories: z.array(AdminForumTaxonomyEntrySchema),
    cities: z.array(AdminForumTaxonomyEntrySchema),
  })
  .strict();
export type AdminForumTaxonomy = z.infer<typeof AdminForumTaxonomySchema>;

/*
 * ---------------------------------------------------------------------------
 * Rules
 * ---------------------------------------------------------------------------
 */

/**
 * Every category a board filtered by `rootId` shows: the category and all of
 * its descendants, so a reader browsing _Restaurants_ also sees the thread
 * filed under _Italian_. The tree is the taxonomy's; this only walks it.
 *
 * `rootId` is always in the answer, even when it is not in `categories` — a
 * category that stopped resolving still names the threads filed under it.
 * A cycle cannot loop (the taxonomy refuses one, and this visits each id once).
 */
export function forumCategoryScope(
  categories: readonly { readonly id: string; readonly parentId: string | null }[],
  rootId: string,
): string[] {
  const children = new Map<string, string[]>();
  for (const category of categories) {
    if (category.parentId === null) continue;
    const siblings = children.get(category.parentId) ?? [];
    siblings.push(category.id);
    children.set(category.parentId, siblings);
  }
  const scope: string[] = [];
  const seen = new Set<string>();
  const queue = [rootId];
  // Breadth first; the queue only grows, so an index walks it without a shift.
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    scope.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return scope;
}

/**
 * Whether a thread appears on a board. A published thread does; a tombstone
 * does only while published replies still hang off it, because those replies
 * are other people's words and the board is the only way to reach them. A
 * tombstone nobody answered is noise with no title.
 */
export function forumThreadListed(thread: {
  readonly status: CommunityPostStatus;
  readonly replyCount: number;
}): boolean {
  return thread.status === 'published' || thread.replyCount > 0;
}

/** May anybody reply? Only to a published, unlocked thread. A lock is the moderator's. */
export function forumThreadOpen(thread: {
  readonly status: CommunityPostStatus;
  readonly locked: boolean;
}): boolean {
  return thread.status === 'published' && !thread.locked;
}
