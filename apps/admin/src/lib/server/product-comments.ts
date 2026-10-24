import 'server-only';

/**
 * One product comment for a Trust & Safety `comment` case (TASK-132c).
 *
 * A case names `comment` and an id, and event comments use the same type
 * (PRD §12 q1235), so `not_found` here means "not a product comment" — an event
 * comment, or one retention or erasure took — and the case page says so.
 */

import { AdminProductCommentSchema, IdSchema, type AdminProductComment } from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

export async function adminProductComment(
  commentId: string,
): Promise<ReadResult<AdminProductComment>> {
  if (!IdSchema.safeParse(commentId).success) return { ok: false, reason: 'not_found' };
  const result = await readApi<unknown>(`/admin/product-comments/${encodeURIComponent(commentId)}`);
  if (!result.ok) return result;
  const parsed = AdminProductCommentSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}
