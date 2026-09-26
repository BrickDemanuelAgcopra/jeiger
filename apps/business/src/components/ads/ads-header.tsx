/**
 * What every Ads page starts with (P93a): the title, the section's tabs, and
 * the outcome a redirect carried — read from the closed `ADS_OUTCOMES` list,
 * so a URL cannot put words on the page.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import type { GateOutcome } from '@jeiger/contracts';

import { AdsTabs } from '@/components/ads/ads-tabs';
import { PageHeader } from '@/components/panel';
import { adsOutcomeOf } from '@/lib/ads-view';
import { businessPath } from '@/lib/routes';

export async function AdsHeader({
  businessId,
  permissions,
  active,
  done,
}: {
  readonly businessId: string;
  readonly permissions: readonly string[];
  readonly active: string;
  /** The raw `?done=` value; anything outside the closed list shows nothing. */
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('ads');
  const outcome = adsOutcomeOf(done);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AdsTabs businessId={businessId} permissions={permissions} active={active} />
      {outcome === undefined ? null : (
        <output
          className="block text-sm text-success"
          data-testid="ads-done"
          data-outcome={outcome}
        >
          {t(`done.${outcome}`)}
        </output>
      )}
    </div>
  );
}

/**
 * Why nothing new can be started, when `can('ads.campaigns')` refuses.
 *
 * `upgrade` (plan, quota) names what would change it and links to Billing,
 * where plans are chosen; `hide` (flag, geo, mode, role) says only that it is
 * not available — never which switch or which country (the `Gate` rule). The
 * lists below it still render: stopping spend and reading what was spent are
 * never gated.
 */
export async function AdsStartNotice({
  businessId,
  outcome,
}: {
  readonly businessId: string;
  readonly outcome: GateOutcome;
}): Promise<React.JSX.Element | null> {
  if (outcome === 'allow') return null;
  const t = await getTranslations('ads');
  if (outcome === 'hide') {
    return (
      <p className="text-sm text-foreground-muted" data-testid="ads-unavailable">
        {t('unavailable')}
      </p>
    );
  }
  return (
    <p className="text-sm text-foreground-muted" data-testid="ads-upgrade">
      {t('upgrade')}{' '}
      <Link
        href={businessPath(businessId, 'billing') as Route}
        className="text-link underline underline-offset-2"
      >
        {t('upgradeLink')}
      </Link>
    </p>
  );
}
