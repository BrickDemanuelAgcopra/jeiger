/**
 * One data licence: the request, the terms, the agreement and the releases
 * (TASK-106r · `MON-3`; P106d's `GET …/data-licences/:licenceId`,
 * `…/accept`, `…/withdraw` and `…/releases`; ADR-165 §4–§5).
 *
 * The terms are what JEIGER offered — dates, price and permitted use — and,
 * once accepted, what was agreed: frozen by `data_licences_terms_guard`. The
 * price is charged to the acceptor's saved card per delivery period (TASK-106j, ADR-168), and the
 * page says so before the tick.
 *
 * Accept and Withdraw are drawn where `dataLicenceLicenseeMoves` allows and
 * the member holds `permission.billing.manage`. "Get this period's release"
 * where the licence is in force; asking again in the same period answers the
 * same release. The releases list never reads a table: opening one does, and
 * that read is recorded.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import { dataLicenceLicenseeMoves, type DataLicence } from '@jeiger/contracts';

import { DataLicensingHeader } from '@/components/data-licensing/data-licensing-header';
import { LicenceMoveForm, ReleaseAskForm } from '@/components/data-licensing/licence-forms';
import { PeriodLabel } from '@/components/data-licensing/period-label';
import { CsrfField } from '@/components/csrf-field';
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
  isId,
  licenceMovesOf,
  licencePath,
  releaseCsvHref,
  releasePath,
  releaseWaitOf,
} from '@/lib/data-licensing-view';
import { can } from '@/lib/membership';
import { dataLicence, dataReleases } from '@/lib/server/data-licensing';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dataLicensing');
  return { title: t('licence.title') };
}

export default async function DataLicencePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; licenceId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, licenceId }, query] = await Promise.all([params, searchParams]);
  if (!isId(licenceId)) notFound();
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DATA_LICENSING_READ_PERMISSION)) {
    return <PermissionRequired permission={DATA_LICENSING_READ_PERMISSION} />;
  }
  const mayCommit = can(mine, DATA_LICENSING_WRITE_PERMISSION);
  const after = cursorOf(query['after']);

  const [t, format, locale, licence, releases] = await Promise.all([
    getTranslations('dataLicensing'),
    getFormatter(),
    getLocale(),
    dataLicence(businessId, licenceId),
    dataReleases(businessId, licenceId, after),
  ]);
  if (!licence.ok && licence.reason === 'not_found') notFound();

  const back = { href: dataLicensingPath(businessId), label: t('back') };
  if (!licence.ok) {
    return (
      <div className="flex flex-col gap-6">
        <DataLicensingHeader
          title={t('licence.title')}
          description=""
          back={back}
          done={query['done']}
        />
        <ReadNotice reason={licence.reason} />
      </div>
    );
  }

  const l = licence.data;
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const moves = licenceMovesOf(l.status, mayCommit);
  const releaseWait = releaseWaitOf(l, mayCommit);
  const listPath = licencePath(businessId, l.id);

  return (
    <div className="flex flex-col gap-6">
      <DataLicensingHeader
        title={l.datasetTitle}
        description={t('licence.title')}
        back={back}
        done={query['done']}
      />

      <Panel title={t('licence.details')}>
        <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="licence-details">
          <div>
            <dt className="text-foreground-muted">{t('licence.fields.status')}</dt>
            <dd>
              <Badge
                size="sm"
                tone={LICENCE_TONES[l.status]}
                data-testid="licence-status"
                data-status={l.status}
              >
                {t(`statuses.${l.status}`)}
              </Badge>
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('licence.fields.dataset')}</dt>
            <dd>
              <Link
                href={datasetPath(businessId, l.datasetId) as Route}
                prefetch={false}
                className="text-link underline underline-offset-2"
              >
                {l.datasetTitle}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('licence.fields.delivery')}</dt>
            <dd data-testid="licence-delivery">
              {t(`request.choices.${deliveryChoiceOf(l.delivery, l.cadence)}`)}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('licence.fields.inForce')}</dt>
            <dd data-testid="licence-in-force">
              {l.inForce ? t('licence.inForce') : t('licence.notInForce')}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-foreground-muted">{t('licence.fields.purpose')}</dt>
            <dd className="whitespace-pre-wrap" data-testid="licence-purpose">
              {l.purpose}
            </dd>
          </div>
          {l.decisionNote === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('licence.fields.note')}</dt>
              <dd className="whitespace-pre-wrap" data-testid="licence-note">
                {l.decisionNote}
              </dd>
            </div>
          )}
        </dl>
        <p className="mt-3 text-xs text-foreground-muted" data-testid="licence-dates">
          {datesLine(l, day, t)}
        </p>
      </Panel>

      <Panel
        title={l.status === 'offered' ? t('terms.offered') : t('terms.heading')}
        description={t('terms.hint')}
      >
        {l.startsAt === null || l.endsAt === null ? (
          <EmptyNotice>{t('terms.none')}</EmptyNotice>
        ) : (
          <div className="flex flex-col gap-3">
            <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="licence-terms">
              <div>
                <dt className="text-foreground-muted">{t('terms.dates')}</dt>
                <dd className="tabular-nums" data-testid="licence-term-dates">
                  {t('terms.from', { from: day(l.startsAt), to: day(l.endsAt) })}
                </dd>
              </div>
              <div>
                <dt className="text-foreground-muted">{t('terms.price')}</dt>
                <dd className="tabular-nums" data-testid="licence-price">
                  {l.priceMinor === null || l.currency === null
                    ? '—'
                    : formatMoney(l.priceMinor, l.currency, locale)}
                </dd>
              </div>
              {l.terms === null ? null : (
                <div className="sm:col-span-2">
                  <dt className="text-foreground-muted">{t('terms.use')}</dt>
                  <dd className="whitespace-pre-wrap" data-testid="licence-terms-text">
                    {l.terms}
                  </dd>
                </div>
              )}
            </dl>
            <p className="text-xs text-foreground-muted">{t('terms.notCharged')}</p>
          </div>
        )}
      </Panel>

      <Panel title={t('moves.heading')}>
        {moves.length > 0 ? (
          <div className="flex flex-col gap-6">
            {moves.map((move) => (
              <LicenceMoveForm
                key={move}
                businessId={businessId}
                licenceId={l.id}
                move={move}
                csrfField={<CsrfField />}
              />
            ))}
          </div>
        ) : dataLicenceLicenseeMoves(l.status).length > 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="licence-needs-billing">
            {t('needsBilling', { permission: DATA_LICENSING_WRITE_PERMISSION })}
          </p>
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="licence-settled">
            {t(`settled.${l.status}`)}
          </p>
        )}
      </Panel>

      <Panel title={t('releases.heading')} description={t('releases.hint')}>
        <div className="flex flex-col gap-4">
          {releaseWait === null ? (
            <ReleaseAskForm businessId={businessId} licenceId={l.id} csrfField={<CsrfField />} />
          ) : (
            <p className="text-sm text-foreground-muted" data-testid="release-wait">
              {releaseWait === 'needs_billing'
                ? t('needsBilling', { permission: DATA_LICENSING_WRITE_PERMISSION })
                : t('releases.notInForce')}
            </p>
          )}
          {!releases.ok ? (
            <ReadNotice reason={releases.reason} />
          ) : (
            <>
              <DataTable
                caption={t('releases.heading')}
                empty={t('releases.empty')}
                columns={[
                  { key: 'period', header: t('releases.columns.period') },
                  { key: 'made', header: t('releases.columns.made') },
                  { key: 'rows', header: t('releases.columns.rows'), numeric: true },
                  { key: 'withheld', header: t('releases.columns.withheld'), numeric: true },
                  { key: 'k', header: t('releases.columns.k'), numeric: true },
                  { key: 'open', header: t('releases.columns.open') },
                ]}
                rows={releases.data.items.map((release) => ({
                  key: release.id,
                  cells: {
                    period: <PeriodLabel period={release.period} />,
                    made: day(release.createdAt),
                    rows: (
                      <span data-testid={`release-rows-${release.id}`}>
                        {format.number(release.rowCount)}
                      </span>
                    ),
                    withheld: format.number(release.suppressedCells),
                    k: format.number(release.k),
                    open: (
                      <span className="flex flex-wrap gap-3">
                        <Link
                          href={releasePath(businessId, l.id, release.id) as Route}
                          prefetch={false}
                          className="text-link underline underline-offset-2"
                          data-testid={`release-view-${release.id}`}
                        >
                          {t('releases.view')}
                        </Link>
                        <a
                          href={releaseCsvHref(businessId, l.id, release.id)}
                          download
                          className="text-link underline underline-offset-2"
                          data-testid={`release-csv-${release.id}`}
                        >
                          {t('releases.csv')}
                        </a>
                      </span>
                    ),
                  },
                }))}
              />
              <p className="text-xs text-foreground-muted">{t('releases.recorded')}</p>
              {after === undefined && releases.data.nextAfter === null ? null : (
                <nav aria-label={t('releases.pages')} className="flex gap-4 text-sm">
                  {after === undefined ? null : (
                    <Link href={listPath as Route} prefetch={false} className="text-link underline">
                      {t('firstPage')}
                    </Link>
                  )}
                  {releases.data.nextAfter === null ? null : (
                    <Link
                      href={`${listPath}?after=${releases.data.nextAfter}` as Route}
                      prefetch={false}
                      className="text-link underline"
                    >
                      {t('nextPage')}
                    </Link>
                  )}
                </nav>
              )}
            </>
          )}
        </div>
      </Panel>
    </div>
  );
}

function datesLine(
  licence: DataLicence,
  day: (iso: string) => string,
  t: (key: string, values: Record<string, string>) => string,
): string {
  return [
    t('licence.requestedOn', { date: day(licence.requestedAt) }),
    licence.offeredAt === null ? null : t('licence.offeredOn', { date: day(licence.offeredAt) }),
    licence.acceptedAt === null ? null : t('licence.acceptedOn', { date: day(licence.acceptedAt) }),
    licence.endedAt === null ? null : t('licence.endedOn', { date: day(licence.endedAt) }),
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}
