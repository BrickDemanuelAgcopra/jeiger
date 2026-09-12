'use client';

/**
 * The location switcher — feature map §27's multi-location row, the part a
 * Phase-1 dashboard needs.
 *
 * ## It navigates, it does not set state
 *
 * Every screen lives under `/b/:businessId/…`, so switching location is a
 * navigation and nothing else: no cookie, no context, no "current business"
 * that two tabs can disagree about. The section is preserved across the switch
 * — somebody looking at Products at one branch wants Products at the next —
 * which falls out of replacing one segment of the path rather than sending them
 * home.
 *
 * ## A `<select>`, on purpose
 *
 * A chain can have dozens of listings and the native control is the one that
 * handles that on a phone, is searchable by typing in every browser, and is
 * announced correctly with no ARIA. A custom combobox here would be work spent
 * making something worse.
 *
 * The `<label>` is visually hidden rather than absent: a screen reader user
 * arriving at a bare `<select>` in a header has no way to know what it changes.
 */

import { usePathname, useRouter } from 'next/navigation';
import type { Route } from 'next';
import { useId } from 'react';

import { placeLabel, type Membership } from '@/lib/membership';

export function LocationSwitcher({
  memberships,
  currentId,
  label,
}: {
  readonly memberships: readonly Membership[];
  readonly currentId: string;
  readonly label: string;
}): React.JSX.Element | null {
  const router = useRouter();
  const pathname = usePathname();
  const id = useId();

  // One listing is not a choice, and a `<select>` with one option is a control
  // that looks interactive and is not.
  if (memberships.length < 2) return null;

  return (
    <div className="flex min-w-0 items-center gap-2">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <select
        id={id}
        value={currentId}
        onChange={(event) => {
          router.push(
            `/b/${encodeURIComponent(event.target.value)}${sectionOf(pathname)}` as Route,
          );
        }}
        className="min-w-0 max-w-[18rem] truncate rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-foreground"
      >
        {memberships.map((entry) => {
          const place = placeLabel(entry);
          return (
            <option key={entry.id} value={entry.id}>
              {place.length === 0 ? entry.name : `${entry.name} — ${place}`}
            </option>
          );
        })}
      </select>
    </div>
  );
}

/**
 * The part of the path after `/b/:businessId`, or an empty string.
 *
 * Read from the live pathname rather than passed in, because the layout that
 * renders this is above the page and does not know which screen is showing —
 * and a switcher that always landed on the overview would make somebody
 * comparing two branches' product lists click twice for every comparison.
 *
 * A detail path is deliberately *not* preserved: `/b/a/products/PRODUCT_ID` at
 * another branch names a product that listing does not have, and landing on a
 * 404 is worse than landing on the list. Only the first segment travels.
 */
function sectionOf(pathname: string): string {
  const segments = pathname.split('/').filter((part) => part.length > 0);
  // ['b', ':businessId', section, ...rest]
  const section = segments[2];
  return section === undefined ? '' : `/${section}`;
}
