/**
 * Request a Quote settings (P93b · feature map §21 rows 2 and 5): take quote
 * requests, browse Nearby Jobs, choose how appointments are booked — and the
 * Pause that always works.
 *
 * A business that never saved settings takes nothing (`DEFAULT_SERVICE_SETTINGS`,
 * which the API answers with `updatedAt: null`); the page says so, because a
 * listing nobody switched on receives no leads and its owner should not have to
 * guess why.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { QuotesHeader } from '@/components/quotes/quotes-header';
import { ServiceSettingsForm } from '@/components/quotes/settings-form';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { QUOTES_PERMISSION } from '@/lib/quotes-nav';
import { businessDetail } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import { serviceSettings } from '@/lib/server/quotes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('quotes');
  return { title: t('settings.heading') };
}

export default async function QuotesSettingsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, QUOTES_PERMISSION)) return <PermissionRequired permission={QUOTES_PERMISSION} />;

  const [t, read, detail] = await Promise.all([
    getTranslations('quotes'),
    serviceSettings(businessId),
    businessDetail(businessId),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <QuotesHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="settings"
        done={query['done']}
      />
      <Panel title={t('settings.heading')} description={t('settings.hint')}>
        {read.ok ? (
          <div className="flex flex-col gap-4">
            {read.data.updatedAt === null ? (
              <p className="text-sm text-foreground-muted" data-testid="quotes-never-saved">
                {t('settings.neverSaved')}
              </p>
            ) : null}
            <ServiceSettingsForm
              // Remount after a save so the uncontrolled inputs show what was stored.
              key={read.data.updatedAt ?? 'never'}
              businessId={businessId}
              settings={read.data}
              hasTimezone={detail.ok && detail.data.timezone !== null}
              csrfField={<CsrfField />}
            />
          </div>
        ) : (
          <ReadNotice reason={read.reason} />
        )}
      </Panel>
    </div>
  );
}
