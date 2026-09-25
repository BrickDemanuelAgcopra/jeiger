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

/** A category as the picker draws it: indented under its parent. */
export interface CategoryOption {
  readonly id: string;
  readonly name: string;
  readonly depth: number;
}

/**
 * One kind's categories in tree order — each parent followed by its children,
 * siblings by name — with a depth to indent by.
 *
 * A category whose parent is not in the list (inactive, or another kind) is
 * treated as a root rather than dropped: it is still somewhere a thread can be
 * filed. A cycle cannot loop, because each id is placed once.
 */
export function categoryOptions(
  categories: readonly {
    readonly id: string;
    readonly name: string;
    readonly parentId: string | null;
  }[],
): CategoryOption[] {
  const ids = new Set(categories.map((category) => category.id));
  const children = new Map<string | null, (typeof categories)[number][]>();
  for (const category of categories) {
    const parent =
      category.parentId !== null && ids.has(category.parentId) ? category.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(category);
    children.set(parent, siblings);
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => a.name.localeCompare(b.name));
  }

  const placed = new Set<string>();
  const options: CategoryOption[] = [];
  const visit = (parent: string | null, depth: number): void => {
    for (const category of children.get(parent) ?? []) {
      if (placed.has(category.id)) continue;
      placed.add(category.id);
      options.push({ id: category.id, name: category.name, depth });
      visit(category.id, depth + 1);
    }
  };
  visit(null, 0);
  // Anything a cycle kept from the roots is still offered, flat.
  for (const category of categories) {
    if (!placed.has(category.id)) {
      placed.add(category.id);
      options.push({ id: category.id, name: category.name, depth: 0 });
    }
  }
  return options;
}

/** An `<option>`'s text for a category: indented with non-breaking spaces. */
export function categoryOptionLabel(option: CategoryOption): string {
  return `${'  '.repeat(option.depth)}${option.name}`;
}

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
