'use client';

/**
 * The Pro Network console's sidebar — `lib/network-nav.ts` drawn for one
 * network, with the permissions `GET /me/networks` resolved **at it**. A client
 * component because `aria-current` needs the pathname (the group sidebar's
 * reason).
 */

import Link from 'next/link';
import { sidebarLinkVariants } from '@jeiger/ui';
import type { Route } from 'next';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { useCloseMobileNav } from '@/components/shell/mobile-nav';
import { networkConsolePath, visibleNetworkNodes } from '@/lib/network-nav';

export function NetworkSidebar({
  networkId,
  permissions,
}: {
  readonly networkId: string;
  readonly permissions: readonly string[];
}): React.JSX.Element {
  const pathname = usePathname();
  const close = useCloseMobileNav();
  const t = useTranslations();
  const root = networkConsolePath(networkId);

  return (
    <nav
      aria-label={t('networks.nav.label')}
      className="flex h-full flex-col gap-0.5 overflow-y-auto p-3"
    >
      {visibleNetworkNodes(permissions).map((node) => {
        const href = networkConsolePath(networkId, node.segment);
        const current =
          href === root ? pathname === root : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={node.segment}
            href={href as Route}
            prefetch={false}
            onClick={close}
            aria-current={current ? 'page' : undefined}
            className={sidebarLinkVariants({ current })}
          >
            {t(node.messageKey)}
          </Link>
        );
      })}
    </nav>
  );
}
