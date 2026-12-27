/**
 * The jobs JEIGER referred to this business, newest first, with what each
 * owes (TASK-106g · `MON-3`; feature map §39 "accept referred jobs, report
 * job value"; ADR-162 §4).
 *
 * A job opens when a certified member wins a referred Request-a-Quote lead;
 * it waits for its value, and the first report fixes the commission terms.
 * The list is the API's keyset page, drawn as First / Next (there is no
 * "previous" in a keyset).
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { CertifiedHeader } from '@/components/certified/certified-header';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { CERTIFIED_PERMISSION, certifiedJobPath, certifiedTabPath } from '@/lib/certified-nav';
import { JOB_TONES, cursorOf } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import { referralJobs } from '@/lib/server/certified';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('certified');
  return { title: t('tabs.jobs') };
}

export default async function ReferralJobsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, CERTIFIED_PERMISSION)) {
    return <PermissionRequired permission={CERTIFIED_PERMISSION} />;
  }

  const after = cursorOf(query['after']);
  const [t, format, locale, page] = await Promise.all([
    getTranslations('certified'),
    getFormatter(),
    getLocale(),
    referralJobs(businessId, after),
  ]);
  const listPath = certifiedTabPath(businessId, 'jobs');

  return (
    <div className="flex flex-col gap-6">
      <CertifiedHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="jobs"
        done={query['done']}
      />
      <Panel title={t('jobs.heading')} description={t('jobs.hint')}>
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable
              caption={t('jobs.heading')}
              empty={t('jobs.empty')}
              columns={[
                { key: 'won', header: t('jobs.won') },
                { key: 'state', header: t('jobs.state') },
                { key: 'value', header: t('jobs.value'), numeric: true },
                { key: 'commission', header: t('jobs.commission'), numeric: true },
                { key: 'open', header: '' },
              ]}
              rows={page.data.items.map((job) => ({
                key: job.id,
                cells: {
                  won: format.dateTime(new Date(job.wonAt), { dateStyle: 'medium' }),
                  state: (
                    <Badge
                      size="sm"
                      tone={JOB_TONES[job.state]}
                      data-testid={`job-state-${job.id}`}
                      data-state={job.state}
                    >
                      {t(`jobStates.${job.state}`)}
                    </Badge>
                  ),
                  value:
                    job.valueMinor === null || job.currency === null
                      ? '—'
                      : formatMoney(job.valueMinor, job.currency, locale),
                  commission:
                    job.currency === null
                      ? '—'
                      : formatMoney(job.commissionMinor, job.currency, locale),
                  open: (
                    <Link
                      href={certifiedJobPath(businessId, job.id) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                      data-testid={`job-link-${job.id}`}
                    >
                      {job.state === 'awaiting_value' ? t('jobs.report') : t('jobs.open')}
                    </Link>
                  ),
                },
              }))}
            />
            <nav aria-label={t('jobs.pages')} className="flex flex-wrap gap-4 text-sm">
              {after === undefined ? null : (
                <Link href={listPath as Route} prefetch={false} className="text-link underline">
                  {t('firstPage')}
                </Link>
              )}
              {page.data.nextAfter === null ? null : (
                <Link
                  href={`${listPath}?after=${page.data.nextAfter}` as Route}
                  prefetch={false}
                  className="text-link underline"
                  data-testid="jobs-next"
                >
                  {t('nextPage')}
                </Link>
              )}
            </nav>
          </div>
        )}
      </Panel>
    </div>
  );
}
