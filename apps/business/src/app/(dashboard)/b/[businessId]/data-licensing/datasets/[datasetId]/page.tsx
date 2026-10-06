/**
 * One published dataset, and asking for it (TASK-106r · `MON-3`; P106d's
 * `GET /businesses/:id/datasets/:datasetId` and `POST …/data-licences`).
 *
 * What a release of it holds — its columns, each a dimension a cell is
 * grouped by, the people a cell counts, or a measure it sums — and its `k`,
 * the fewest people a released cell may hold. Never its source or how it is
 * built: that is the console's (ADR-165 §1).
 *
 * Request is drawn where this business holds no open licence to it (the
 * partial unique index behind `already_licensed`) and the member holds
 * `permission.billing.manage`; otherwise the open licence is linked, or the
 * permission named. Earlier, closed licences to it are listed below.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { DataLicensingHeader } from '@/components/data-licensing/data-licensing-header';
import { LicenceRequestForm } from '@/components/data-licensing/licence-forms';
import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import {
  DATA_LICENSING_READ_PERMISSION,
  DATA_LICENSING_WRITE_PERMISSION,
  LICENCE_TONES,
  dataLicensingPath,
  isId,
  licencePath,
  openLicenceOf,
  requestWaitOf,
} from '@/lib/data-licensing-view';
import { can } from '@/lib/membership';
import { licencesForDataset, publishedDataset } from '@/lib/server/data-licensing';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dataLicensing');
  return { title: t('dataset.title') };
}

export default async function DatasetPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; datasetId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, datasetId }, query] = await Promise.all([params, searchParams]);
  if (!isId(datasetId)) notFound();
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DATA_LICENSING_READ_PERMISSION)) {
    return <PermissionRequired permission={DATA_LICENSING_READ_PERMISSION} />;
  }
  const mayCommit = can(mine, DATA_LICENSING_WRITE_PERMISSION);

  const [t, format, dataset, licences] = await Promise.all([
    getTranslations('dataLicensing'),
    getFormatter(),
    publishedDataset(businessId, datasetId),
    licencesForDataset(businessId, datasetId),
  ]);
  if (!dataset.ok && dataset.reason === 'not_found') notFound();

  const back = { href: dataLicensingPath(businessId), label: t('back') };
  if (!dataset.ok) {
    return (
      <div className="flex flex-col gap-6">
        <DataLicensingHeader
          title={t('dataset.title')}
          description=""
          back={back}
          done={query['done']}
        />
        <ReadNotice reason={dataset.reason} />
      </div>
    );
  }

  const open = licences.ok ? openLicenceOf(datasetId, licences.data) : undefined;
  const wait = requestWaitOf(open, mayCommit);
  const closed = licences.ok ? licences.data.filter((licence) => licence !== open) : [];
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  return (
    <div className="flex flex-col gap-6">
      <DataLicensingHeader
        title={dataset.data.title}
        description={dataset.data.description}
        back={back}
        done={query['done']}
      />

      <Panel title={t('dataset.holds')} description={t('dataset.holdsHint')}>
        <ul className="flex flex-col gap-2 text-sm" data-testid="dataset-columns">
          {dataset.data.columns.map((column) => (
            <li
              key={column.name}
              className="flex flex-wrap items-baseline gap-2"
              data-testid={`dataset-column-${column.name}`}
              data-role={column.role}
            >
              <code className="font-mono">{column.name}</code>
              <span className="text-foreground-muted">{t(`roles.${column.role}`)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm" data-testid="dataset-k">
          {t('dataset.k', { k: dataset.data.k })}
        </p>
        {dataset.data.publishedAt === null ? null : (
          <p className="mt-1 text-xs text-foreground-muted">
            {t('dataset.publishedOn', { date: day(dataset.data.publishedAt) })}
          </p>
        )}
      </Panel>

      <Panel title={t('request.heading')} description={t('request.hint')}>
        {!licences.ok ? (
          <ReadNotice reason={licences.reason} />
        ) : wait === 'open_licence' && open !== undefined ? (
          <p className="text-sm" data-testid="dataset-open-licence">
            {t('request.open', { status: t(`statuses.${open.status}`) })}{' '}
            <Link
              href={licencePath(businessId, open.id) as Route}
              prefetch={false}
              className="text-link underline underline-offset-2"
            >
              {t('request.openLink')}
            </Link>
          </p>
        ) : wait === 'needs_billing' ? (
          <p className="text-sm text-foreground-muted" data-testid="dataset-needs-billing">
            {t('needsBilling', { permission: DATA_LICENSING_WRITE_PERMISSION })}
          </p>
        ) : (
          <LicenceRequestForm
            businessId={businessId}
            datasetId={datasetId}
            csrfField={<CsrfField />}
          />
        )}
      </Panel>

      {closed.length === 0 ? null : (
        <Panel title={t('dataset.earlier')}>
          <ul className="flex flex-col gap-2 text-sm">
            {closed.map((licence) => (
              <li key={licence.id} className="flex flex-wrap items-center gap-2">
                <Badge size="sm" tone={LICENCE_TONES[licence.status]}>
                  {t(`statuses.${licence.status}`)}
                </Badge>
                <Link
                  href={licencePath(businessId, licence.id) as Route}
                  prefetch={false}
                  className="text-link underline underline-offset-2"
                >
                  {t('dataset.requestedOn', { date: day(licence.requestedAt) })}
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
