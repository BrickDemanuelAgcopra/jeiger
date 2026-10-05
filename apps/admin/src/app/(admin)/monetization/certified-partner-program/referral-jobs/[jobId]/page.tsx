/**
 * One referred job (TASK-106f · `MON-3`; ADR-162): its value, the commission
 * it owes now, every entry that moved it (charges and claw-backs, append-only,
 * summing to the commission), and — when disputed — the answer, on
 * `permission.finance.manage` because it moves what a business owes.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema, commissionNetOf, type CommissionEntryCause } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { ResolutionForm } from '@/components/certified-partners/controls';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  CPP_OUTCOMES,
  REFERRAL_JOBS_PATH,
  REFERRAL_JOB_STATE_LABELS,
  businessPath,
  cppOutcomeOf,
  instantText,
  jobResolvable,
  programPath,
} from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import { getReferralJob } from '@/lib/server/certified-partners';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Referred job' };

const CAUSE_LABELS: Readonly<Record<CommissionEntryCause, string>> = {
  reported: 'first report',
  revised: 'value revised',
  dispute_upheld: 'dispute upheld',
};

export default async function ReferralJobPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly jobId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const jobId = decodeURIComponent((await params).jobId);
  const outcome = cppOutcomeOf((await searchParams)['done']);
  if (!IdSchema.safeParse(jobId).success) {
    return (
      <>
        <PageHeader title="Referred job" />
        <EmptyNotice>That is not a job id.</EmptyNotice>
      </>
    );
  }

  const [session, job] = await Promise.all([currentSession(), getReferralJob(jobId)]);
  if (!job.ok) {
    return (
      <>
        <PageHeader title="Referred job" />
        {job.reason === 'not_found' ? (
          <EmptyNotice>
            No referred job has that id.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={REFERRAL_JOBS_PATH as Route}
            >
              Back to referred jobs
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={job.reason} />
        )}
      </>
    );
  }
  const current = job.data;
  const money = (minor: number | null): string =>
    minor === null || current.currency === null ? '—' : formatMoney(minor, current.currency);
  const canAnswer = can(session, 'permission.finance.manage');

  return (
    <>
      <PageHeader
        title={`Referred job ${current.id.slice(0, 8)}`}
        description={`${REFERRAL_JOB_STATE_LABELS[current.state]} — business ${current.businessId}.`}
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {CPP_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="The job">
        <Facts
          items={[
            [
              'State',
              <Badge
                key="state"
                size="sm"
                mono
                tone={current.state === 'disputed' ? 'danger' : 'neutral'}
              >
                {REFERRAL_JOB_STATE_LABELS[current.state]}
              </Badge>,
            ],
            ['Job id', current.id],
            [
              'Program',
              <Link
                key="program"
                className="text-link underline underline-offset-2"
                href={programPath(current.programId) as Route}
              >
                {current.programId}
              </Link>,
            ],
            [
              'Business',
              <Link
                key="business"
                className="text-link underline underline-offset-2"
                href={businessPath(current.businessId) as Route}
              >
                {current.businessId}
              </Link>,
            ],
            ['Lead id', current.leadId],
            ['Country', current.region ?? '—'],
            ['Value', money(current.valueMinor)],
            [
              'Commission owed',
              current.reportedAt === null
                ? 'nothing yet — no value reported'
                : current.priced
                  ? money(current.commissionMinor)
                  : 'unpriced — the program had no referral_commission row at the first report, so the job owes nothing',
            ],
            ['Won', instantText(current.wonAt)],
            ['Reported', instantText(current.reportedAt)],
            ['Dispute', current.disputeReason ?? '—'],
            ['Last answer', current.resolutionNote ?? '—'],
          ]}
        />
      </Panel>

      <Panel
        title="Commission entries"
        description="Append-only. Charges less claw-backs equal the commission owed; a claw-back never takes back more than was charged."
      >
        <DataTable
          caption="Commission entries, oldest first"
          columns={[
            { key: 'at', header: 'Recorded', mono: true },
            { key: 'kind', header: 'Kind' },
            { key: 'cause', header: 'Why' },
            { key: 'amount', header: 'Amount', numeric: true },
          ]}
          rows={current.entries.map((entry, index) => ({
            key: `${entry.createdAt}:${index}`,
            cells: {
              at: instantText(entry.createdAt),
              kind: entry.kind === 'charge' ? 'charge' : 'claw-back',
              cause: CAUSE_LABELS[entry.cause],
              amount: `${entry.kind === 'charge' ? '' : '−'}${formatMoney(entry.amountMinor, entry.currency)}`,
            },
          }))}
          empty="No entry: nothing has been charged on this job."
        />
        {current.entries.length > 0 ? (
          <p className="mt-2 text-sm">
            Net of the entries:{' '}
            <span className="font-mono">{money(commissionNetOf(current.entries))}</span>
          </p>
        ) : null}
      </Panel>

      {jobResolvable(current.state) ? (
        <Panel
          title="Answer the dispute"
          description="Uphold names the value the job should be charged on; the commission moves to what the job's fixed terms make of it, and the difference is a new entry. Reject keeps the commission. Either way the job returns to reported."
        >
          {canAnswer ? (
            <ResolutionForm job={current} csrfField={<CsrfField />} />
          ) : (
            <output className="block text-sm text-foreground-muted">
              Answering a dispute moves what a business owes, so it needs{' '}
              <Key>permission.finance.manage</Key>, which you do not hold.
            </output>
          )}
        </Panel>
      ) : null}
    </>
  );
}
