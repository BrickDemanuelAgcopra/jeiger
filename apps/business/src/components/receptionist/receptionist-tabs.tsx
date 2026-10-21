/**
 * The AI Receptionist section's own link row (P99c · `AIP-1`) — the Reservations tabs'
 * shape and reasoning (P81b): a server-rendered `<nav>` of links, because
 * these are three routes and not three panels of one page. The catalogue is
 * `lib/receptionist.ts`, and a test sweeps it against the routes that exist.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { chipVariants } from '@jeiger/ui';

import { RECEPTIONIST_TABS, receptionistPath } from '@/lib/receptionist';

export async function ReceptionistTabs({
  businessId,
  active,
}: {
  readonly businessId: string;
  /** The tab's `segment` — `''` for the settings. */
  readonly active: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();

  return (
    <nav aria-label={t('receptionist.tabs.label')} data-testid="receptionist-tabs">
      <ul className="flex flex-wrap gap-2">
        {RECEPTIONIST_TABS.map((tab) => {
          const current = tab.segment === active;
          return (
            <li key={tab.segment}>
              <Link
                href={receptionistPath(businessId, tab.segment) as Route}
                prefetch={false}
                aria-current={current ? 'page' : undefined}
                data-testid={`receptionist-tab-${tab.segment === '' ? 'settings' : tab.segment}`}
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
