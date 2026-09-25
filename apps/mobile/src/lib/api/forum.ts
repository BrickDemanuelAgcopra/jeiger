/**
 * The Talk forum, as the phone reads and writes it — `SOC-4`, feature map §19
 * "Talk forum (categories/cities, threads, replies, report)" (P88g over P88b's
 * API; the web's twin is `apps/web/src/lib/server/forum.ts`, P88e).
 *
 * ## Every read is public, and still sends the session
 *
 * The forum's reads are `@Public()`, but each thread's and reply's `can*`
 * booleans — and `rules.canPost` — are resolved **for the caller**, and posts
 * by somebody the caller blocked are absent. `api()` sends the bearer token
 * when there is one and nothing when there is not, which is exactly that.
 *
 * ## A 404 is a missing thing, anything else is thrown
 *
 * The flag being off is **not** a read failure: the reads carry on while
 * `talk_forum` is off (ADR-113) and `rules.open` is how a screen learns it. So
 * a 404 (a thread that does not exist, or whose author blocked the reader) is
 * `null`, and every other failure throws for the screen's error state — a 500
 * drawn as an empty board is the failure nobody reports.
 *
 * ## What the phone does not restate
 *
 * The lengths are `GET /forum/rules` for the chosen city, never the contracts'
 * ceilings (P83d); which box replaces the reply form is `forumReplyBox`; the
 * category order is `forumCategoryOptions`. Every body is parsed with the
 * contracts' `.strict()` wire schema before it reaches a screen.
 */

import {
  CATEGORY_KINDS,
  ForumReplyPageSchema,
  ForumReplySchema,
  ForumReplyWriteSchema,
  ForumRulesSchema,
  ForumThreadPageSchema,
  ForumThreadSchema,
  ForumThreadUpdateSchema,
  ForumThreadWriteSchema,
  LocationSchema,
  forumCategoryOptions,
  type CategoryKind,
  type ForumCategoryOption,
  type ForumReply,
  type ForumReplyPage,
  type ForumRules,
  type ForumSort,
  type ForumThread,
  type ForumThreadPage,
  type ForumThreadUpdate,
  type ForumThreadWrite,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, api, apiVoid, query } from './client';
import { categories } from './discovery';

/** Threads per board page — the web's number, so both surfaces page alike. */
export const FORUM_BOARD_PAGE_SIZE = 20;
/** Replies per read — the API's own default. */
export const FORUM_REPLY_PAGE_SIZE = 50;
/**
 * How many supported cities the picker offers: the API's `MAX_PAGE_SIZE`, in
 * its own order. More than that needs a searching picker (PRD §12 q706).
 */
export const FORUM_CITY_PICKER_MAX = 100;

async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) return null;
    throw caught;
  }
}

/* ------------------------------------------------------------------ reads */

/**
 * `GET /forum/rules?cityId=` — what a composer may not set, for this reader
 * and place. `null` when `cityId` names no location. Without a city the flag
 * is asked with no country, so a country-targeted `talk_forum` resolves off —
 * which is true: nobody can post to "no city".
 */
export async function forumRules(cityId?: string): Promise<ForumRules | null> {
  return optional(async () => api({ path: `/forum/rules${query({ cityId })}` }, ForumRulesSchema));
}

export interface ForumBoardQuery {
  readonly cityId?: string | undefined;
  readonly categoryId?: string | undefined;
  /** `undefined` is the operator's `forum.default_sort`, which the API applies. */
  readonly sort?: ForumSort | undefined;
  readonly offset: number;
}

/** `GET /forum/threads` — never `null`: an unknown city or category is an empty board. */
export async function forumBoard(board: ForumBoardQuery): Promise<ForumThreadPage> {
  const page = await optional(async () =>
    api(
      {
        path: `/forum/threads${query({
          limit: FORUM_BOARD_PAGE_SIZE,
          offset: board.offset,
          cityId: board.cityId,
          categoryId: board.categoryId,
          sort: board.sort,
        })}`,
      },
      ForumThreadPageSchema,
    ),
  );
  return page ?? { items: [], total: 0, sort: board.sort ?? 'activity' };
}

/** `GET /forum/threads/:threadId`. */
export async function forumThread(threadId: string): Promise<ForumThread | null> {
  return optional(async () =>
    api({ path: `/forum/threads/${encodeURIComponent(threadId)}` }, ForumThreadSchema),
  );
}

/** `GET /forum/threads/:threadId/replies` — one page, oldest first. */
export async function forumReplies(
  threadId: string,
  offset: number,
  limit: number = FORUM_REPLY_PAGE_SIZE,
): Promise<ForumReplyPage | null> {
  return optional(async () =>
    api(
      {
        path: `/forum/threads/${encodeURIComponent(threadId)}/replies${query({ limit, offset })}`,
      },
      ForumReplyPageSchema,
    ),
  );
}

/**
 * The first `want` replies (at least one page) — what a thread screen that
 * has "shown more" re-reads after a write, so the reply somebody just posted
 * (always the last, replies being oldest first) is on screen without the list
 * jumping back to its first page. Stops early at the thread's `total`.
 *
 * `null` when the thread is gone.
 */
export async function forumRepliesUpTo(
  threadId: string,
  want: number,
): Promise<ForumReplyPage | null> {
  const head = await forumReplies(threadId, 0);
  if (head === null) return null;
  const upTo = Math.min(want, head.total);
  // The rest in parallel: every offset is known once the first page says the total.
  const offsets: number[] = [];
  for (let offset = FORUM_REPLY_PAGE_SIZE; offset < upTo; offset += FORUM_REPLY_PAGE_SIZE) {
    offsets.push(offset);
  }
  const rest = await Promise.all(offsets.map(async (offset) => forumReplies(threadId, offset)));
  if (rest.includes(null)) return null;
  const items = [...head.items, ...rest.flatMap((page) => page?.items ?? [])];
  // A reply posted between the reads shifts a page: keep each once, in order.
  const seen = new Set<string>();
  const unique: ForumReply[] = [];
  for (const reply of items) {
    if (seen.has(reply.id)) continue;
    seen.add(reply.id);
    unique.push(reply);
  }
  return { items: unique, total: rest.at(-1)?.total ?? head.total };
}

/* ----------------------------------------------------------- vocabularies */

/** A city a thread may be filed under, as the picker shows it. */
export interface ForumCity {
  readonly id: string;
  readonly name: string;
}

const CityPageSchema = z.object({ items: z.array(LocationSchema), total: z.int().min(0) });

/**
 * The supported cities (`GET /geo/locations?kind=city&supported=true`) — the
 * forum's city vocabulary is the platform's (q696). An unreachable geo read is
 * a picker with nothing in it, which the screens say, rather than an error
 * over a board that can still be read.
 */
export async function forumCities(): Promise<{
  readonly cities: readonly ForumCity[];
  readonly total: number;
}> {
  try {
    const page = await api(
      {
        path: `/geo/locations${query({ kind: 'city', supported: true, limit: FORUM_CITY_PICKER_MAX })}`,
      },
      CityPageSchema,
    );
    return { cities: page.items.map(({ id, name }) => ({ id, name })), total: page.total };
  } catch {
    return { cities: [], total: 0 };
  }
}

/** One kind's active categories in the picker's order (`forumCategoryOptions`). */
export interface ForumCategoryGroup {
  readonly kind: CategoryKind;
  readonly options: readonly ForumCategoryOption[];
}

/**
 * Every active category, grouped by kind — a thread may be filed under a
 * category **of any kind** (q696). One read (`GET /taxonomy/categories` with no
 * kind answers every active row) rather than the web's four; a kind with no
 * active categories is left out, and a failed read is an empty picker.
 */
export async function forumCategoryGroups(): Promise<readonly ForumCategoryGroup[]> {
  let rows: Awaited<ReturnType<typeof categories>>;
  try {
    rows = await categories();
  } catch {
    return [];
  }
  return CATEGORY_KINDS.map((kind) => ({
    kind,
    options: forumCategoryOptions(
      rows
        .filter((row) => row.kind === kind && row.status === 'active')
        .map(({ id, name, parentId }) => ({ id, name, parentId })),
    ),
  })).filter((group) => group.options.length > 0);
}

/* ----------------------------------------------------------------- writes */

/** `POST /forum/threads`. The body is parsed first, so a bad one never leaves the phone. */
export async function startThread(input: ForumThreadWrite): Promise<ForumThread> {
  const body = ForumThreadWriteSchema.parse(input);
  return api({ method: 'POST', path: '/forum/threads', body }, ForumThreadSchema);
}

/** `PATCH /forum/threads/:threadId` — the title, the body, or both. */
export async function editThread(threadId: string, input: ForumThreadUpdate): Promise<ForumThread> {
  const body = ForumThreadUpdateSchema.parse(input);
  return api(
    { method: 'PATCH', path: `/forum/threads/${encodeURIComponent(threadId)}`, body },
    ForumThreadSchema,
  );
}

/** `DELETE /forum/threads/:threadId` — a tombstone stays while replies hang off it. */
export async function withdrawThread(threadId: string): Promise<void> {
  return apiVoid({ method: 'DELETE', path: `/forum/threads/${encodeURIComponent(threadId)}` });
}

/** `POST /forum/threads/:threadId/replies`. */
export async function replyToThread(threadId: string, text: string): Promise<ForumReply> {
  const body = ForumReplyWriteSchema.parse({ body: text });
  return api(
    { method: 'POST', path: `/forum/threads/${encodeURIComponent(threadId)}/replies`, body },
    ForumReplySchema,
  );
}

/** `PATCH /forum/replies/:replyId`. */
export async function editReply(replyId: string, text: string): Promise<ForumReply> {
  const body = ForumReplyWriteSchema.parse({ body: text });
  return api(
    { method: 'PATCH', path: `/forum/replies/${encodeURIComponent(replyId)}`, body },
    ForumReplySchema,
  );
}

/** `DELETE /forum/replies/:replyId` — flat replies have nothing hanging off them. */
export async function withdrawReply(replyId: string): Promise<void> {
  return apiVoid({ method: 'DELETE', path: `/forum/replies/${encodeURIComponent(replyId)}` });
}

/* -------------------------------------------------------------- reporting */

export type ForumPostKind = 'thread' | 'reply';

/** The web action's bounds, which are the API DTO's. */
const ReportSchema = z
  .object({
    reason: z.string().trim().min(1).max(120),
    note: z.string().trim().min(1).max(2_000).optional(),
  })
  .strict();

/**
 * `POST /forum/{threads|replies}/:id/reports` — filed with Trust & Safety as a
 * `talk_post` case. There is no forum-side queue, and the flag never refuses it.
 */
export async function reportPost(
  kind: ForumPostKind,
  postId: string,
  input: { readonly reason: string; readonly note?: string | undefined },
): Promise<{ readonly caseId: string }> {
  const note = input.note?.trim();
  const body = ReportSchema.parse({
    reason: input.reason,
    ...(note === undefined || note.length === 0 ? {} : { note }),
  });
  return api(
    {
      method: 'POST',
      path: `/forum/${kind === 'thread' ? 'threads' : 'replies'}/${encodeURIComponent(postId)}/reports`,
      body,
    },
    z.object({ caseId: z.uuid() }).loose(),
  );
}

/** A catalogued report reason for `talk_post`. */
export interface ForumReportReason {
  readonly key: string;
  readonly label: string;
  readonly requiresNote: boolean;
}

/**
 * `GET /report-reasons?entityType=talk_post`. **Ships empty**, and then the
 * form files `other` with a required note (`forumReportNoteRequired`). A failed
 * read is the same empty list: the note still gets the report through.
 */
export async function forumReportReasons(): Promise<readonly ForumReportReason[]> {
  try {
    const { items } = await api(
      { path: `/report-reasons${query({ entityType: 'talk_post' })}` },
      z
        .object({
          items: z.array(
            z.looseObject({ key: z.string(), label: z.string(), requiresNote: z.boolean() }),
          ),
        })
        .loose(),
    );
    return items.map(({ key, label, requiresNote }) => ({ key, label, requiresNote }));
  } catch {
    return [];
  }
}
