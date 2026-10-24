/**
 * Product comments — a public conversation under a product, beside its reviews
 * (TASK-132 · `HOME-9`; feature map §6 "Product page: comments"; PRD §12 q1235).
 *
 * A review is a rating with words (`REV-1`): one per person, scored, owner
 * replies. A comment is a question or a remark anybody may add, replied to in a
 * thread, liked, withdrawn and reported — the event comment's shape
 * (`event-comments.ts`), whose post vocabulary this file reuses rather than
 * spelling "removed" a second way.
 *
 * Behind the `product_comments` flag, asked in the service (it gates no
 * feature key: §29 sells no tier of commenting). Every limit is a
 * `product.comment_*` config row.
 */

import { z } from 'zod';

import {
  COMMENT_DEPTH_CEILING,
  COMMUNITY_BODY_CEILING,
  CommunityAuthorSchema,
  CommunityPostStatusSchema,
  EventCommentSortSchema,
} from './event-comments.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/** `newest` or `oldest` — the event comment's two orders, shared. */
export const ProductCommentSortSchema = EventCommentSortSchema;
export type ProductCommentSort = z.infer<typeof ProductCommentSortSchema>;

export const ProductCommentWriteSchema = z
  .object({
    body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING),
    /** Absent for a top-level comment. */
    parentId: IdSchema.optional(),
  })
  .strict();
export type ProductCommentWrite = z.infer<typeof ProductCommentWriteSchema>;

export const ProductCommentUpdateSchema = z
  .object({ body: z.string().trim().min(1).max(COMMUNITY_BODY_CEILING) })
  .strict();
export type ProductCommentUpdate = z.infer<typeof ProductCommentUpdateSchema>;

export const ProductCommentSchema = z
  .object({
    id: IdSchema,
    productId: IdSchema,
    parentId: IdSchema.nullable(),
    rootId: IdSchema.nullable(),
    depth: z.int().min(0).max(COMMENT_DEPTH_CEILING),
    author: CommunityAuthorSchema.nullable(),
    /**
     * Whether the author spoke for the product's business — they could act as
     * its owner when they wrote. Shown as a "Business" mark, never as a role.
     */
    byOwner: z.boolean(),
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
    canReport: z.boolean(),
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ProductComment = z.infer<typeof ProductCommentSchema>;

/**
 * A page of comments, and whether this viewer may add one — so the product page
 * draws the composer from the API's answer, never from a guess about the flag.
 */
export const ProductCommentPageSchema = z
  .object({
    items: z.array(ProductCommentSchema),
    total: z.int().min(0),
    /**
     * Comments are switched on here (the `product_comments` flag). Off, the API
     * answers no items and the page draws no section.
     */
    open: z.boolean(),
    /** `open`, and the viewer is signed in. */
    canComment: z.boolean(),
    /** The configured longest comment, for the composer's counter. */
    maxLength: z.int().min(1),
  })
  .strict();
export type ProductCommentPage = z.infer<typeof ProductCommentPageSchema>;

/** `PUT`/`DELETE …/like` answers the recomputed count. */
export const ProductCommentLikeCountSchema = z.object({ likeCount: z.int().min(0) }).strict();
export type ProductCommentLikeCount = z.infer<typeof ProductCommentLikeCountSchema>;

/**
 * One product comment for a Trust & Safety `comment` case (TASK-132c), read by
 * `GET /admin/product-comments/:id` under `permission.case.read`.
 *
 * A case names only `comment` and an id, and event comments share the type
 * (PRD §12 q1235), so the case page asks this read and draws the words, the
 * product and the standing when it answers — and says "not a product comment"
 * on a 404. The words are what the row holds: a tombstone's are gone.
 */
export const AdminProductCommentSchema = z
  .object({
    id: IdSchema,
    productId: IdSchema,
    parentId: IdSchema.nullable(),
    authorId: IdSchema.nullable(),
    byOwner: z.boolean(),
    body: z.string().nullable(),
    status: CommunityPostStatusSchema,
    removalReason: z.string().nullable(),
    likeCount: z.int().min(0),
    replyCount: z.int().min(0),
    editedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminProductComment = z.infer<typeof AdminProductCommentSchema>;
