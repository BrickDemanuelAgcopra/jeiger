/**
 * SDK licences: the licences this business holds (TASK-107k · `MON-4`;
 * feature map §39 "Third-party technology / SDK licensing": Third parties
 * "Partner console"; ADR-172; TASK-107c's `GET /businesses/:id/sdk/licences`).
 *
 * Drawn on `permission.developer.manage`, what the licences, keys and usage
 * ask (q1189). The page says, before anybody asks, what a licensee runs and
 * what stays JEIGER's: JEIGER issues a licence — its engines, its per-minute
 * limit and its term — and activates, suspends and ends it; the licensee
 * mints and revokes its keys here, reads its metered calls, declares its
 * monthly gross and pays its bills. A business that holds none reads an
 * empty list — the service's own answer for a business that is not a
 * licensee.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import { SDK_ENGINES } from '@jeiger/contracts';

import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { SdkHeader } from '@/components/sdk/sdk-header';
import { DataTable } from '@/components/table';
import { cursorOf } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import {
  BILLING_TONES,
  ENGINE_ROUTES,
  LICENCE_TONES,
  SDK_PERMISSION,
  sdkLicencePath,
  sdkPath,
} from '@/lib/sdk-view';
import { membership } from '@/lib/server/memberships';
import { sdkLicences } from '@/lib/server/sdk';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('sdk');
  return { title: t('title') };
}

export default async function SdkLicencesPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, SDK_PERMISSION)) return <PermissionRequired permission={SDK_PERMISSION} />;

  const after = cursorOf(query['after']);
  const [t, format, licences] = await Promise.all([
    getTranslations('sdk'),
    getFormatter(),
    sdkLicences(businessId, after),
  ]);
  const listPath = sdkPath(businessId);
  const day = (value: string): string =>
    format.dateTime(new Date(`${value}T00:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' });

  return (
    <div className="flex flex-col gap-6">
      <SdkHeader title={t('title')} description={t('subtitle')} back={null} />

      <Panel title={t('how.heading')}>
        <div className="flex flex-col gap-2 text-sm text-foreground-muted">
          <p>{t('how.licence')}</p>
          <p>{t('how.jeiger')}</p>
          <p>{t('how.keys')}</p>
          <p>{t('how.metering')}</p>
          <p>{t('how.bills')}</p>
        </div>
        <ul className="mt-3 flex flex-col gap-1 text-sm" data-testid="sdk-engines">
          {SDK_ENGINES.map((engine) => (
            <li key={engine}>
              <span className="font-medium">{t(`engines.${engine}`)}</span>{' '}
              <code className="text-xs">POST {ENGINE_ROUTES[engine]}</code>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={t('list.heading')} description={t('list.hint')}>
        {!licences.ok ? (
          <ReadNotice reason={licences.reason} />
        ) : licences.data.items.length === 0 && after === undefined ? (
          <EmptyNotice>
            <span data-testid="sdk-none">{t('list.empty')}</span>
          </EmptyNotice>
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable
              caption={t('list.heading')}
              empty={t('list.empty')}
              columns={[
                { key: 'name', header: t('list.columns.name') },
                { key: 'engines', header: t('list.columns.engines') },
                { key: 'state', header: t('list.columns.state') },
                { key: 'term', header: t('list.columns.term') },
                { key: 'billing', header: t('list.columns.billing') },
              ]}
              rows={licences.data.items.map((licence) => ({
                key: licence.id,
                cells: {
                  name: (
                    <Link
                      href={sdkLicencePath(businessId, licence.id) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                      data-testid={`sdk-licence-link-${licence.id}`}
                    >
                      {licence.name}
                    </Link>
                  ),
                  engines: licence.engines.map((engine) => t(`engines.${engine}`)).join(', '),
                  state: (
                    <Badge
                      size="sm"
                      tone={LICENCE_TONES[licence.state]}
                      data-testid={`sdk-licence-state-${licence.id}`}
                      data-state={licence.state}
                    >
                      {t(`states.${licence.state}`)}
                    </Badge>
                  ),
                  term:
                    licence.endsOn === null
                      ? t('term.open', { from: day(licence.startsOn) })
                      : t('term.closed', { from: day(licence.startsOn), to: day(licence.endsOn) }),
                  billing: (
                    <Badge
                      size="sm"
                      tone={BILLING_TONES[licence.billingStatus]}
                      data-testid={`sdk-licence-billing-${licence.id}`}
                      data-status={licence.billingStatus}
                    >
                      {t(`billing.${licence.billingStatus}`)}
                    </Badge>
                  ),
                },
              }))}
            />
            {after === undefined && licences.data.nextAfter === null ? null : (
              <nav aria-label={t('list.pages')} className="flex flex-wrap gap-4 text-sm">
                {after === undefined ? null : (
                  <Link href={listPath as Route} prefetch={false} className="text-link underline">
                    {t('firstPage')}
                  </Link>
                )}
                {licences.data.nextAfter === null ? null : (
                  <Link
                    href={`${listPath}?after=${licences.data.nextAfter}` as Route}
                    prefetch={false}
                    className="text-link underline"
                  >
                    {t('nextPage')}
                  </Link>
                )}
              </nav>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
