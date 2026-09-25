import 'server-only';

/**
 * The Talk forum, as this app reads it — `SOC-4`, feature map §19 "Talk forum
 * (categories/cities, threads, replies, report)" (P88e · TASK-088e, over
 * P88b's API).
 *
 * ## Read signed in when there is a session, and anonymously otherwise
 *
 * Every forum read is `@Public()`, but each thread's and reply's `can*`
 * booleans — and `rules.canPost` — are resolved **for the caller**, and posts
 * by somebody the caller blocked are absent. So the token is sent when there
 * is one and the page still renders without it; that is why none of these is
 * `"use cache"`d. The two vocabularies are: they are the same for everybody.
 *
 * ## A 404 is a missing thing, anything else is thrown
 *
 * A thread that does not exist, or whose author blocked the reader, answers
 * 404 and becomes `null` — the page's `notFound()`. The flag being off is
 * **not** a read failure here: the forum's reads carry on while `talk_forum` is
 * off (ADR-113), and `rules.open` is how a page learns it. So every other
 * status throws, because a 500 rendered as an empty board is the failure that
 * never gets reported.
 */

import { cacheLife, cacheTag } from 'next/cache';
import {
  CATEGORY_KINDS,
  ForumReplyPageSchema,
  ForumRulesSchema,
  ForumThreadPageSchema,
  ForumThreadSchema,
  LocationSchema,
  type Category,
  type CategoryKind,
  type ForumReplyPage,
  type ForumRules,
  type ForumSort,
  type ForumThread,
  type ForumThreadPage,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';
import { categories, TAXONOMY_CACHE_TAG } from '@/lib/server/taxonomy';

/** Threads on one board page. */
export const FORUM_BOARD_PAGE_SIZE = 20;
/** Replies on one thread page — the API's own default. */
export const FORUM_REPLY_PAGE_SIZE = 50;
/**
 * How many supported cities the picker offers: `MAX_PAGE_SIZE`, in the API's
 * own order (featured, then by population). A deployment with more supported
 * cities than this needs a searching picker, recorded as PRD §12 q706.
 */
export const FORUM_CITY_PICKER_MAX = 100;

async function read<T>(route: string, path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();

  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      path,
      ...(token === undefined ? {} : { accessToken: token }),
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    // The route, never the path: a path carries ids.
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

/**
 * `GET /forum/rules?cityId=` — what a composer may not set, for this reader
 * and place. `null` when `cityId` names no location.
 *
 * Without a city the flag is asked with no country, so a `talk_forum`
 * targeted at countries resolves off there — which is true: nobody can post
 * to "no city".
 */
export async function forumRules(cityId?: string): Promise<ForumRules | null> {
  const query = cityId === undefined ? '' : `?${new URLSearchParams({ cityId }).toString()}`;
  return read('GET /forum/rules', `/forum/rules${query}`, ForumRulesSchema);
}

export interface ForumBoardQuery {
  readonly cityId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly sort?: ForumSort | undefined;
  readonly offset: number;
}

/**
 * `GET /forum/threads` — a board. Never `null`: an unknown city or category
 * is an empty board, not a missing one.
 */
export async function forumBoard(query: ForumBoardQuery): Promise<ForumThreadPage> {
  const params = new URLSearchParams({
    limit: String(FORUM_BOARD_PAGE_SIZE),
    offset: String(query.offset),
  });
  if (query.cityId !== undefined) params.set('cityId', query.cityId);
  if (query.categoryId !== undefined) params.set('categoryId', query.categoryId);
  if (query.sort !== undefined) params.set('sort', query.sort);
  const page = await read(
    'GET /forum/threads',
    `/forum/threads?${params.toString()}`,
    ForumThreadPageSchema,
  );
  return page ?? { items: [], total: 0, sort: query.sort ?? 'activity' };
}

/** `GET /forum/threads/:threadId`. */
export async function forumThread(threadId: string): Promise<ForumThread | null> {
  return read('GET /forum/threads/:threadId', `/forum/threads/${threadId}`, ForumThreadSchema);
}

/** `GET /forum/threads/:threadId/replies`, oldest first. */
export async function forumReplies(
  threadId: string,
  offset: number,
): Promise<ForumReplyPage | null> {
  const params = new URLSearchParams({
    limit: String(FORUM_REPLY_PAGE_SIZE),
    offset: String(offset),
  });
  return read(
    'GET /forum/threads/:threadId/replies',
    `/forum/threads/${threadId}/replies?${params.toString()}`,
    ForumReplyPageSchema,
  );
}

/* ------------------------------------------------------------ vocabularies */

/** A city a thread may be filed under, as the picker shows it. */
export interface ForumCity {
  readonly id: string;
  readonly name: string;
}

const CityPageSchema = z.object({ items: z.array(LocationSchema), total: z.int().min(0) });

/**
 * The supported cities (`GET /geo/locations?kind=city&supported=true`) — the
 * forum's city vocabulary is the platform's (q696), and only a city JEIGER
 * operates in can hold a thread.
 *
 * Cached: the answer is the same for everybody. An unreachable geo read is a
 * picker with nothing in it, which the pages render as such — not an error
 * page over a board that can still be read.
 */
export async function forumCities(): Promise<{
  readonly cities: readonly ForumCity[];
  readonly total: number;
}> {
  'use cache';
  cacheLife('hours');
  cacheTag('geo-cities');

  const params = new URLSearchParams({
    kind: 'city',
    supported: 'true',
    limit: String(FORUM_CITY_PICKER_MAX),
  });
  try {
    const payload = await apiFetch<unknown>({ path: `/geo/locations?${params.toString()}` });
    const parsed = CityPageSchema.safeParse(payload);
    if (!parsed.success) return { cities: [], total: 0 };
    return {
      cities: parsed.data.items.map((city) => ({ id: city.id, name: city.name })),
      total: parsed.data.total,
    };
  } catch {
    return { cities: [], total: 0 };
  }
}

/** One kind's active categories, for an `<optgroup>`. */
export interface ForumCategoryGroup {
  readonly kind: CategoryKind;
  readonly categories: readonly Pick<Category, 'id' | 'name' | 'parentId'>[];
}

/**
 * Every active category, grouped by kind.
 *
 * A thread may be filed under a category **of any kind** (q696), so the
 * picker offers all four catalogues rather than choosing one; a kind with no
 * active categories is left out.
 */
export async function forumCategoryGroups(): Promise<readonly ForumCategoryGroup[]> {
  'use cache';
  cacheLife('hours');
  cacheTag(TAXONOMY_CACHE_TAG);

  const groups = await Promise.all(
    CATEGORY_KINDS.map(async (kind) => ({
      kind,
      categories: (await categories(kind)).map(({ id, name, parentId }) => ({
        id,
        name,
        parentId,
      })),
    })),
  );
  return groups.filter((group) => group.categories.length > 0);
}
