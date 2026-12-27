/**
 * The home page's catalogue controls (TASK-249 · `HOME-1`, `TAX-1`; feature
 * map §6 "category chips"; owner 2026-11-28).
 *
 * - **`CategoryRail`** — a row of glass chips, one per root with its icon,
 *   "All" first (Airbnb's category bar), and under a chosen root a second row
 *   of its kinds. Links, not state: a filter is an address somebody can share
 *   and the back button undoes, and it works before any script has loaded.
 * - **`CategoryTiles`** — "Browse by category" on the unfiltered page, every
 *   root with its first kinds, the grid Yelp's home page opens with. A photo
 *   of the category sits behind the words, faded into the page's own colour
 *   (TASK-305), so the name reads in light and in dark.
 *
 * Server components: chips and tiles are links and need no browser.
 */

import Image from 'next/image';
import Link from 'next/link';
import { Icon, chipVariants } from '@jeiger/ui';

import { categoryImageOf } from '@/lib/category-images';
import { glassPanel } from '@/lib/glass';
import {
  categoryHref,
  categoryIconOf,
  type CategoryRoot,
  type CategorySelection,
} from '@/lib/product-categories';

/** Kinds a tile names before "and more". */
const TILE_KINDS = 3;

export function CategoryRail({
  tree,
  selection,
  allLabel,
  allOfLabel,
  label,
}: {
  readonly tree: readonly CategoryRoot[];
  readonly selection: CategorySelection | null;
  readonly allLabel: string;
  /** "All Venues & Spaces" for the chosen root's first kind chip. */
  readonly allOfLabel: string;
  readonly label: string;
}): React.JSX.Element | null {
  if (tree.length === 0) return null;
  const root = selection?.root ?? null;

  return (
    <nav aria-label={label} className="flex flex-col gap-3" data-slot="category-rail">
      <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        <li>
          <Link
            href="/"
            aria-current={root === null ? 'page' : undefined}
            className={chipVariants({ selected: root === null })}
          >
            <Icon name="layout-grid" aria-hidden />
            {allLabel}
          </Link>
        </li>
        {tree.map((row) => {
          const current = row.id === root?.id;
          return (
            <li key={row.id}>
              <Link
                href={categoryHref(row)}
                aria-current={current && selection?.child === null ? 'page' : undefined}
                className={chipVariants({ selected: current })}
              >
                <Icon name={categoryIconOf(row.slug)} aria-hidden />
                {row.name}
              </Link>
            </li>
          );
        })}
      </ul>

      {root === null || root.children.length === 0 ? null : (
        <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" data-slot="subcategory-rail">
          <li>
            <Link
              href={categoryHref(root)}
              aria-current={selection?.child === null ? 'page' : undefined}
              className={chipVariants({ size: 'sm', selected: selection?.child === null })}
            >
              {allOfLabel}
            </Link>
          </li>
          {root.children.map((child) => {
            const current = child.id === selection?.child?.id;
            return (
              <li key={child.id}>
                <Link
                  href={categoryHref(root, child)}
                  aria-current={current ? 'page' : undefined}
                  className={chipVariants({ size: 'sm', selected: current })}
                >
                  {child.name}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
}

export function CategoryTiles({
  tree,
  heading,
  moreLabel,
}: {
  readonly tree: readonly CategoryRoot[];
  readonly heading: string;
  /** "+2 more", given the count. */
  readonly moreLabel: (count: number) => string;
}): React.JSX.Element | null {
  if (tree.length === 0) return null;

  return (
    <section aria-labelledby="browse-by-category" className="flex flex-col gap-3">
      <h2 id="browse-by-category" className="type-h3">
        {heading}
      </h2>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {tree.map((root) => {
          const shown = root.children.slice(0, TILE_KINDS);
          const rest = root.children.length - shown.length;
          const photo = categoryImageOf(root.slug);
          return (
            <li
              key={root.id}
              className={glassPanel(
                'group relative isolate flex min-h-60 flex-col justify-end gap-1 p-4',
              )}
            >
              {photo === null ? null : (
                <span
                  aria-hidden
                  data-slot="category-photo"
                  className="absolute inset-0 -z-10 overflow-hidden rounded-[inherit]"
                >
                  <Image
                    src={photo}
                    alt=""
                    fill
                    sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
                    className="object-cover opacity-90 transition-transform duration-(--dur-slow) group-hover:scale-105 motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                  />
                  {/* The page's colour, solid under the words and clear above them. */}
                  <span className="absolute inset-0 bg-linear-to-t from-canvas from-10% via-canvas/75 via-40% to-transparent to-75%" />
                </span>
              )}
              <span
                aria-hidden
                className="mb-auto flex size-10 items-center justify-center rounded-full bg-surface-muted text-lg text-foreground"
              >
                <Icon name={categoryIconOf(root.slug)} />
              </span>
              {/* The stretched link makes the whole tile its root's filter. */}
              <Link
                href={categoryHref(root)}
                className="font-semibold text-inherit after:absolute after:inset-0 after:rounded-[inherit] hover:text-inherit hover:underline"
              >
                {root.name}
              </Link>
              {shown.length === 0 ? null : (
                <p className="text-sm text-foreground-muted">
                  {shown.map((child) => child.name).join(' · ')}
                  {rest > 0 ? ` ${moreLabel(rest)}` : ''}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
