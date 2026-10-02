/**
 * What every advertising page of the organization console starts with (P101i
 * · `ADS-3`): the title, the section's link row (each tab drawn for the key
 * its routes ask at the organization), and the outcome a redirect carried —
 * read from the closed `ADS_OUTCOMES` list the listing's ads pages share, so a
 * URL cannot put words on the page. Also the sentence for a `can()` step that
 * refuses starting something.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { cn } from '@jeiger/ui';

import { PageHeader } from '@/components/panel';
import { adsConsolePath, organizationAds } from '@/lib/ads-owner';
import { adsOutcomeOf } from '@/lib/ads-view';
import type { CapabilityStep } from '@/lib/organization-capability';
import { visibleOrganizationAdsTabs } from '@/lib/organization-ads';

export async function OrganizationAdsHeader({
  organizationId,
  permissions,
  active,
  done,
}: {
  readonly organizationId: string;
  readonly permissions: readonly string[];
  /** The tab's segment — `''` for the campaigns. */
  readonly active: string;
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();
  const outcome = adsOutcomeOf(done);
  const owner = organizationAds(organizationId);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('organizations.ads.title')}
        description={t('organizations.ads.subtitle')}
      />
      <nav aria-label={t('organizations.ads.tabs.label')} data-testid="organization-ads-tabs">
        <ul className="flex flex-wrap gap-1 border-b border-border">
          {visibleOrganizationAdsTabs(permissions).map((tab) => {
            const current = tab.segment === active;
            return (
              <li key={tab.segment}>
                <Link
                  href={adsConsolePath(owner, tab.segment) as Route}
                  aria-current={current ? 'page' : undefined}
                  prefetch={false}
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
          data-testid="ads-done"
          data-outcome={outcome}
        >
          {t(`ads.done.${outcome}`)}
        </output>
      )}
    </div>
  );
}

/** Why starting something is refused here, by the step; nothing when it is allowed. */
export async function OrganizationAdsStep({
  step,
}: {
  readonly step: CapabilityStep;
}): Promise<React.JSX.Element | null> {
  if (step === 'open') return null;
  const t = await getTranslations('organizations.ads.steps');
  return (
    <p
      className="text-sm text-foreground-muted"
      data-testid="organization-ads-step"
      data-step={step}
    >
      {t(step)}
    </p>
  );
}
