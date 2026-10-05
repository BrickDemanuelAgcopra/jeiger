/**
 * One partner statement (TASK-106f · `MON-3`; ADR-163): its arithmetic
 * (membership + commission + credit brought = charged + credit carried), its
 * status and why it failed, and every commission entry it carries, each
 * linking to its job.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { Facts } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  STATEMENTS_PATH,
  STATEMENT_STATUS_LABELS,
  instantText,
  listHref,
  programPath,
  referralJobPath,
  statementErrorText,
} from '@/lib/certified-partner-consoles';
import { getStatement } from '@/lib/server/certified-partners';

export const metadata: Metadata = { title: 'Partner statement' };

export default async function StatementPage({
  params,
}: {
  readonly params: Promise<{ readonly statementId: string }>;
}): Promise<React.JSX.Element> {
  const statementId = decodeURIComponent((await params).statementId);
  if (!IdSchema.safeParse(statementId).success) {
    return (
      <>
        <PageHeader title="Partner statement" />
        <EmptyNotice>That is not a statement id.</EmptyNotice>
      </>
    );
  }
  const statement = await getStatement(statementId);
  if (!statement.ok) {
    return (
      <>
        <PageHeader title="Partner statement" />
        {statement.reason === 'not_found' ? (
          <EmptyNotice>
            No statement has that id.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={STATEMENTS_PATH as Route}
            >
              Back to statements
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={statement.reason} />
        )}
      </>
    );
  }
  const current = statement.data;
  const money = (minor: number): string => formatMoney(minor, current.currency);
  const status = STATEMENT_STATUS_LABELS[current.status];

  return (
    <>
      <PageHeader
        title={`Statement ${current.month}`}
        description={`Business ${current.businessId}, in ${current.currency}.`}
      />

      <Panel
        title="Arithmetic"
        description="Membership + commission + credit brought is the total; a positive total is charged, a negative one is carried forward as a credit — never refunded."
      >
        <Facts
          items={[
            [
              'Status',
              <Badge key="status" size="sm" mono tone={status.tone}>
                {status.label}
              </Badge>,
            ],
            ['Membership', money(current.membershipMinor)],
            ['Commission (net of claw-backs)', money(current.commissionMinor)],
            ['Credit brought', money(current.creditBroughtMinor)],
            ['Charged', money(current.amountMinor)],
            ['Credit carried', money(current.creditCarriedMinor)],
            ['Attempts', String(current.attempts)],
            [
              'Why it failed',
              current.status === 'failed' ? statementErrorText(current.lastError) : '—',
            ],
            ['Raised', instantText(current.createdAt)],
            ['Paid', instantText(current.paidAt)],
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
            ['Certification id', current.certificationId],
          ]}
        />
        <p className="mt-3 text-sm">
          <Link
            className="text-link underline underline-offset-2"
            href={listHref(STATEMENTS_PATH, { businessId: current.businessId }) as Route}
          >
            Every statement of this business
          </Link>
        </p>
      </Panel>

      <Panel
        title="Commission lines"
        description="Every entry recorded before the month began and on no earlier statement, claw-backs included."
      >
        <DataTable
          caption="Commission lines"
          columns={[
            { key: 'job', header: 'Job', mono: true },
            { key: 'kind', header: 'Kind' },
            { key: 'cause', header: 'Why', mono: true },
            { key: 'amount', header: 'Amount', numeric: true },
            { key: 'at', header: 'Recorded', mono: true },
          ]}
          rows={current.lines.map((line, index) => ({
            key: `${line.jobId}:${line.createdAt}:${index}`,
            cells: {
              job: (
                <Link
                  className="text-link underline underline-offset-2"
                  href={referralJobPath(line.jobId) as Route}
                  aria-label={`Referred job ${line.jobId}`}
                >
                  {line.jobId.slice(0, 8)}
                </Link>
              ),
              kind: line.kind === 'charge' ? 'charge' : 'claw-back',
              cause: line.cause,
              amount: `${line.kind === 'charge' ? '' : '−'}${money(line.amountMinor)}`,
              at: instantText(line.createdAt),
            },
          }))}
          empty="No commission line: this statement is membership (or credit) only."
        />
      </Panel>
    </>
  );
}
