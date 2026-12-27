'use client';

/**
 * The dashboard's navigation.
 *
 * ## Every link is drawn on a permission, at this listing
 *
 * `visibleNodes` filters `NAV_NODES` by `MyBusiness.permissions` — the
 * per-listing list `GET /me/businesses` resolves — so P33's second acceptance
 * criterion is true by construction: a Billing Only member holds
 * `permission.billing.manage` and nothing else, so Billing is the only section
 * drawn. **No code here names a role**, which is the same rule CLAUDE.md states
 * for plans.
 *
 * Hiding a link is presentation, not authorisation. The Server Action behind
 * every screen re-reads the membership, and the API re-asks
 * `RbacService.can(userId, permission, businessId)` on the call after that.
 *
 * ## A section a later task builds is still listed
 *
 * With the task on it, the way `apps/admin` does. A business owner who cannot
 * find Ads needs to know it is coming rather than to conclude the dashboard is
 * broken — and "TASK-093" is something they can be told, while "coming soon" is
 * the same sentence for every unbuilt node.
 */

import Link from 'next/link';
import type { CategoryEligibilityKey } from '@jeiger/contracts';
import { cn, sidebarLinkVariants } from '@jeiger/ui';
import type { Route } from 'next';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { useCloseMobileNav } from '@/components/shell/mobile-nav';
import { visibleNodes, type NavNode } from '@/lib/nav';

/** TASK-242: a stable empty list, so the default is not a new array each render. */
const NONE_REFUSED: readonly CategoryEligibilityKey[] = [];

export function Sidebar({
  businessId,
  permissions,
  refused = NONE_REFUSED,
}: {
  readonly businessId: string;
  /** Resolved **at this listing** — never the flattened platform-wide list. */
  readonly permissions: readonly string[];
  /** TASK-242: the `TAX-4` keys this listing's categories are not eligible for. */
  readonly refused?: readonly CategoryEligibilityKey[];
}): React.JSX.Element {
  const pathname = usePathname();
  const t = useTranslations();
  const root = `/b/${encodeURIComponent(businessId)}`;

  return (
    <nav
      aria-label={t('nav.sections')}
      className="flex h-full flex-col gap-0.5 overflow-y-auto p-3"
    >
      {visibleNodes(permissions, refused).map((node) => {
        const href = node.segment.length === 0 ? root : `${root}/${node.segment}`;
        return (
          <NavLink
            key={node.segment}
            node={node}
            href={href}
            label={t(node.messageKey)}
            current={isCurrent(pathname, href, root)}
          />
        );
      })}
    </nav>
  );
}

function NavLink({
  node,
  href,
  label,
  current,
}: {
  readonly node: NavNode;
  readonly href: string;
  readonly label: string;
  readonly current: boolean;
}): React.JSX.Element {
  const close = useCloseMobileNav();
  return (
    <Link
      href={href as Route}
      onClick={close}
      aria-current={current ? 'page' : undefined}
      title={node.built ? undefined : `Built by ${node.task}`}
      className={cn(sidebarLinkVariants({ current }), !node.built && 'opacity-60')}
    >
      <span className="truncate">{label}</span>
      {node.built ? null : (
        <span className="shrink-0 font-mono text-[0.65rem] text-foreground-subtle">
          {node.task.replace('TASK-', 'T')}
        </span>
      )}
    </Link>
  );
}

/**
 * The overview matches only itself; every other section matches its subtree, so
 * `/b/x/products/new` keeps Products highlighted.
 */
function isCurrent(pathname: string, href: string, root: string): boolean {
  if (href === root) return pathname === root;
  return pathname === href || pathname.startsWith(`${href}/`);
}
