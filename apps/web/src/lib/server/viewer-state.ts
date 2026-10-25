/**
 * The viewer's own like, Wishlist and rating for a page of products
 * (TASK-182 · `HOME-3`, PRD §12 q1292).
 *
 * One `GET /products/viewer-state` per feed page, read on the server: the home
 * page for the first page, the masonry route for every later one. A visitor has
 * no state to read, so the call is not made without a session; a failure is
 * `null`, and the cards draw as not liked rather than the feed failing — the
 * toggles still work, and the next press answers the truth.
 */

import 'server-only';

import {
  PRODUCT_VIEWER_STATE_MAX_IDS,
  ProductViewerStatePageSchema,
  type ProductViewerStatePage,
} from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function viewerStateFor(
  productIds: readonly string[],
): Promise<ProductViewerStatePage | null> {
  // A sponsored copy repeats its product; the API answers each id once anyway.
  const ids = [...new Set(productIds)].slice(0, PRODUCT_VIEWER_STATE_MAX_IDS);
  if (ids.length === 0) return null;

  const token = await accessToken();
  if (token === undefined) return null;

  try {
    const params = new URLSearchParams({ ids: ids.join(',') });
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `/products/viewer-state?${params.toString()}`,
      accessToken: token,
    });
    const parsed = ProductViewerStatePageSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
