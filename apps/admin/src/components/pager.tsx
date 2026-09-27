/**
 * Previous / next links for an offset-paged list (P95 · TASK-095).
 *
 * The P95 consoles page twelve lists the same way — `limit`/`offset` against a
 * `total` — and the business-posts queue wrote the two links inline. One
 * component, because a pager that keeps every filter but the offset is easy to
 * get wrong twelve times: drop a filter and "Next" silently shows page two of
 * a different list.
 */

import Link from 'next/link';
import type { Route } from 'next';

/** The URL for one page: every filter kept, the offset replaced (and dropped at 0). */
export function pageHref(
  path: string,
  params: Readonly<Record<string, string | undefined>>,
  offset: number,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === 'offset' || value === undefined || value.length === 0) continue;
    search.set(key, value);
  }
  if (offset > 0) search.set('offset', String(offset));
  const text = search.toString();
  return text.length === 0 ? path : `${path}?${text}`;
}

export function Pager({
  path,
  params,
  offset,
  shown,
  total,
  pageSize,
}: {
  readonly path: string;
  readonly params: Readonly<Record<string, string | undefined>>;
  readonly offset: number;
  readonly shown: number;
  readonly total: number;
  readonly pageSize: number;
}): React.JSX.Element | null {
  const previous = offset > 0;
  const next = offset + shown < total;
  if (!previous && !next) return null;
  return (
    <nav aria-label="Pages" className="flex gap-4 pt-3 text-sm">
      {previous ? (
        <Link
          href={pageHref(path, params, Math.max(0, offset - pageSize)) as Route}
          className="text-link underline underline-offset-2"
        >
          Previous page
        </Link>
      ) : null}
      {next ? (
        <Link
          href={pageHref(path, params, offset + pageSize) as Route}
          className="text-link underline underline-offset-2"
        >
          Next page
        </Link>
      ) : null}
    </nav>
  );
}

/** One value of a search parameter. */
export function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
