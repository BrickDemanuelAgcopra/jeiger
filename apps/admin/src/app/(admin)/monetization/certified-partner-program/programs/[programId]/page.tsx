/**
 * One Certified Partner Program (TASK-106f · `MON-3`; ADR-162): its
 * definition and fair-price ranges, the `fee_schedule` rows that name it as
 * the partner, open/close, and an edit of what may still change (the criteria
 * a draft's only).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { formatMoney } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { ProgramControls } from '@/components/certified-partners/controls';
import { ProgramForm } from '@/components/certified-partners/program-form';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  APPLICATIONS_PATH,
  CPP_OUTCOMES,
  CPP_PATH,
  cppOutcomeOf,
  criteriaEditable,
  instantText,
  listHref,
} from '@/lib/certified-partner-consoles';
import { REVENUE_STREAMS_PATH } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import { getProgram } from '@/lib/server/certified-partners';
import { revenueStreams } from '@/lib/server/monetization';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Certified program' };

/** The two streams a program's id prices as `partner_id` (ADR-162, ADR-163). */
const PROGRAM_STREAMS = ['referral_commission', 'certified_membership'] as const;

export default async function ProgramPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly programId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const programId = decodeURIComponent((await params).programId);
  const outcome = cppOutcomeOf((await searchParams)['done']);
  if (!IdSchema.safeParse(programId).success) {
    return (
      <>
        <PageHeader title="Certified program" />
        <EmptyNotice>That is not a program id.</EmptyNotice>
      </>
    );
  }

  const [session, program, streams] = await Promise.all([
    currentSession(),
    getProgram(programId),
    revenueStreams(),
  ]);
  const canManage = can(session, 'permission.services.manage');

  if (!program.ok) {
    return (
      <>
        <PageHeader title="Certified program" />
        {program.reason === 'not_found' ? (
          <EmptyNotice>
            No program has that id.{' '}
            <Link className="text-link underline underline-offset-2" href={CPP_PATH as Route}>
              Back to the Certified Partner Program
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={program.reason} />
        )}
      </>
    );
  }
  const current = program.data;
  const feeRows = streams.ok
    ? streams.data.streams
        .filter((stream) => (PROGRAM_STREAMS as readonly string[]).includes(stream.stream))
        .flatMap((stream) =>
          stream.rows
            .filter((entry) => entry.row.partnerId === current.id)
            .map((entry) => ({ stream: stream.stream, row: entry.row, state: entry.state })),
        )
    : [];

  return (
    <>
      <PageHeader
        title={current.name}
        description={`A Certified Partner Program — ${current.state}. Badge: “${current.badgeLabel}”.`}
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {CPP_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Definition">
        <Facts
          items={[
            ['State', current.state],
            ['Program id', current.id],
            ['Category id', current.categoryId],
            ['Badge label', current.badgeLabel],
            ['Description', current.description ?? '—'],
            ['Created', instantText(current.createdAt)],
            ['Updated', instantText(current.updatedAt)],
          ]}
        />
        <p className="mt-3 text-sm">
          <Link
            className="text-link underline underline-offset-2"
            href={listHref(APPLICATIONS_PATH, { programId: current.id }) as Route}
          >
            Applications and members of this program
          </Link>
        </p>
      </Panel>

      <Panel
        title="Criteria"
        description={
          criteriaEditable(current.state)
            ? 'What every audit checks. A draft may still change them.'
            : 'What every audit checks — frozen since the program opened.'
        }
      >
        <DataTable
          caption="Criteria"
          columns={[
            { key: 'key', header: 'Key', mono: true },
            { key: 'label', header: 'The auditor checks' },
          ]}
          rows={current.criteria.map((criterion) => ({
            key: criterion.key,
            cells: { key: criterion.key, label: criterion.label },
          }))}
          empty="No criterion."
        />
      </Panel>

      <Panel
        title="Fair-price ranges"
        description="What a consumer should expect to pay, per job and country — shown publicly beside the badge, never a price a member must charge."
      >
        <DataTable
          caption="Fair-price ranges"
          columns={[
            { key: 'job', header: 'Job' },
            { key: 'region', header: 'Country', mono: true },
            { key: 'range', header: 'Range', numeric: true },
          ]}
          rows={current.estimates.map((estimate) => ({
            key: `${estimate.key}:${estimate.region}`,
            cells: {
              job: (
                <>
                  {estimate.label}{' '}
                  <span className="font-mono text-foreground-muted">({estimate.key})</span>
                </>
              ),
              region: estimate.region,
              range: `${formatMoney(estimate.lowMinor, estimate.currency)} – ${formatMoney(estimate.highMinor, estimate.currency)}`,
            },
          }))}
          empty="No range yet: the public estimate tool shows nothing for this program."
        />
      </Panel>

      <Panel
        title="Fee rows naming this program"
        description="referral_commission and certified_membership rows whose partner id is this program's. Written and ended on Revenue Streams."
      >
        {streams.ok ? (
          <DataTable
            caption="Fee rows naming this program"
            columns={[
              { key: 'stream', header: 'Stream', mono: true },
              { key: 'state', header: 'State' },
              { key: 'fee', header: 'Fee', numeric: true },
              { key: 'region', header: 'Country', mono: true },
              { key: 'from', header: 'From', mono: true },
            ]}
            rows={feeRows.map((entry) => ({
              key: entry.row.id,
              cells: {
                stream: entry.stream,
                state: entry.state,
                fee:
                  entry.row.feeType === 'pct'
                    ? `${((entry.row.value ?? 0) / 100).toFixed(2)}%`
                    : entry.row.feeType === 'fixed'
                      ? formatMoney(entry.row.value ?? 0, entry.row.currency)
                      : `tiered, ${entry.row.tiers?.length ?? 0} rungs`,
                region: entry.row.region ?? 'global',
                from: instantText(entry.row.effectiveDate),
              },
            }))}
            empty={
              <>
                No row names this program, so a referred job is fixed unpriced and membership is
                free — unless a broader row (plan, country or global) prices the stream. See{' '}
                <Link
                  className="text-link underline underline-offset-2"
                  href={REVENUE_STREAMS_PATH as Route}
                >
                  Revenue Streams
                </Link>
                .
              </>
            }
          />
        ) : streams.reason === 'forbidden' ? (
          <output className="block text-sm text-foreground-muted">
            Reading fee rows needs <Key>permission.plan.read</Key>, which you do not hold.
          </output>
        ) : (
          <ReadNotice reason={streams.reason} />
        )}
      </Panel>

      <Panel title="Lifecycle" description="draft → open ⇄ closed.">
        {canManage ? (
          <ProgramControls program={current} csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Opening or closing a program needs <Key>permission.services.manage</Key>, which you do
            not hold.
          </output>
        )}
      </Panel>

      {canManage ? (
        <Panel
          title="Edit"
          description={
            criteriaEditable(current.state)
              ? 'A draft may change anything but its category.'
              : 'The name, description, badge and ranges may change; the criteria may not.'
          }
        >
          <ProgramForm key={current.state} program={current} csrfField={<CsrfField />} />
        </Panel>
      ) : null}
    </>
  );
}
