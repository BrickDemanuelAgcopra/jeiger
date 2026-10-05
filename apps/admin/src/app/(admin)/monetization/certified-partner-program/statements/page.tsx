/**
 * Certified Partner Program ▸ statements (TASK-106f · `MON-3`; ADR-163):
 * one per member, UTC month and currency — the month's membership in advance,
 * the earlier months' commission entries net of claw-backs, and the credit
 * carried — over `GET /admin/partner-statements`. Read-only: a statement moves
 * only through the billing run, a payment and the member's pay-by-hand.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input, formatMoney } from '@jeiger/ui';
import { PARTNER_STATEMENT_STATUSES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  CPP_PATH,
  STATEMENTS_PATH,
  STATEMENT_STATUS_LABELS,
  statementFilterOf,
  statementPath,
} from '@/lib/certified-partner-consoles';
import { listStatements } from '@/lib/server/certified-partners';

export const metadata: Metadata = { title: 'Partner statements' };

export default async function StatementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const filter = statementFilterOf(query);
  const page = await listStatements(filter);
  // A box that is not an id is dropped from the request; say so rather than list everybody.
  const typedBusiness = typeof query['businessId'] === 'string' ? query['businessId'].trim() : '';
  const businessIgnored = typedBusiness.length > 0 && filter.businessId === undefined;

  return (
    <>
      <PageHeader
        title="Partner statements"
        description="Charged to the business's billing member on the hourly billing run. A failed statement makes the member past due — the badge and new referrals are withheld until it is paid by hand; nothing re-charges on its own. A negative total charges nothing and carries a credit forward."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={CPP_PATH as Route}>
          Back to the Certified Partner Program
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={STATEMENTS_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter statements"
        >
          <div className="grid gap-1.5">
            <label htmlFor="filter-status" className="type-caption text-foreground-muted">
              Status
            </label>
            <select
              id="filter-status"
              name="status"
              defaultValue={filter.status ?? ''}
              className="h-9 rounded-card border border-border bg-surface px-2 text-sm"
            >
              <option value="">every status</option>
              {PARTNER_STATEMENT_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {STATEMENT_STATUS_LABELS[status].label}
                </option>
              ))}
            </select>
          </div>
          <Input
            id="filter-business"
            name="businessId"
            label="Business id"
            mono
            containerClassName="min-w-80"
            defaultValue={typedBusiness}
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {businessIgnored ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            “{typedBusiness}” is not a business id, so every business is listed.
          </p>
        ) : null}
      </Panel>

      <Panel title="Statements" description="Newest first. GET /admin/partner-statements.">
        {page.ok ? (
          <>
            <DataTable
              caption="Partner statements, newest first"
              columns={[
                { key: 'month', header: 'Month', mono: true },
                { key: 'business', header: 'Business', mono: true },
                { key: 'membership', header: 'Membership', numeric: true },
                { key: 'commission', header: 'Commission', numeric: true },
                { key: 'credit', header: 'Credit brought', numeric: true },
                { key: 'amount', header: 'Charged', numeric: true },
                { key: 'carried', header: 'Credit carried', numeric: true },
                { key: 'status', header: 'Status' },
              ]}
              rows={page.data.items.map((statement) => {
                const money = (minor: number): string => formatMoney(minor, statement.currency);
                return {
                  key: statement.id,
                  cells: {
                    month: (
                      <Link
                        className="text-link underline underline-offset-2"
                        href={statementPath(statement.id) as Route}
                        aria-label={`Statement ${statement.month} for business ${statement.businessId}`}
                      >
                        {statement.month}
                      </Link>
                    ),
                    business: statement.businessId,
                    membership: money(statement.membershipMinor),
                    commission: money(statement.commissionMinor),
                    credit: money(statement.creditBroughtMinor),
                    amount: money(statement.amountMinor),
                    carried: money(statement.creditCarriedMinor),
                    status: (
                      <Badge size="sm" mono tone={STATEMENT_STATUS_LABELS[statement.status].tone}>
                        {STATEMENT_STATUS_LABELS[statement.status].label}
                      </Badge>
                    ),
                  },
                };
              })}
              empty="No statement matches. The billing run raises one when a member has something to put on it."
            />
            <KeysetPager
              path={STATEMENTS_PATH}
              filter={{ status: filter.status, businessId: filter.businessId }}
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
