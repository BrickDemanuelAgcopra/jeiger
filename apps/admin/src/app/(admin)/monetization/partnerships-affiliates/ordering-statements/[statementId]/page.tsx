/**
 * One recorded ordering statement (TASK-106u · `MON-3`, `RST-3`; P106i's
 * `GET /admin/ordering-statements/:id`, ADR-167): every line with what it did
 * to its claim — settled, rejected, a mismatch left pending, an order JEIGER
 * never recorded, one already decided, or a cancelled order. Nothing here
 * changes a line: a statement decides each claim once (q1159).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema, ORDERING_STATEMENT_OUTCOMES } from '@jeiger/contracts';

import { Facts } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { instantText } from '@/lib/certified-partner-consoles';
import {
  ORDERING_STATEMENTS_PATH,
  PARTNER_OUTCOMES,
  STATEMENT_OUTCOME_LABELS,
  partnerOutcomeOf,
  partnerPath,
} from '@/lib/partner-consoles';
import { getOrderingStatement } from '@/lib/server/partners';

export const metadata: Metadata = { title: 'Ordering statement' };

export default async function OrderingStatementPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly statementId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const statementId = decodeURIComponent((await params).statementId);
  const outcome = partnerOutcomeOf((await searchParams)['done']);
  const back = (
    <p className="text-sm">
      <Link
        className="text-link underline underline-offset-2"
        href={ORDERING_STATEMENTS_PATH as Route}
      >
        Back to the statements
      </Link>
    </p>
  );
  if (!IdSchema.safeParse(statementId).success) {
    return (
      <>
        <PageHeader title="Ordering statement" />
        <EmptyNotice>That is not a statement id.</EmptyNotice>
        {back}
      </>
    );
  }

  const statement = await getOrderingStatement(statementId);
  if (!statement.ok) {
    return (
      <>
        <PageHeader title="Ordering statement" />
        {statement.reason === 'not_found' ? (
          <EmptyNotice>No statement has that id.</EmptyNotice>
        ) : (
          <ReadNotice reason={statement.reason} />
        )}
        {back}
      </>
    );
  }
  const current = statement.data;

  return (
    <>
      <PageHeader
        title={`${current.provider} statement ${current.reference}`}
        description={`${current.periodStart} → ${current.periodEnd}, recorded ${instantText(current.createdAt)}.`}
      />
      {back}
      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {PARTNER_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Statement">
        <Facts
          items={[
            ['Statement id', current.id],
            ['Provider', current.provider],
            [
              'Integration partner',
              <Link
                key="partner"
                className="font-mono text-link underline underline-offset-2"
                href={partnerPath(current.partnerId) as Route}
              >
                {current.partnerId}
              </Link>,
            ],
            ['Reference', current.reference],
            ['Period', `${current.periodStart} → ${current.periodEnd}`],
          ]}
        />
        <dl className="mt-4 grid grid-cols-[auto_auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {ORDERING_STATEMENT_OUTCOMES.map((key) => (
            <div key={key} className="contents">
              <dt className="font-mono">{key}</dt>
              <dd className="tabular-nums" data-testid={`statement-count-${key}`}>
                {current.counts[key]}
              </dd>
              <dd className="text-foreground-muted">{STATEMENT_OUTCOME_LABELS[key].text}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel title="Lines" description="In the order the statement listed them.">
        <DataTable
          caption="Statement lines"
          columns={[
            { key: 'order', header: 'Provider order', mono: true },
            { key: 'verdict', header: 'Verdict', mono: true },
            { key: 'commission', header: 'Provider says', numeric: true },
            { key: 'recorded', header: 'JEIGER recorded', numeric: true },
            { key: 'outcome', header: 'Outcome' },
            { key: 'note', header: 'Note' },
          ]}
          rows={current.lines.map((line) => ({
            key: line.providerOrderId,
            cells: {
              order: line.providerOrderId,
              verdict: line.verdict,
              commission: formatMoney(line.commissionMinor, line.currency),
              // The claim's own currency is not on the line; a mismatch may be one of currency.
              recorded:
                line.recordedCommissionMinor === null
                  ? '—'
                  : line.outcome === 'mismatch'
                    ? `${String(line.recordedCommissionMinor)} (minor units)`
                    : formatMoney(line.recordedCommissionMinor, line.currency),
              outcome: (
                <Badge
                  size="sm"
                  mono
                  tone={STATEMENT_OUTCOME_LABELS[line.outcome].tone}
                  data-testid={`statement-outcome-${line.providerOrderId}`}
                >
                  {line.outcome}
                </Badge>
              ),
              note: line.note ?? '—',
            },
          }))}
          empty="This statement has no line."
        />
      </Panel>
    </>
  );
}
