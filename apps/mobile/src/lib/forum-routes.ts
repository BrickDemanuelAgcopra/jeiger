/**
 * The Talk screens' route parameters (P88g). Pure, and outside `app/` so a
 * route file exports its screen and nothing else.
 *
 * `?city=&category=&sort=` are the web board's parameters (P88e), so a
 * universal link to a filtered web board opens the same board here; a value
 * that is not an id or a known order is ignored — the unfiltered default,
 * never a request the API would refuse.
 */

import { FORUM_BOARD_PATH, FORUM_SORTS, IdSchema, type ForumSort } from '@jeiger/contracts';

type Param = string | string[] | undefined;

export function firstParam(value: Param): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** A route parameter as a filter: an id, or nothing. */
export function idParam(value: Param): string | undefined {
  const candidate = firstParam(value);
  return IdSchema.safeParse(candidate).success ? candidate : undefined;
}

export function sortParam(value: Param): ForumSort | undefined {
  const candidate = firstParam(value);
  return (FORUM_SORTS as readonly string[]).includes(candidate ?? '')
    ? (candidate as ForumSort)
    : undefined;
}

/** The new-thread screen, carrying the board's city and category along. */
export function newThreadRoute(cityId?: string, categoryId?: string): string {
  const query = new URLSearchParams();
  if (cityId !== undefined) query.set('city', cityId);
  if (categoryId !== undefined) query.set('category', categoryId);
  const path = `${FORUM_BOARD_PATH}/new`;
  return query.size === 0 ? path : `${path}?${query.toString()}`;
}

/** Where a withdrawn thread's author lands: the board, saying what happened. */
export const WITHDRAWN_BOARD_ROUTE = `${FORUM_BOARD_PATH}?done=withdrawn`;

/** The sign-in screen, coming back to `path` afterwards (`returnPath` re-validates it). */
export function signInRoute(path: string): string {
  return `/(auth)/login?next=${encodeURIComponent(path)}`;
}
