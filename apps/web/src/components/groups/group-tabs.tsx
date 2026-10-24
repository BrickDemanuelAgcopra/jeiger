'use client';

/**
 * The group page's tabs — About, Events, Members, Discussions.
 *
 * A client component for one reason: `aria-current` needs the pathname, and a
 * layout does not re-render between its own children. The same shape as
 * `BusinessTabs`, with one difference: a discussion thread lives *under*
 * Discussions, so every tab but About is current for its whole subtree.
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { chipVariants } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { GROUP_TABS, groupTabHref, type GroupTab } from '@/lib/group-view';

export function GroupTabs({
  slug,
  labels,
  navLabel,
}: {
  readonly slug: string;
  readonly labels: Readonly<Record<GroupTab, string>>;
  readonly navLabel: string;
}): React.JSX.Element {
  const pathname = usePathname();

  return (
    <nav aria-label={navLabel}>
      {/* The kit's glass chips (TASK-117u4); `p-1` keeps the focus ring inside the scroller. */}
      <ul className="flex gap-2 overflow-x-auto p-1">
        {GROUP_TABS.map((tab) => {
          const href = groupTabHref(slug, tab);
          const current =
            tab === 'about'
              ? pathname === href
              : pathname === href || pathname.startsWith(`${href}/`);

          return (
            <li key={tab}>
              <Link
                href={href}
                aria-current={current ? 'page' : undefined}
                className={chipVariants({ selected: current })}
              >
                {labels[tab]}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * "The organizers keep this to members."
 *
 * Rendered in place of a section `hiddenForViewer` names. An `<output>` so it
 * is announced like any other status, and never an empty list, which would
 * claim the section has nothing in it.
 */
export function HiddenSection({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <output className={glassPanel('block px-4 py-6 text-sm text-foreground-muted')}>
      {children}
    </output>
  );
}
