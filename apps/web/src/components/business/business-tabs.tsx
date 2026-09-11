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
    readonly products: string;
    readonly photos: string;
    readonly reviews: string;
  };
  readonly navLabel: string;
}

export function BusinessTabs({
  basePath,
  labels,
  navLabel,
}: BusinessTabsProps): React.JSX.Element {
  const pathname = usePathname();

  const tabs = [
    { href: basePath, label: labels.overview },
    { href: `${basePath}/products`, label: labels.products },
    { href: `${basePath}/photos`, label: labels.photos },
    { href: `${basePath}/reviews`, label: labels.reviews },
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
