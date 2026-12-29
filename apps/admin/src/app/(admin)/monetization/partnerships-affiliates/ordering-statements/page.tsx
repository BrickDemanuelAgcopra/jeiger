/**
 * Partnerships/Affiliates ▸ Ordering statements (TASK-106u · `MON-3`, `RST-3`;
 * P106i's `/admin/ordering-statements`, ADR-167; PRD §12 q882, q1158–q1160).
 *
 * A food order a provider reports as coming from a JEIGER referral is one
 * `pending` `order` transaction — a claim on the provider's revenue share. The
 * provider's **statement** decides each claim once: accepted at JEIGER's
 * figure settles it, disputed fails it, another figure is left for finance. No
 * provider sends a statement by API (q883), so finance records the one it
 * received here, on `permission.finance.manage`; reading is
 * `permission.plan.read`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button } from '@jeiger/ui';
import { ORDERING_STATEMENT_OUTCOMES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { CsrfField } from '@/components/csrf-field';
import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { OrderingStatementForm } from '@/components/partners/forms';
import { DataTable } from '@/components/table';
import { instantText } from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import {
  AFFILIATES_PATH,
  ORDERING_REFERRALS_PATH,
  ORDERING_STATEMENTS_PATH,
  STATEMENT_OUTCOME_LABELS,
  orderingStatementPath,
  partnerPath,
  statementFilterOf,
} from '@/lib/partner-consoles';
import { clickOutSummary, listOrderingStatements } from '@/lib/server/partners';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Ordering statements' };

export default async function OrderingStatementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const filter = statementFilterOf(params);
  const typed = typeof params['provider'] === 'string' ? params['provider'].trim() : '';
  const [session, page, clickOuts] = await Promise.all([
    currentSession(),
    listOrderingStatements(filter),
    // TASK-339 · booking links followed to other sites, counted beside the ordering statements.
    clickOutSummary(),
  ]);
  const canManage = can(session, 'permission.finance.manage');

  return (
    <>
      <PageHeader
        title="Ordering statements"
        description="Each order a delivery, takeout or catering provider reports as referred is a pending claim on its revenue share. The provider's statement decides each claim once: accepted at JEIGER's figure settles it, disputed fails it, any other figure is left pending for finance."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={AFFILIATES_PATH as Route}>
          Back to Partnerships/Affiliates
        </Link>
        {' · '}
        {/* TASK-339 · the taps, reported orders and click-outs themselves, row by row. */}
        <Link
          className="text-link underline underline-offset-2"
          href={ORDERING_REFERRALS_PATH as Route}
          data-testid="ordering-referrals-link"
        >
          Referrals and reported orders, row by row
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={ORDERING_STATEMENTS_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter statements"
        >
          <div className="grid gap-1.5">
            <label htmlFor="filter-provider" className="type-caption text-foreground-muted">
              Show one provider
            </label>
            <input
              id="filter-provider"
              name="provider"
              defaultValue={filter.provider ?? ''}
              className="h-9 w-60 rounded-card border border-border bg-surface px-2 font-mono text-sm"
            />
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {typed.length > 0 && filter.provider === undefined ? (
          <output className="mt-3 block text-sm text-warning">
            That is not a provider key, so every provider is shown.
          </output>
        ) : null}
      </Panel>

      <Panel title="Statements" description="Newest first. GET /admin/ordering-statements.">
        {page.ok ? (
          <>
            <DataTable
              caption="Statements, newest first"
              columns={[
                { key: 'recorded', header: 'Recorded', mono: true },
                { key: 'provider', header: 'Provider', mono: true },
                { key: 'reference', header: 'Reference' },
                { key: 'period', header: 'Period', mono: true },
                { key: 'counts', header: 'Lines' },
                { key: 'open', header: 'Statement' },
              ]}
              rows={page.data.items.map((statement) => ({
                key: statement.id,
                cells: {
                  recorded: instantText(statement.createdAt),
                  provider: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={partnerPath(statement.partnerId) as Route}
                    >
                      {statement.provider}
                    </Link>
                  ),
                  reference: statement.reference,
                  period: `${statement.periodStart} → ${statement.periodEnd}`,
                  counts: (
                    <span className="flex flex-wrap gap-1">
                      {ORDERING_STATEMENT_OUTCOMES.filter(
                        (outcome) => statement.counts[outcome] > 0,
                      ).map((outcome) => (
                        <Badge
                          key={outcome}
                          size="sm"
                          mono
                          tone={STATEMENT_OUTCOME_LABELS[outcome].tone}
                        >
                          {`${outcome} ${String(statement.counts[outcome])}`}
                        </Badge>
                      ))}
                    </span>
                  ),
                  open: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={orderingStatementPath(statement.id) as Route}
                    >
                      Open
                    </Link>
                  ),
                },
              }))}
              empty="No statement has been recorded."
            />
            <KeysetPager
              path={ORDERING_STATEMENTS_PATH}
              filter={{ provider: filter.provider }}
              after={filter.after}
              nextAfter={page.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>

      <Panel
        title="Booking link click-outs"
        description="The last thirty days across every listing: taps on a listing’s own booking link. They name nobody and earn nothing; an Order tap is a referral and is settled by the statements above."
      >
        {clickOuts.ok ? (
          clickOuts.data.total === 0 ? (
            <p className="text-sm text-foreground-muted">No booking link was followed.</p>
          ) : (
            <dl
              className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm"
              data-testid="click-outs"
            >
              {clickOuts.data.kinds.map((row) => (
                <div key={row.kind} className="contents">
                  <dt className="font-mono">{row.kind}</dt>
                  <dd className="tabular-nums">{row.clicks}</dd>
                </div>
              ))}
            </dl>
          )
        ) : (
          <ReadNotice reason={clickOuts.reason} />
        )}
      </Panel>

      <Panel
        title="Record a statement"
        description="As the provider sent it. A provider is recorded only while an active integration partner names it; a reference is recorded once."
      >
        {canManage ? (
          <OrderingStatementForm csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Recording a statement needs <Key>permission.finance.manage</Key>, which you do not hold.
          </output>
        )}
      </Panel>
    </>
  );
}
