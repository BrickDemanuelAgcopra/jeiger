/**
 * What every Certified Partner page starts with (TASK-106g): the title, the
 * section's link row, and the outcome a redirect carried — read from the
 * closed `CERTIFIED_OUTCOMES` list, so a URL cannot put words on the page.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { cn } from '@jeiger/ui';

import { PageHeader } from '@/components/panel';
import { certifiedTabPath, visibleCertifiedTabs } from '@/lib/certified-nav';
import { certifiedOutcomeOf } from '@/lib/certified-view';

export async function CertifiedHeader({
  businessId,
  permissions,
  active,
  done,
}: {
  readonly businessId: string;
  readonly permissions: readonly string[];
  /** The tab's `segment` — `''` for the programs. */
  readonly active: string;
  /** The raw `?done=` value; anything outside the closed list shows nothing. */
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();
  const outcome = certifiedOutcomeOf(done);
  const tabs = visibleCertifiedTabs(permissions);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('certified.title')} description={t('certified.subtitle')} />
      <nav aria-label={t('certified.tabs.label')} data-testid="certified-tabs">
        <ul className="flex flex-wrap gap-1 border-b border-border">
          {tabs.map((tab) => {
            const current = tab.segment === active;
            return (
              <li key={tab.segment}>
                <Link
                  href={certifiedTabPath(businessId, tab.segment) as Route}
                  aria-current={current ? 'page' : undefined}
                  prefetch={false}
                  data-testid={`certified-tab-${tab.segment === '' ? 'programs' : tab.segment}`}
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
          data-testid="certified-done"
          data-outcome={outcome}
        >
          {t(`certified.done.${outcome}`)}
        </output>
      )}
    </div>
  );
}
