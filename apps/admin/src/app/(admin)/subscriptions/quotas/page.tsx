/**
 * Subscriptions ▸ Quotas (`PLAN-2`, feature map §29, §40).
 *
 * ## A quota is a kind of entitlement, not a separate table
 *
 * `FEATURE_KEY_META` gives every feature key one of three kinds. A `boolean` is
 * granted or not; a `limit` is a standing ceiling that is *checked*; a `quota`
 * is a periodic allowance that is *consumed* and reset by the scheduler. So
 * this screen is the matrix filtered to the third kind, across every plan at
 * once — which is the view the entitlements grid cannot give, because it shows
 * one plan.
 *
 * "Who has used how much" is the other half of the question and it is not here:
 * `quotas` is a per-account counter, its Redis copy is the live one, and a
 * console listing it would be a scan of a table that grows with the user base.
 * A single account's counters are a support question, answered on that
 * account's own screen.
 *
 * ## The reset period is part of the value, and that is the point
 *
 * `{limit: 5, period: 'week'}` is one cell. A screen that showed the number
 * without the period would let somebody compare a weekly five with a monthly
 * five and conclude they were the same plan.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { FEATURE_AUDIENCES, type FeatureAudience } from '@jeiger/contracts';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { listPlans, planWithMatrix, quotaKeys } from '@/lib/server/subscriptions';

export const metadata: Metadata = { title: 'Quotas' };

export default async function QuotasPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const audience = pickAudience(one(params['audience']));

  const plans = await listPlans(audience);
  const keys = quotaKeys(audience);

  /*
   * One read per plan, in parallel. The matrix route answers per plan and there
   * is no "every plan's matrix" read — which is right: this screen is the only
   * caller that wants one, and adding a route for it would be a query that
   * grows with the plan catalogue for a page nobody loads often.
   */
  const matrices = plans.ok
    ? await Promise.all(
        plans.data.map(async (plan) => ({ plan, matrix: await planWithMatrix(plan.id) })),
      )
    : [];

  /*
   * One column per plan, keyed by the plan's own id rather than its position.
   * Keying by id is what makes a plan whose matrix could not be read render a
   * dash in its own column instead of shifting every column after it — and it
   * is what lets the header name the plan even when its matrix is unreadable.
   */
  const columns = [
    { key: 'feature', header: 'Capability', mono: true },
    ...matrices.map(({ plan }) => ({ key: plan.id, header: plan.name })),
  ];

  const rows = keys.map((entry) => ({
    key: entry.key,
    cells: {
      feature: entry.key as React.ReactNode,
      ...Object.fromEntries(
        matrices.map(({ plan, matrix }) => [
          plan.id,
          <Allowance
            key={plan.id}
            value={
              matrix.ok
                ? matrix.data.entitlements.find((row) => row.featureKey === entry.key)?.value
                : undefined
            }
            unreadable={!matrix.ok}
          />,
        ]),
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Quotas"
        description="The consumed-and-reset half of the entitlement matrix, across every plan of one audience at once. A limit is checked; a quota is spent and refilled by the scheduler."
        actions={
          <nav className="flex gap-2" aria-label="Audience">
            {FEATURE_AUDIENCES.map((value) => (
              <Link
                key={value}
                href={`/subscriptions/quotas?audience=${value}` as Route}
                className={`rounded-card border px-3 py-1 text-sm ${
                  value === audience
                    ? 'border-border-strong bg-surface-muted font-medium'
                    : 'border-border'
                }`}
                aria-current={value === audience ? 'page' : undefined}
              >
                {value}
              </Link>
            ))}
          </nav>
        }
      />

      <Panel
        title="Allowances by plan"
        description="Edited on the Entitlements grid — this is the cross-plan view of the same cells."
      >
        {!plans.ok ? (
          <ReadNotice reason={plans.reason} />
        ) : keys.length === 0 ? (
          <EmptyNotice>
            No quota-kind capability is sold to this audience. Every key it may hold is a boolean or
            a standing limit.
          </EmptyNotice>
        ) : plans.data.length === 0 ? (
          <EmptyNotice>No plans for this audience.</EmptyNotice>
        ) : (
          <DataTable
            caption="Quota capabilities down the side, plans across the top, and the allowance each plan grants."
            empty="No quota capabilities."
            columns={columns}
            rows={rows}
          />
        )}
      </Panel>

      <Panel title="Who has used how much">
        <p className="text-sm text-foreground-muted">
          Not here. A quota counter is per account, the live copy is in Redis, and the{' '}
          <span className="font-mono">quotas</span> table is its durable mirror — a console listing
          it would be a scan of a table that grows with the user base, answering a question nobody
          asks in aggregate. One account&rsquo;s counters are a support question, and the support
          console answers it against that account.
        </p>
      </Panel>
    </>
  );
}

function pickAudience(value: string | undefined): FeatureAudience {
  const found = FEATURE_AUDIENCES.find((audience) => audience === value);
  return found ?? 'consumer';
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}

/**
 * One cell of the grid: what a plan allows for one quota capability.
 *
 * Three states, three sentences. "Not granted" is a plan that does not sell
 * this capability at all; `∞` is granted with no ceiling; and a number with a
 * period is the allowance. The period is never dropped — a weekly five and a
 * monthly five are different products, and a column of bare numbers would make
 * them look identical.
 */
function Allowance({
  value,
  unreadable,
}: {
  readonly value: unknown;
  /** True when this plan's matrix could not be read at all. */
  readonly unreadable: boolean;
}): React.JSX.Element {
  if (unreadable) return <span className="text-foreground-subtle">—</span>;
  if (value === undefined || typeof value !== 'object' || value === null) {
    return <span className="text-xs text-foreground-subtle">not granted</span>;
  }

  const allowance = value as { limit?: number; period?: string };

  return (
    <span className="flex flex-wrap items-baseline gap-1.5">
      <span className="font-mono tabular-nums">{allowance.limit ?? '∞'}</span>
      {allowance.period === undefined ? null : (
        <Badge mono size="sm">{`per ${allowance.period}`}</Badge>
      )}
    </span>
  );
}
