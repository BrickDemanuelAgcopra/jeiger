/**
 * What every Developer page starts with (P93c): the title, the section's link
 * row, and the outcome a redirect carried — read from the closed
 * `DEVELOPER_OUTCOMES` list, so a URL cannot put words on the page.
 *
 * The link row is a server-rendered `<nav>` of links (the Ads and Quotes
 * arrangement), since these are routes rather than ARIA tabs.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { cn } from '@jeiger/ui';

import { PageHeader } from '@/components/panel';
import { developerTabPath, visibleDeveloperTabs, type DeveloperOwner } from '@/lib/developer-nav';
import { developerOutcomeOf } from '@/lib/developer-view';

export async function DeveloperHeader({
  owner,
  permissions,
  active,
  done,
}: {
  readonly owner: DeveloperOwner;
  /** What the viewer holds **at the owner** — a membership's, or a network role's. */
  readonly permissions: readonly string[];
  /** The tab's `segment` — `''` for the applications. */
  readonly active: string;
  /** The raw `?done=` value; anything outside the closed list shows nothing. */
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();
  const outcome = developerOutcomeOf(done);
  const tabs = visibleDeveloperTabs(owner.type, permissions);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('developer.title')}
        description={t(
          owner.type === 'network' ? 'developer.networkSubtitle' : 'developer.subtitle',
        )}
      />
      <nav aria-label={t('developer.tabs.label')} data-testid="developer-tabs">
        <ul className="flex flex-wrap gap-1 border-b border-border">
          {tabs.map((tab) => {
            const current = tab.segment === active;
            return (
              <li key={tab.segment}>
                <Link
                  href={developerTabPath(owner, tab.segment) as Route}
                  aria-current={current ? 'page' : undefined}
                  data-testid={`developer-tab-${tab.segment === '' ? 'applications' : tab.segment}`}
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
          data-testid="developer-done"
          data-outcome={outcome}
        >
          {t(`developer.done.${outcome}`)}
        </output>
      )}
    </div>
  );
}
