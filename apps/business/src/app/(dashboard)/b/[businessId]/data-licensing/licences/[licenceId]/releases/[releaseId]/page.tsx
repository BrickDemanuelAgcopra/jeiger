/**
 * One data release's table (TASK-106r · `MON-3`; P106d's
 * `GET …/data-licences/:licenceId/releases/:releaseId`; ADR-165 §3–§4).
 *
 * Opening this page **is a download**: the API records every read of a
 * release's table (`data_release_downloads`), and the page says so before the
 * table. It draws the first `RELEASE_PAGE_ROWS` rows (a release may hold
 * 50 000, q1120); the CSV holds them all.
 *
 * Under the table: the rules it was made under — its `k`, the consent basis,
 * how many cells were withheld (never how many people were in them) — and the
 * SHA-256 a licensee can check a file against.
 */

import type { Metadata, Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { DataLicensingHeader } from '@/components/data-licensing/data-licensing-header';
import { PeriodLabel } from '@/components/data-licensing/period-label';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import {
  DATA_LICENSING_READ_PERMISSION,
  RELEASE_PAGE_ROWS,
  isId,
  licencePath,
  releaseCsvHref,
} from '@/lib/data-licensing-view';
import { can } from '@/lib/membership';
import { releaseContent } from '@/lib/server/data-licensing';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dataLicensing');
  return { title: t('release.title') };
}

export default async function DataReleasePage({
  params,
}: {
  readonly params: Promise<{ businessId: string; licenceId: string; releaseId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId, licenceId, releaseId } = await params;
  if (!isId(licenceId) || !isId(releaseId)) notFound();
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DATA_LICENSING_READ_PERMISSION)) {
    return <PermissionRequired permission={DATA_LICENSING_READ_PERMISSION} />;
  }

  const [t, format, content] = await Promise.all([
    getTranslations('dataLicensing'),
    getFormatter(),
    releaseContent(businessId, licenceId, releaseId),
  ]);
  if (!content.ok && content.reason === 'not_found') notFound();

  const back = { href: licencePath(businessId, licenceId) as Route, label: t('release.back') };
  if (!content.ok) {
    return (
      <div className="flex flex-col gap-6">
        <DataLicensingHeader title={t('release.title')} description="" back={back} done={null} />
        <ReadNotice reason={content.reason} />
      </div>
    );
  }

  const { release, columns, rows } = content.data;
  const shown = rows.slice(0, RELEASE_PAGE_ROWS);

  return (
    <div className="flex flex-col gap-6">
      <DataLicensingHeader
        title={t('release.title')}
        description={t('release.recorded')}
        back={back}
        done={null}
      />

      <Panel title={t('release.about')}>
        <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="release-details">
          <div>
            <dt className="text-foreground-muted">{t('releases.columns.period')}</dt>
            <dd>
              <PeriodLabel period={release.period} />
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('releases.columns.made')}</dt>
            <dd>{format.dateTime(new Date(release.createdAt), { dateStyle: 'medium' })}</dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('releases.columns.rows')}</dt>
            <dd className="tabular-nums" data-testid="release-row-count">
              {format.number(release.rowCount)}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('releases.columns.withheld')}</dt>
            <dd className="tabular-nums" data-testid="release-withheld">
              {format.number(release.suppressedCells)}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('release.rule')}</dt>
            <dd data-testid="release-rule">
              {t('release.ruleText', { k: release.k, basis: t(`bases.${release.basis}`) })}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('release.checksum')}</dt>
            <dd className="break-all font-mono text-xs" data-testid="release-checksum">
              {release.checksum}
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-foreground-muted">{t('release.withheldHint')}</p>
      </Panel>

      <Panel
        title={t('release.table')}
        description={
          rows.length > shown.length
            ? t('release.truncated', { shown: shown.length, total: rows.length })
            : t('release.whole')
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            <a
              href={releaseCsvHref(businessId, licenceId, releaseId)}
              download
              className="text-link underline underline-offset-2"
              data-testid="release-csv"
            >
              {t('releases.csv')}
            </a>
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="release-table">
              <caption className="sr-only">{t('release.table')}</caption>
              <thead className="text-foreground-muted">
                <tr>
                  {columns.map((column) => (
                    <th
                      key={column.name}
                      scope="col"
                      className={
                        column.role === 'dimension'
                          ? 'py-1 pr-3 font-normal'
                          : 'py-1 pr-3 text-right font-normal'
                      }
                    >
                      <span className="font-mono">{column.name}</span>
                      <span className="sr-only"> ({t(`roles.${column.role}`)})</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((row, index) => (
                  // A release's rows have no id; their order is the release's own.
                  // oxlint-disable-next-line no-array-index-key -- rows are fixed and never reorder.
                  <tr key={index} className="border-t border-border">
                    {row.map((cell, column) => (
                      <td
                        // oxlint-disable-next-line no-array-index-key -- a cell's place is its column.
                        key={column}
                        className={
                          typeof cell === 'number'
                            ? 'py-1 pr-3 text-right tabular-nums'
                            : 'py-1 pr-3'
                        }
                      >
                        {cell === null
                          ? '—'
                          : typeof cell === 'number'
                            ? format.number(cell)
                            : cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Panel>
    </div>
  );
}
