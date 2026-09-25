import 'server-only';

/**
 * Content ▸ Talk's reads (`SOC-4`, feature map §19, §40 · P88f over P88b's
 * `/admin/forum`, every route `permission.content.moderate`).
 *
 * Every response is parsed with its contracts schema (P51's rule — a
 * `.strict()` schema nothing parses with has already drifted), and a body that
 * does not match reads as `unavailable` rather than a half-drawn queue.
 *
 * ## Every status, narrowed by a query
 *
 * `GET /admin/forum/threads` is unfiltered by status on purpose: `removed` is
 * the appeal list and `deleted` is what an author withdrew, and a moderator
 * reading a complaint needs both. `status` is **repeated** rather than joined —
 * the API's DTO wraps a scalar into an array and splits nothing (P55).
 *
 * ## Names come from the taxonomy read
 *
 * A thread carries a city id and a category id. `GET /admin/forum/taxonomy`
 * names every one that holds a thread — `null` where it no longer resolves,
 * which is exactly what a moderator needs to see — so the queue names its rows
 * from that one read rather than asking two more modules per page.
 */

import {
  AdminForumReplyPageSchema,
  AdminForumSettingsSchema,
  AdminForumTaxonomySchema,
  AdminForumThreadPageSchema,
  AdminForumThreadSchema,
  type AdminForumReplyPage,
  type AdminForumSettings,
  type AdminForumTaxonomy,
  type AdminForumThread,
  type AdminForumThreadPage,
  type CommunityPostStatus,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export const TALK_PAGE_SIZE = 25;
/** A thread's replies per page on the moderation screen. */
export const TALK_REPLY_PAGE_SIZE = 50;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export interface TalkThreadQuery {
  readonly status?: readonly CommunityPostStatus[] | undefined;
  readonly cityId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly offset?: number | undefined;
}

export async function listForumThreads(
  query: TalkThreadQuery = {},
): Promise<ReadResult<AdminForumThreadPage>> {
  const base = queryString({
    cityId: query.cityId,
    categoryId: query.categoryId,
    limit: TALK_PAGE_SIZE,
    offset: query.offset ?? 0,
  });
  const repeated = (query.status ?? [])
    .map((status) => `status=${encodeURIComponent(status)}`)
    .join('&');
  return parsed(
    await readApi<unknown>(
      `/admin/forum/threads${base}${repeated === '' ? '' : `${base === '' ? '?' : '&'}${repeated}`}`,
    ),
    AdminForumThreadPageSchema,
  );
}

/**
 * One thread in any status — `GET /admin/forum/threads/:threadId`, added at
 * P88f because the public read answers `published` threads only and a
 * moderator reading an appeal needs the removed one.
 */
export async function forumThread(threadId: string): Promise<ReadResult<AdminForumThread>> {
  return parsed(
    await readApi<unknown>(`/admin/forum/threads/${encodeURIComponent(threadId)}`),
    AdminForumThreadSchema,
  );
}

/** A thread's replies in every status, oldest first. */
export async function forumReplies(
  threadId: string,
  offset = 0,
): Promise<ReadResult<AdminForumReplyPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/forum/threads/${encodeURIComponent(threadId)}/replies${queryString({
        limit: TALK_REPLY_PAGE_SIZE,
        offset,
      })}`,
    ),
    AdminForumReplyPageSchema,
  );
}

export async function forumTaxonomy(): Promise<ReadResult<AdminForumTaxonomy>> {
  return parsed(await readApi<unknown>('/admin/forum/taxonomy'), AdminForumTaxonomySchema);
}

export async function forumSettings(): Promise<ReadResult<AdminForumSettings>> {
  return parsed(await readApi<unknown>('/admin/forum/settings'), AdminForumSettingsSchema);
}
