/**
 * Certified Partner Program ▸ referred jobs (TASK-106f · `MON-3`): every job
 * a member's won lead opened, newest first, over `GET /admin/referral-jobs`;
 * `?state=disputed` is the dispute queue.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import { REFERRAL_JOB_STATES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  CPP_PATH,
  REFERRAL_JOBS_PATH,
  REFERRAL_JOB_STATE_LABELS,
  instantText,
  referralJobFilterOf,
  referralJobPath,
} from '@/lib/certified-partner-consoles';
import { listPrograms, listReferralJobs } from '@/lib/server/certified-partners';

export const metadata: Metadata = { title: 'Referred jobs' };

export default async function ReferralJobsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const filter = referralJobFilterOf(await searchParams);
  const [programs, page] = await Promise.all([listPrograms(), listReferralJobs(filter)]);
  const programName = new Map(
    programs.ok ? programs.data.map((program) => [program.id, program.name]) : [],
  );

  return (
    <>
      <PageHeader
        title="Referred jobs"
        description="A certified member's won Request-a-Quote lead in the program's category. The first value the member reports fixes the commission's terms; a revision or an upheld dispute appends a charge or a claw-back."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={CPP_PATH as Route}>
          Back to the Certified Partner Program
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={REFERRAL_JOBS_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter referred jobs"
        >
          <div className="grid gap-1.5">
            <label htmlFor="filter-job-state" className="type-caption text-foreground-muted">
              State
            </label>
            <select
              id="filter-job-state"
              name="state"
              defaultValue={filter.state ?? ''}
              className="h-9 rounded-card border border-border bg-surface px-2 text-sm"
            >
              <option value="">every state</option>
              {REFERRAL_JOB_STATES.map((state) => (
                <option key={state} value={state}>
                  {REFERRAL_JOB_STATE_LABELS[state]}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
      </Panel>

      <Panel title="Jobs" description="Newest first. GET /admin/referral-jobs.">
        {page.ok ? (
          <>
            <DataTable
              caption="Referred jobs, newest first"
              columns={[
                { key: 'job', header: 'Job', mono: true },
                { key: 'program', header: 'Program' },
                { key: 'business', header: 'Business', mono: true },
                { key: 'state', header: 'State' },
                { key: 'value', header: 'Value', numeric: true },
                { key: 'commission', header: 'Commission', numeric: true },
                { key: 'won', header: 'Won', mono: true },
              ]}
              rows={page.data.items.map((job) => ({
                key: job.id,
                cells: {
                  job: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={referralJobPath(job.id) as Route}
                      aria-label={`Referred job ${job.id}`}
                    >
                      {job.id.slice(0, 8)}
                    </Link>
                  ),
                  program: programName.get(job.programId) ?? job.programId,
                  business: job.businessId,
                  state: (
                    <Badge
                      size="sm"
                      mono
                      tone={
                        job.state === 'disputed'
                          ? 'danger'
                          : job.state === 'reported'
                            ? 'success'
                            : 'warning'
                      }
                    >
                      {REFERRAL_JOB_STATE_LABELS[job.state]}
                    </Badge>
                  ),
                  value:
                    job.valueMinor === null || job.currency === null
                      ? '—'
                      : formatMoney(job.valueMinor, job.currency),
                  // No value reported yet, no currency: nothing is owed or fixed.
                  commission:
                    job.currency === null
                      ? '—'
                      : job.priced
                        ? formatMoney(job.commissionMinor, job.currency)
                        : 'unpriced',
                  won: instantText(job.wonAt),
                },
              }))}
              empty="No referred job matches."
            />
            <KeysetPager
              path={REFERRAL_JOBS_PATH}
              filter={{ state: filter.state }}
              after={filter.after}
              nextAfter={page.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>
    </>
  );
}
