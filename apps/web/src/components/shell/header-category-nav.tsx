/**
 * The header's primary sections: Home and the product catalogue (TASK-249 ·
 * `HOME-1`, `TAX-1`; owner 2026-11-28 — "this system is all about products,
 * goods and services; event creation and dating are added features").
 *
 * Events, Groups, Talk and Dating moved to the footer (`SiteFooter`'s
 * Explore row), so none of them became unreachable.
 *
 * ## Three widths, one tree
 *
 * - **`lg` and up** — Home, a menu per featured root (Venues & Spaces,
 *   Sports & Courts) listing its kinds, and **All categories**: every root in
 *   columns with its kinds, Yelp's "More" panel. Each menu opens with "All
 *   <root>" first, because a root's own name in a panel heading is easy to
 *   miss as a link (Baymard, mobile navigation).
 * - **`md` to `lg`** — Home and **Categories** alone: the bar shares its one
 *   row with the search field, and three menus do not fit beside it.
 * - **below `md`** — the nav is the header's second row and scrolls sideways
 *   (`APP_HEADER_NAV_LIST_CLASS`), which would clip a dropdown, so it is plain
 *   links to each root; the home page's chips carry the kinds.
 *
 * A category the taxonomy cannot answer (an outage, a fresh install) leaves
 * Home alone rather than an error.
 */

import Link from 'next/link';
import { APP_HEADER_NAV_LIST_CLASS, Icon, appHeaderLinkClass } from '@jeiger/ui';

import {
  categoryHref,
  categoryIconOf,
  featuredRoots,
  type CategoryRoot,
} from '@/lib/product-categories';
import { HeaderCategoryMenu } from './header-category-menu';
import { HeaderNavLink } from './header-nav-link';

const PANEL_LINK =
  'block rounded-sm px-3 py-2 type-body-sm text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export interface HeaderCategoryNavLabels {
  readonly home: string;
  readonly categories: string;
  readonly allCategories: string;
  readonly everything: string;
  /** "All Venues & Spaces". */
  readonly allOf: (category: string) => string;
}

/**
 * Synchronous on purpose: `ConsumerHeader` reads the tree beside its other
 * reads (`productCategories`, cached) and hands it here, so the header stays
 * one async component.
 */
export function HeaderCategoryNav({
  tree,
  t,
}: {
  readonly tree: readonly CategoryRoot[];
  readonly t: HeaderCategoryNavLabels;
}): React.JSX.Element {
  const featured = featuredRoots(tree);

  return (
    // One list, each item showing itself at its widths: below `md` it scrolls
    // sideways (plain root links only, nothing a scroll could clip); from `md`
    // it is visible overflow and the menus take over.
    <ul className={APP_HEADER_NAV_LIST_CLASS} data-slot="category-nav">
      <li>
        <HeaderNavLink href="/">{t.home}</HeaderNavLink>
      </li>
      {tree.map((root) => (
        <li key={`link-${root.id}`} className="md:hidden">
          <Link href={categoryHref(root)} className={appHeaderLinkClass(false)}>
            {root.name}
          </Link>
        </li>
      ))}
      {featured.map((root) => (
        <li key={`menu-${root.id}`} className="hidden lg:block">
          <HeaderCategoryMenu
            label={root.name}
            icon={categoryIconOf(root.slug)}
            testId={`category-menu-${root.slug}`}
          >
            <RootLinks root={root} allLabel={t.allOf(root.name)} />
          </HeaderCategoryMenu>
        </li>
      ))}
      {tree.length === 0 ? null : (
        <>
          <li className="hidden md:block lg:hidden">
            <HeaderCategoryMenu label={t.categories} wide testId="category-menu-all-md">
              <AllCategories tree={tree} everythingLabel={t.everything} />
            </HeaderCategoryMenu>
          </li>
          <li className="hidden lg:block">
            <HeaderCategoryMenu label={t.allCategories} wide testId="category-menu-all">
              <AllCategories tree={tree} everythingLabel={t.everything} />
            </HeaderCategoryMenu>
          </li>
        </>
      )}
    </ul>
  );
}

function RootLinks({
  root,
  allLabel,
}: {
  readonly root: CategoryRoot;
  readonly allLabel: string;
}): React.JSX.Element {
  return (
    <ul className="flex flex-col">
      <li>
        <Link href={categoryHref(root)} className={`${PANEL_LINK} font-semibold`}>
          {allLabel}
        </Link>
      </li>
      {root.children.map((child) => (
        <li key={child.id}>
          <Link href={categoryHref(root, child)} className={PANEL_LINK}>
            {child.name}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function AllCategories({
  tree,
  everythingLabel,
}: {
  readonly tree: readonly CategoryRoot[];
  readonly everythingLabel: string;
}): React.JSX.Element {
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-4">
      {tree.map((root) => (
        <li key={root.id} className="flex flex-col gap-1">
          <Link
            href={categoryHref(root)}
            className="flex items-center gap-2 rounded-sm px-3 py-1.5 type-body-sm font-semibold text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon name={categoryIconOf(root.slug)} aria-hidden />
            {root.name}
          </Link>
          <ul className="flex flex-col">
            {root.children.map((child) => (
              <li key={child.id}>
                <Link
                  href={categoryHref(root, child)}
                  className="block rounded-sm px-3 py-1 type-body-sm text-foreground-muted hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {child.name}
                </Link>
              </li>
            ))}
          </ul>
        </li>
      ))}
      <li className="col-span-full border-t border-border pt-2">
        <Link href="/" className={PANEL_LINK}>
          {everythingLabel}
        </Link>
      </li>
    </ul>
  );
}
