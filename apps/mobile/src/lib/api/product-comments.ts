/**
 * `HOME-9`'s product comments on the phone (TASK-304) — the web's
 * `product-page.ts` and `product-comment.actions.ts` over the same routes.
 *
 * `open: false` (the `product_comments` flag is off) is an answer, not a
 * failure: the page says comments are not open rather than offering a box that
 * refuses. A read that fails throws, so the sheet can offer a retry.
 */

import {
  ProductCommentLikeCountSchema,
  ProductCommentPageSchema,
  ProductCommentSchema,
  ProductCommentWriteSchema,
  type ProductComment,
  type ProductCommentPage,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, apiVoid, query } from './client';

export const PRODUCT_COMMENT_PAGE_SIZE = 50;

export async function productComments(productId: string, offset = 0): Promise<ProductCommentPage> {
  return api(
    {
      path: `/products/${productId}/comments${query({
        limit: PRODUCT_COMMENT_PAGE_SIZE,
        sort: 'newest',
        offset: offset > 0 ? offset : undefined,
      })}`,
    },
    ProductCommentPageSchema,
  );
}

/** One comment's direct replies, oldest first. */
export async function productCommentReplies(commentId: string): Promise<readonly ProductComment[]> {
  const page = await api(
    {
      path: `/product-comments/${commentId}/replies${query({ limit: PRODUCT_COMMENT_PAGE_SIZE })}`,
    },
    z.object({ items: z.array(ProductCommentSchema) }).loose(),
  );
  return page.items;
}

/** A comment, or a reply under `parentId`. */
export async function postProductComment(
  productId: string,
  text: string,
  parentId?: string,
): Promise<void> {
  const body = ProductCommentWriteSchema.parse({
    body: text,
    ...(parentId === undefined ? {} : { parentId }),
  });
  await api(
    { method: 'POST', path: `/products/${productId}/comments`, body },
    z.looseObject({ id: z.string() }),
  );
}

export async function setProductCommentLike(commentId: string, on: boolean): Promise<number> {
  const answer = await api(
    { method: on ? 'PUT' : 'DELETE', path: `/product-comments/${commentId}/like` },
    ProductCommentLikeCountSchema,
  );
  return answer.likeCount;
}

export async function deleteProductComment(commentId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `/product-comments/${commentId}` });
}

export interface CommentReportReason {
  readonly key: string;
  readonly label: string;
  readonly requiresNote: boolean;
}

/** Why a comment can be reported; empty when the list cannot be read. */
export async function commentReportReasons(): Promise<readonly CommentReportReason[]> {
  try {
    const { items } = await api(
      { path: `/report-reasons${query({ entityType: 'comment' })}` },
      z.looseObject({
        items: z.array(
          z.looseObject({ key: z.string(), label: z.string(), requiresNote: z.boolean() }),
        ),
      }),
    );
    return items.map(({ key, label, requiresNote }) => ({ key, label, requiresNote }));
  } catch {
    return [];
  }
}

export async function reportProductComment(
  commentId: string,
  reason: string,
  note: string,
): Promise<void> {
  await apiVoid({
    method: 'POST',
    path: `/product-comments/${commentId}/report`,
    body: { reason, ...(note.trim() === '' ? {} : { note: note.trim() }) },
  });
}
