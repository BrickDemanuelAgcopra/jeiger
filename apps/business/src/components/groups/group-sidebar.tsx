'use client';

/**
 * The organizer console's sidebar — `lib/group-nav.ts` drawn for one group.
 *
 * The same shape as the listing sidebar, and for the same reason a client
 * component: `aria-current` needs the pathname. Which nodes appear is decided by
 * the permissions `GET /me/groups` resolved **at this group**.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { groupConsolePath, visibleGroupNodes } from '@/lib/group-nav';

export function GroupSidebar({
  groupId,
  permissions,
}: {
  readonly groupId: string;
  readonly permissions: readonly string[];
}): React.JSX.Element {
  const pathname = usePathname();
  const t = useTranslations();
  const root = groupConsolePath(groupId);

  return (
    <nav
      aria-label={t('groups.nav.label')}
      className="flex h-full flex-col gap-0.5 overflow-y-auto p-3"
    >
      {visibleGroupNodes(permissions).map((node) => {
        const href = groupConsolePath(groupId, node.segment);
        const current =
          href === root ? pathname === root : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={node.segment}
            href={href as Route}
            aria-current={current ? 'page' : undefined}
            className={[
              'rounded-md px-2 py-1.5 text-sm',
              current
                ? 'bg-surface-muted font-medium text-foreground'
                : 'text-foreground-muted hover:bg-surface-muted',
            ].join(' ')}
          >
            {t(node.messageKey)}
          </Link>
        );
      })}
    </nav>
  );
}
