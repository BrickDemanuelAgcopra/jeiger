/**
 * The Ads section's own link row (P93a) — the Reservations arrangement: a
 * server-rendered `<nav>` of links, since these are routes and not ARIA tabs.
 *
 * Only the tabs this membership may open are drawn (`visibleAdsTabs`): a
 * Marketing member sees Billing for who pays (not the card controls), a
 * Billing Only member sees only Billing. A tab reached anyway by URL answers with the permission it
 * needs; this row is presentation.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { cn } from '@jeiger/ui';

import { adsTabPath, visibleAdsTabs } from '@/lib/ads-nav';

export async function AdsTabs({
  businessId,
  permissions,
  active,
}: {
  readonly businessId: string;
  readonly permissions: readonly string[];
  /** The tab's `segment` — `''` for the campaigns. */
  readonly active: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();
  const tabs = visibleAdsTabs(permissions);

  return (
    <nav aria-label={t('ads.tabs.label')} data-testid="ads-tabs">
      <ul className="flex flex-wrap gap-1 border-b border-border">
        {tabs.map((tab) => {
          const current = tab.segment === active;
          return (
            <li key={tab.segment}>
              <Link
                href={adsTabPath(businessId, tab.segment) as Route}
                aria-current={current ? 'page' : undefined}
                data-testid={`ads-tab-${tab.segment === '' ? 'campaigns' : tab.segment}`}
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
