/**
 * What every data-feed page of the organization console starts with (P101h ·
 * `ADS-3`, `INT-1`; feature map §27 row 1 "data feeds"): the title, what a feed
 * is, and the outcome a redirect carried — read from the closed
 * `DEVELOPER_OUTCOMES` list the listing's webhook pages share, so a URL cannot
 * put words on the page.
 */

import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/panel';
import { developerOutcomeOf } from '@/lib/developer-view';

export async function OrganizationFeedsHeader({
  done,
}: {
  /** The raw `?done=` value; anything outside the closed list shows nothing. */
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const t = await getTranslations();
  const outcome = developerOutcomeOf(done);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('organizations.feeds.title')}
        description={t('organizations.feeds.subtitle')}
      />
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
