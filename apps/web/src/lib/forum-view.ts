/**
 * The Talk forum's pure vocabulary on the web (P88e · TASK-088e): the board's
 * URL, the category picker's order, and the names the forms and the actions
 * share. Not `server-only`, so a unit test can hold it to the contracts.
 *
 * ## Filters are URL parameters, and a hand-edited one falls back
 *
 * `?city=&category=&sort=&offset=` — so a filtered board is a link somebody
 * can share, and `?sort=banana` or `?city=not-an-id` renders the unfiltered
 * default instead of reaching the API to be refused (the Q&A tab's rule).
 */

import { FORUM_BOARD_PATH, FORUM_SORTS, IdSchema, type ForumSort } from '@jeiger/contracts';

export interface BoardParams {
  readonly cityId: string | undefined;
  readonly categoryId: string | undefined;
  /** `undefined` means "the operator's `forum.default_sort`", which the API applies. */
  readonly sort: ForumSort | undefined;
  readonly offset: number;
}

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function idOf(value: string | string[] | undefined): string | undefined {
  const candidate = first(value);
  return IdSchema.safeParse(candidate).success ? candidate : undefined;
}

/** An offset: a non-negative integer, anything else is the first page. */
export function offsetOf(value: string | string[] | undefined): number {
  const parsed = Number(first(value));
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function boardParamsOf(query: SearchParams): BoardParams {
  const sort = first(query['sort']);
  return {
    cityId: idOf(query['city']),
    categoryId: idOf(query['category']),
    sort: (FORUM_SORTS as readonly string[]).includes(sort ?? '') ? (sort as ForumSort) : undefined,
    offset: offsetOf(query['offset']),
  };
}

/** The board's link for a set of filters; the empty set is the bare path. */
export function boardHref(params: Partial<BoardParams>): string {
  const query = new URLSearchParams();
  if (params.cityId !== undefined) query.set('city', params.cityId);
  if (params.categoryId !== undefined) query.set('category', params.categoryId);
  if (params.sort !== undefined) query.set('sort', params.sort);
  if (params.offset !== undefined && params.offset > 0) query.set('offset', String(params.offset));
  return query.size === 0 ? FORUM_BOARD_PATH : `${FORUM_BOARD_PATH}?${query.toString()}`;
}

/** The new-thread page, carrying the board's city and category along. */
export function newThreadHref(params: {
  readonly cityId?: string | undefined;
  readonly categoryId?: string | undefined;
}): string {
  const query = new URLSearchParams();
  if (params.cityId !== undefined) query.set('city', params.cityId);
  if (params.categoryId !== undefined) query.set('category', params.categoryId);
  const path = `${FORUM_BOARD_PATH}/new`;
  return query.size === 0 ? path : `${path}?${query.toString()}`;
}

/** The replies page a reply numbered `index` (0-based, oldest first) sits on. */
export function replyPageOffset(index: number, pageSize: number): number {
  return index <= 0 ? 0 : Math.floor(index / pageSize) * pageSize;
}

/*
 * The category picker's order moved to `@jeiger/contracts` at P88g, when the
 * phone became the second surface to draw it: two copies of a tree walk are two
 * chances to offer a different list. Re-exported under the names this app's
 * pages and tests already use.
 */
export {
  forumCategoryOptionLabel as categoryOptionLabel,
  forumCategoryOptions as categoryOptions,
  type ForumCategoryOption as CategoryOption,
} from '@jeiger/contracts';

/**
 * Where a withdrawal lands: the board, with an outcome the page renders.
 * A closed list, so a hand-edited `?done=` renders nothing (P74's rule).
 */
export const FORUM_OUTCOMES = ['withdrawn'] as const;
export type ForumOutcome = (typeof FORUM_OUTCOMES)[number];

export function forumOutcomeOf(value: string | string[] | undefined): ForumOutcome | undefined {
  const candidate = first(value);
  return (FORUM_OUTCOMES as readonly string[]).includes(candidate ?? '')
    ? (candidate as ForumOutcome)
    : undefined;
}
