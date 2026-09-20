/**
 * The Reservations section's own link row (P81b · `RST-1`).
 *
 * A plain server-rendered `<nav>` of `<Link>`s, not `@jeiger/ui`'s `Tabs`.
 * Radix's tabs are a client primitive and would put a `'use client'` boundary
 * around the top of every page in a section whose pages are otherwise entirely
 * server-rendered — for a control that is seven links. They are also *tabs* in
 * the ARIA sense, which promises that the panel changes without a navigation;
 * these are seven routes, so a link is the honest element and the browser's
 * back button works.
 *
 * `active` is passed by each page rather than read from the path, because
 * reading the path means `usePathname` and that is the client boundary again.
 * The catalogue is `lib/reservation-nav.ts`, and a test sweeps it against the
 * routes that actually exist.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { cn } from '@jeiger/ui';

import { RESERVATION_TABS, reservationTabPath } from '@/lib/reservation-nav';

export async function ReservationTabs({
  businessId,
  active,
}: {
  readonly businessId: string;
  /** The tab's `segment` — `''` for the book. */
  readonly active: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();

  return (
    <nav aria-label={t('reservations.tabs.label')} data-testid="reservation-tabs">
      <ul className="flex flex-wrap gap-1 border-b border-border">
        {RESERVATION_TABS.map((tab) => {
          const current = tab.segment === active;
          return (
            <li key={tab.segment}>
              <Link
                href={reservationTabPath(businessId, tab.segment) as Route}
                aria-current={current ? 'page' : undefined}
                data-testid={`reservation-tab-${tab.segment === '' ? 'book' : tab.segment}`}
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
