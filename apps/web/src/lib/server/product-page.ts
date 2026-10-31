/**
 * The reads behind `/products/:id` — `HOME-8`'s product page and `HOME-9`'s
 * comments (TASK-132).
 *
 * Public reads only: a signed-out visitor sees the product, its reviews and its
 * comments. `forwardedFromHeaders()` carries the session (when there is one) and
 * the edge's headers, so the comment list answers `canComment` and the per-row
 * `can*` for this viewer.
 *
 * ## The product is parsed with its shape, not its `.strict()` schema
 *
 * `GET /products/:id` answers a `moderationNote` the contracts' `ProductSchema`
 * does not list, and a strict parse of a response nobody had parsed with is the
 * drift this repository keeps finding (P51). `z.object(ProductSchema.shape)` is
 * the same fields, stripping what it does not know, so a field added to the
 * response later cannot take the page down.
 */

import 'server-only';

import { cache } from 'react';
import {
  ProductCommentPageSchema,
  ProductCommentSchema,
  ProductEventPageSchema,
  ProductSchema,
  type ProductComment,
  type ProductCommentPage,
  type ProductEventPage,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/**
 * A public read **as this viewer**: the session's token when there is one, so
 * the answer's per-viewer fields (`canComment`, `canDelete`…) are theirs. A 401
 * means the token went stale between pages, and the read is retried as a
 * visitor rather than failing a public page (`lib/server/events.ts`'s rule).
 */
async function readAsViewer(path: string): Promise<unknown> {
  const [token, forward] = await Promise.all([accessToken(), forwardedFromHeaders()]);
  try {
    return await apiFetch<unknown>({ path, accessToken: token, forward });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && token !== undefined) {
      return apiFetch<unknown>({ path, forward });
    }
    throw error;
  }
}

const PageProductSchema = z.object(ProductSchema.shape);
export type PageProduct = z.infer<typeof PageProductSchema>;

/** How many top-level comments the page shows at once. */
export const PRODUCT_COMMENT_PAGE_SIZE = 50;

/**
 * The live product, or `null` when there is none this viewer may see (a 404, a
 * malformed id the API refuses with 400, or a body that does not parse).
 */
export const productById = cache(async (productId: string): Promise<PageProduct | null> => {
  let payload: unknown;
  try {
    payload = await readAsViewer(`/products/${encodeURIComponent(productId)}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
  const parsed = PageProductSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
});

/** What the page draws when the comment read fails: no section, nothing promised. */
const CLOSED: ProductCommentPage = {
  items: [],
  total: 0,
  open: false,
  canComment: false,
  maxLength: 1,
};

/**
 * The product's top-level comments for this viewer.
 *
 * A failure is the closed page rather than an error boundary: comments are one
 * section of a product page, and an outage in them must not take the price and
 * the photographs down with it (the menu read's posture, P98c).
 */
export async function productComments(
  productId: string,
  options: { readonly sort?: 'newest' | 'oldest'; readonly offset?: number } = {},
): Promise<ProductCommentPage> {
  const params = new URLSearchParams({
    limit: String(PRODUCT_COMMENT_PAGE_SIZE),
    sort: options.sort ?? 'newest',
  });
  if (options.offset !== undefined && options.offset > 0) {
    params.set('offset', String(options.offset));
  }
  try {
    const payload = await readAsViewer(
      `/products/${encodeURIComponent(productId)}/comments?${params.toString()}`,
    );
    const parsed = ProductCommentPageSchema.safeParse(payload);
    return parsed.success ? parsed.data : CLOSED;
  } catch {
    return CLOSED;
  }
}

const ReplyPageSchema = z.object({ items: z.array(ProductCommentSchema), total: z.int() });

/** One comment's direct replies, oldest first; empty when they cannot be read. */
export async function productCommentReplies(commentId: string): Promise<readonly ProductComment[]> {
  try {
    const payload = await readAsViewer(
      `/product-comments/${encodeURIComponent(commentId)}/replies?limit=${PRODUCT_COMMENT_PAGE_SIZE}`,
    );
    const parsed = ReplyPageSchema.safeParse(payload);
    return parsed.success ? parsed.data.items : [];
  } catch {
    return [];
  }
}

/** How many of the product's events the page shows at once (TASK-132b). */
export const PRODUCT_EVENT_PAGE_SIZE = 12;

const NO_EVENTS: ProductEventPage = { items: [], nextAfter: null };

/**
 * TASK-132b · `HOME-8`: the published events that use this product as their
 * Theme, as this viewer may see them, from `after` on. A failure is no events,
 * for the reason comments close: one section must not take the page down.
 */
export async function productEvents(productId: string, after?: string): Promise<ProductEventPage> {
  const params = new URLSearchParams({ limit: String(PRODUCT_EVENT_PAGE_SIZE) });
  if (after !== undefined) params.set('after', after);
  try {
    const payload = await readAsViewer(
      `/products/${encodeURIComponent(productId)}/events?${params.toString()}`,
    );
    const parsed = ProductEventPageSchema.safeParse(payload);
    return parsed.success ? parsed.data : NO_EVENTS;
  } catch {
    return NO_EVENTS;
  }
}
