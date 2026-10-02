'use client';

/**
 * The organization console's sections, drawn from the permissions
 * `/me/organizations` answered for this organization (P101e).
 */

import Link from 'next/link';
import type { Route } from 'next';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { organizationConsolePath, visibleOrganizationNodes } from '@/lib/organization-nav';

export function OrganizationSidebar({
  organizationId,
  permissions,
}: {
  readonly organizationId: string;
  readonly permissions: readonly string[];
}): React.JSX.Element {
  const pathname = usePathname();
  const t = useTranslations();
  const root = organizationConsolePath(organizationId);

  return (
    <nav
      aria-label={t('organizations.nav.label')}
      className="flex h-full flex-col gap-0.5 overflow-y-auto p-3"
    >
      {visibleOrganizationNodes(permissions).map((node) => {
        const href = organizationConsolePath(organizationId, node.segment);
        const current =
          href === root ? pathname === root : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={node.segment}
            href={href as Route}
            prefetch={false}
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
