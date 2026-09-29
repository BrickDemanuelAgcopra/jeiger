/**
 * The Menus section's own link row (P98b · `RST-3`) — the Reservations tabs'
 * shape and reasoning (P81b): a server-rendered `<nav>` of links, because
 * these are three routes and not three panels of one page. The catalogue is
 * `lib/menus.ts`, and a test sweeps it against the routes that exist.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { cn } from '@jeiger/ui';

import { MENU_TABS, menuPath } from '@/lib/menus';

export async function MenuTabs({
  businessId,
  active,
}: {
  readonly businessId: string;
  /** The tab's `segment` — `''` for the menus. */
  readonly active: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();

  return (
    <nav aria-label={t('menus.tabs.label')} data-testid="menu-tabs">
      <ul className="flex flex-wrap gap-1 border-b border-border">
        {MENU_TABS.map((tab) => {
          const current = tab.segment === active;
          return (
            <li key={tab.segment}>
              <Link
                href={menuPath(businessId, tab.segment) as Route}
                aria-current={current ? 'page' : undefined}
                data-testid={`menu-tab-${tab.segment === '' ? 'menus' : tab.segment}`}
                className={cn(
                  'inline-block border-b-2 px-3 py-2 text-sm',
                  current
                    ? 'border-primary font-medium text-foreground'
                    : 'border-transparent text-foreground-muted hover:text-foreground',
                )}
              >
                {t(tab.messageKey)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
