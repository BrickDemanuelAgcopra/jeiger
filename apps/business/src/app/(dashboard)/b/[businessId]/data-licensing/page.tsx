/**
 * Data licensing: the catalogue and this business's licences (TASK-106r ·
 * `MON-3`; feature map §39 "Data licensing": Enterprises "Request dataset /
 * license"; ADR-165; P106d's `GET /businesses/:id/{datasets,data-licences}`).
 *
 * Drawn on `permission.business.analytics`, what every read here asks; the
 * writes (request, accept, withdraw, a release) ask
 * `permission.billing.manage`, and a member without it is told so here once
 * rather than shown buttons that would refuse (`lib/data-licensing-view.ts`).
 *
 * The catalogue says what a dataset holds and its `k` — never how it is built
 * — and the page says, before anybody asks, what every release is: counts of
 * people who agreed, in cells of at least `k`, delivered when asked for, every
 * read recorded, and the price charged per delivery period (q1116–q1119, q1123, TASK-106j).
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { DataLicensingHeader } from '@/components/data-licensing/data-licensing-header';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { cursorOf } from '@/lib/certified-view';
import {
  DATA_LICENSING_READ_PERMISSION,
  DATA_LICENSING_WRITE_PERMISSION,
  LICENCE_TONES,
  dataLicensingPath,
  datasetPath,
  deliveryChoiceOf,
  licencePath,
} from '@/lib/data-licensing-view';
import { can } from '@/lib/membership';
import { dataLicences, datasetCatalogue } from '@/lib/server/data-licensing';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dataLicensing');
  return { title: t('title') };
}

export default async function DataLicensingPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DATA_LICENSING_READ_PERMISSION)) {
    return <PermissionRequired permission={DATA_LICENSING_READ_PERMISSION} />;
  }
  const mayCommit = can(mine, DATA_LICENSING_WRITE_PERMISSION);
  const datasetsAfter = cursorOf(query['after']);
  const licencesAfter = cursorOf(query['licencesAfter']);

  const [t, format, catalogue, licences] = await Promise.all([
    getTranslations('dataLicensing'),
    getFormatter(),
    datasetCatalogue(businessId, datasetsAfter),
    dataLicences(businessId, licencesAfter),
  ]);
  const listPath = dataLicensingPath(businessId);
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  return (
    <div className="flex flex-col gap-6">
      <DataLicensingHeader
        title={t('title')}
        description={t('subtitle')}
        back={null}
        done={query['done']}
      />

      {mayCommit ? null : (
        <p className="text-sm text-foreground-muted" data-testid="data-licensing-needs-billing">
          {t('needsBilling', { permission: DATA_LICENSING_WRITE_PERMISSION })}
        </p>
      )}

      <Panel title={t('how.heading')}>
        <div className="flex flex-col gap-2 text-sm text-foreground-muted">
          <p>{t('how.counts')}</p>
          <p>{t('how.consent')}</p>
          <p>{t('how.delivery')}</p>
          <p>{t('how.recorded')}</p>
          <p>{t('how.price')}</p>
        </div>
      </Panel>

      <Panel title={t('catalogue.heading')} description={t('catalogue.hint')}>
        {!catalogue.ok ? (
          <ReadNotice reason={catalogue.reason} />
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable
              caption={t('catalogue.heading')}
              empty={t('catalogue.empty')}
              columns={[
                { key: 'title', header: t('catalogue.columns.title') },
                { key: 'description', header: t('catalogue.columns.description') },
                { key: 'k', header: t('catalogue.columns.k'), numeric: true },
                { key: 'published', header: t('catalogue.columns.published') },
              ]}
              rows={catalogue.data.items.map((dataset) => ({
                key: dataset.id,
                cells: {
                  title: (
                    <Link
                      href={datasetPath(businessId, dataset.id) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                      data-testid={`dataset-link-${dataset.id}`}
                    >
                      {dataset.title}
                    </Link>
                  ),
                  description: dataset.description,
                  k: format.number(dataset.k),
                  published: dataset.publishedAt === null ? '—' : day(dataset.publishedAt),
                },
              }))}
            />
            <Pager
              label={t('catalogue.pages')}
              first={datasetsAfter === undefined ? null : listPath}
              next={
                catalogue.data.nextAfter === null
                  ? null
                  : `${listPath}?after=${catalogue.data.nextAfter}`
              }
              firstLabel={t('firstPage')}
              nextLabel={t('nextPage')}
            />
          </div>
        )}
      </Panel>

      <Panel title={t('licences.heading')} description={t('licences.hint')}>
        {!licences.ok ? (
          <ReadNotice reason={licences.reason} />
        ) : licences.data.items.length === 0 && licencesAfter === undefined ? (
          <EmptyNotice>{t('licences.empty')}</EmptyNotice>
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable
              caption={t('licences.heading')}
              empty={t('licences.empty')}
              columns={[
                { key: 'dataset', header: t('licences.columns.dataset') },
                { key: 'status', header: t('licences.columns.status') },
                { key: 'delivery', header: t('licences.columns.delivery') },
                { key: 'requested', header: t('licences.columns.requested') },
              ]}
              rows={licences.data.items.map((licence) => ({
                key: licence.id,
                cells: {
                  dataset: (
                    <Link
                      href={licencePath(businessId, licence.id) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                      data-testid={`licence-link-${licence.id}`}
                    >
                      {licence.datasetTitle}
                    </Link>
                  ),
                  status: (
                    <Badge
                      size="sm"
                      tone={LICENCE_TONES[licence.status]}
                      data-testid={`licence-status-${licence.id}`}
                      data-status={licence.status}
                    >
                      {t(`statuses.${licence.status}`)}
                    </Badge>
                  ),
                  delivery: t(
                    `request.choices.${deliveryChoiceOf(licence.delivery, licence.cadence)}`,
                  ),
                  requested: day(licence.requestedAt),
                },
              }))}
            />
            <Pager
              label={t('licences.pages')}
              first={licencesAfter === undefined ? null : listPath}
              next={
                licences.data.nextAfter === null
                  ? null
                  : `${listPath}?licencesAfter=${licences.data.nextAfter}`
              }
              firstLabel={t('firstPage')}
              nextLabel={t('nextPage')}
            />
          </div>
        )}
      </Panel>
    </div>
  );
}

function Pager({
  label,
  first,
  next,
  firstLabel,
  nextLabel,
}: {
  readonly label: string;
  readonly first: string | null;
  readonly next: string | null;
  readonly firstLabel: string;
  readonly nextLabel: string;
}): React.JSX.Element | null {
  if (first === null && next === null) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap gap-4 text-sm">
      {first === null ? null : (
        <Link href={first as Route} prefetch={false} className="text-link underline">
          {firstLabel}
        </Link>
      )}
      {next === null ? null : (
        <Link href={next as Route} prefetch={false} className="text-link underline">
          {nextLabel}
        </Link>
      )}
    </nav>
  );
}
