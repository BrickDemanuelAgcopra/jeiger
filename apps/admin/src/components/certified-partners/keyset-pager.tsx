/**
 * First page / Next page over a keyset list (`after` → `nextAfter`), every
 * filter kept. A keyset API has no "previous" (the P100g rule), so the way
 * back is the first page.
 */

import Link from 'next/link';
import type { Route } from 'next';

import { listHref } from '@/lib/certified-partner-consoles';

export function KeysetPager({
  path,
  filter,
  after,
  nextAfter,
  cursorName = 'after',
  label = 'Pages',
}: {
  readonly path: string;
  /** Every filter but the cursor. */
  readonly filter: Readonly<Record<string, string | undefined>>;
  readonly after: string | undefined;
  readonly nextAfter: string | null;
  /**
   * The query parameter the cursor rides in — `after` unless the page holds
   * two lists, each paging on its own (P106m: a licence's releases and its
   * download log).
   */
  readonly cursorName?: string;
  /** The navigation's name — distinct per list when a page holds two. */
  readonly label?: string;
}): React.JSX.Element | null {
  if (after === undefined && nextAfter === null) return null;
  return (
    <nav aria-label={label} className="flex gap-4 pt-3 text-sm">
      {after === undefined ? null : (
        <Link
          className="text-link underline underline-offset-2"
          href={listHref(path, filter) as Route}
        >
          First page
        </Link>
      )}
      {nextAfter === null ? null : (
        <Link
          className="text-link underline underline-offset-2"
          href={listHref(path, { ...filter, [cursorName]: nextAfter }) as Route}
        >
          Next page
        </Link>
      )}
    </nav>
  );
}
