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
import { chipVariants } from '@jeiger/ui';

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
      <ul className="flex flex-wrap gap-2">
        {tabs.map((tab) => {
          const current = tab.segment === active;
          return (
            <li key={tab.segment}>
              <Link
                href={adsTabPath(businessId, tab.segment) as Route}
                aria-current={current ? 'page' : undefined}
                data-testid={`ads-tab-${tab.segment === '' ? 'campaigns' : tab.segment}`}
                className={chipVariants({ size: 'sm', selected: current })}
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
