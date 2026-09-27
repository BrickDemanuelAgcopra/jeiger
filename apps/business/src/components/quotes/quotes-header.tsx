/**
 * What every Quotes page starts with (P93b): the title, the section's link
 * row, and the outcome a redirect carried — read from the closed
 * `QUOTES_OUTCOMES` list, so a URL cannot put words on the page.
 *
 * The link row is a server-rendered `<nav>` of links (the Ads and Reservations
 * arrangement), since these are routes rather than ARIA tabs.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { cn } from '@jeiger/ui';

import { PageHeader } from '@/components/panel';
import { quotesTabPath, visibleQuotesTabs } from '@/lib/quotes-nav';
import { quotesOutcomeOf } from '@/lib/quotes-view';

export async function QuotesHeader({
  businessId,
  permissions,
  active,
  done,
}: {
  readonly businessId: string;
  readonly permissions: readonly string[];
  /** The tab's `segment` — `''` for the leads. */
  readonly active: string;
  /** The raw `?done=` value; anything outside the closed list shows nothing. */
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();
  const outcome = quotesOutcomeOf(done);
  const tabs = visibleQuotesTabs(permissions);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('quotes.title')} description={t('quotes.subtitle')} />
      <nav aria-label={t('quotes.tabs.label')} data-testid="quotes-tabs">
        <ul className="flex flex-wrap gap-1 border-b border-border">
          {tabs.map((tab) => {
            const current = tab.segment === active;
            return (
              <li key={tab.segment}>
                <Link
                  href={quotesTabPath(businessId, tab.segment) as Route}
                  aria-current={current ? 'page' : undefined}
                  data-testid={`quotes-tab-${tab.segment === '' ? 'leads' : tab.segment}`}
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
      {outcome === undefined ? null : (
        <output
          className="block text-sm text-success"
          data-testid="quotes-done"
          data-outcome={outcome}
        >
          {t(`quotes.done.${outcome}`)}
        </output>
      )}
    </div>
  );
}
