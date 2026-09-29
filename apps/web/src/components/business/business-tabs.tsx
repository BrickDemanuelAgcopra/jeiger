'use client';

/**
 * The listing's tab strip (feature map §9).
 *
 * A client component for one reason: it needs `usePathname()` to know which tab
 * it is on. Everything else about it is static links — which is the point, as
 * the layout's header explains. It is **not** an ARIA tablist: tabs that change
 * the URL are navigation, and the tab pattern promises arrow-key movement and a
 * tabpanel relationship that a page navigation does not deliver.
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@jeiger/ui';

export interface BusinessTabsProps {
  /** `/biz/:slug`. The overview; the rest are suffixes of it. */
  readonly basePath: string;
  readonly labels: {
    readonly overview: string;
    readonly menu: string;
    readonly products: string;
    readonly photos: string;
    readonly reviews: string;
    readonly posts: string;
    readonly portfolio: string;
    readonly qa: string;
  };
  readonly navLabel: string;
  /**
   * Whether §25's two tabs have anything behind them (P82b).
   *
   * Offered only when they do, and the difference is not cosmetic: a Portfolio
   * tab is empty both for a listing that never wrote one *and* for one whose
   * plan stopped carrying `portfolio`, and neither is worth a tab that leads
   * to nothing. The counts come from the cached loader, so asking costs the
   * page no extra round trip.
   */
  readonly hasPosts: boolean;
  readonly hasPortfolio: boolean;
  /**
   * Whether `business_qa` is on for this reader (P83d).
   *
   * The same rule as the two above, with a flag in place of a count: with Q&A
   * switched off every read answers 503, so an always-present tab would lead
   * to "there is no Q&A section" on every listing of every deployment that has
   * not turned it on — which is the shipped state, flags seeding off.
   */
  readonly hasQa: boolean;
  /**
   * Whether the restaurant publishes a menu or offers an ordering link here
   * (P98c · `RST-3`) — the same rule again: the public reads answer empty for
   * a listing that is not a restaurant, and for every one while the
   * `restaurant` flag is off, so an always-present tab would lead to nothing.
   */
  readonly hasMenu: boolean;
}

export function BusinessTabs({
  basePath,
  labels,
  navLabel,
  hasPosts,
  hasPortfolio,
  hasQa,
  hasMenu,
}: BusinessTabsProps): React.JSX.Element {
  const pathname = usePathname();

  const tabs = [
    { href: basePath, label: labels.overview },
    ...(hasMenu ? [{ href: `${basePath}/menu`, label: labels.menu }] : []),
    { href: `${basePath}/products`, label: labels.products },
    { href: `${basePath}/photos`, label: labels.photos },
    ...(hasPosts ? [{ href: `${basePath}/posts`, label: labels.posts }] : []),
    ...(hasPortfolio ? [{ href: `${basePath}/portfolio`, label: labels.portfolio }] : []),
    { href: `${basePath}/reviews`, label: labels.reviews },
    ...(hasQa ? [{ href: `${basePath}/qa`, label: labels.qa }] : []),
  ];

  return (
    <nav aria-label={navLabel} className="border-b border-border">
      <ul className="flex gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          /*
           * Exact match, not `startsWith`. The overview is a prefix of all
           * three others, so a prefix test would mark it current on every tab —
           * and `aria-current` on two links at once tells a screen-reader user
           * nothing.
           */
          const current = pathname === tab.href;

          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'block border-b-2 px-4 py-2 text-sm whitespace-nowrap',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  current
                    ? 'border-brand text-foreground'
                    : 'border-transparent text-foreground-muted hover:text-foreground',
                )}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
