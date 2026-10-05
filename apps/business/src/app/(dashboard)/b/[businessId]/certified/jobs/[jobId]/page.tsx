/**
 * One referred job: what it was worth, what it owes and why (TASK-106g ·
 * `MON-3`; ADR-162 §4).
 *
 * Reporting and disputing are drawn from `referralJobTransition` (`jobMovesFor`)
 * — the service's own table: a value may be reported while the job waits and
 * revised while it is `reported`; a dispute is raised once a value stands and
 * freezes the value until an administrator answers. Neither is gated: a switch
 * turned off must not stop a member saying a job was worth less.
 *
 * The commission entries are append-only, so the page lists every one — a
 * revision or an upheld dispute adds a charge or a claw-back rather than
 * changing the first — and their net is the commission the job owes now.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { CertifiedHeader } from '@/components/certified/certified-header';
import { DisputeForm, ValueForm } from '@/components/certified/certified-forms';
import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { CERTIFIED_PERMISSION, certifiedTabPath } from '@/lib/certified-nav';
import { JOB_TONES, jobMovesFor } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import { referralJob } from '@/lib/server/certified';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('certified');
  return { title: t('job.title') };
}

export default async function ReferralJobPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; jobId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, jobId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, CERTIFIED_PERMISSION)) {
    return <PermissionRequired permission={CERTIFIED_PERMISSION} />;
  }

  const [t, format, locale, read] = await Promise.all([
    getTranslations('certified'),
    getFormatter(),
    getLocale(),
    referralJob(businessId, jobId),
  ]);
  if (!read.ok && read.reason === 'not_found') notFound();
  const csrf = <CsrfField />;
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  const top = (
    <>
      <CertifiedHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="jobs"
        done={query['done']}
      />
      <p className="text-sm">
        <Link
          href={certifiedTabPath(businessId, 'jobs') as Route}
          prefetch={false}
          className="text-link underline underline-offset-2"
        >
          {t('job.back')}
        </Link>
      </p>
    </>
  );
  if (!read.ok) {
    return (
      <div className="flex flex-col gap-6">
        {top}
        <ReadNotice reason={read.reason} />
      </div>
    );
  }

  const job = read.data;
  const moves = jobMovesFor(job.state);
  const money = (minor: number): string =>
    job.currency === null ? '—' : formatMoney(minor, job.currency, locale);

  return (
    <div className="flex flex-col gap-6">
      {top}
      <Panel title={t('job.title')}>
        <div className="flex flex-col gap-4">
          <dl className="grid gap-3 text-sm sm:grid-cols-3" data-testid="job-facts">
            <div>
              <dt className="text-foreground-muted">{t('jobs.state')}</dt>
              <dd>
                <Badge
                  size="sm"
                  tone={JOB_TONES[job.state]}
                  data-testid="job-state"
                  data-state={job.state}
                >
                  {t(`jobStates.${job.state}`)}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('jobs.won')}</dt>
              <dd>{day(job.wonAt)}</dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('job.reported')}</dt>
              <dd>{job.reportedAt === null ? '—' : day(job.reportedAt)}</dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('jobs.value')}</dt>
              <dd data-testid="job-value">
                {job.valueMinor === null ? '—' : money(job.valueMinor)}
              </dd>
            </div>
            <div>
              <dt className="text-foreground-muted">{t('jobs.commission')}</dt>
              <dd data-testid="job-commission">
                {job.currency === null ? '—' : money(job.commissionMinor)}
              </dd>
            </div>
          </dl>
          {job.reportedAt !== null && !job.priced ? (
            <p className="text-sm text-foreground-muted" data-testid="job-unpriced">
              {t('job.unpriced')}
            </p>
          ) : null}
          {job.disputeReason === null ? null : (
            <p className="text-sm">
              <span className="text-foreground-muted">{t('job.yourDispute')}</span>{' '}
              {job.disputeReason}
            </p>
          )}
          {job.resolutionNote === null ? null : (
            <p className="text-sm" data-testid="job-resolution">
              <span className="text-foreground-muted">{t('job.resolution')}</span>{' '}
              {job.resolutionNote}
            </p>
          )}
        </div>
      </Panel>

      <Panel title={t('job.entries')} description={t('job.entriesHint')}>
        <DataTable
          caption={t('job.entries')}
          empty={t('job.noEntries')}
          columns={[
            { key: 'when', header: t('job.when') },
            { key: 'cause', header: t('job.cause') },
            { key: 'amount', header: t('job.amount'), numeric: true },
          ]}
          rows={job.entries.map((entry, index) => ({
            key: `${entry.createdAt}-${index}`,
            cells: {
              when: day(entry.createdAt),
              cause: t(`causes.${entry.cause}`),
              amount: `${entry.kind === 'clawback' ? '−' : ''}${formatMoney(
                entry.amountMinor,
                entry.currency,
                locale,
              )}`,
            },
          }))}
        />
      </Panel>

      {moves.report ? (
        <Panel
          title={job.reportedAt === null ? t('job.report') : t('job.revise')}
          description={job.reportedAt === null ? t('job.reportHint') : t('job.reviseHint')}
        >
          <ValueForm businessId={businessId} job={job} csrfField={csrf} />
        </Panel>
      ) : null}

      {moves.dispute ? (
        <Panel title={t('job.dispute')} description={t('job.disputeHint')}>
          <DisputeForm businessId={businessId} jobId={job.id} csrfField={csrf} />
        </Panel>
      ) : null}

      {job.state === 'disputed' ? (
        <p className="text-sm text-foreground-muted" data-testid="job-waiting">
          {t('job.waiting')}
        </p>
      ) : null}
    </div>
  );
}
