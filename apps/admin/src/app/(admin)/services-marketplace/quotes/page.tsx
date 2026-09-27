/**
 * Services Marketplace ▸ Quotes (`SVC-1`; feature map §21 row "Send, compare,
 * message": "comparison engine"; P95 · TASK-095).
 *
 * A quote has no route of its own: it lives on its lead. So this is `GET
 * /admin/services/leads` under one of the statuses a quote is given in
 * (`QUOTE_LEAD_STATUSES`), drawn by its quote — the P55 rule for screens that
 * differ only by a filter. A `lost` lead may carry no quote; it shows a dash
 * rather than being hidden, because hiding rows breaks the total.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one, pageHref } from '@/components/pager';
import { LeadTable } from '@/components/services/lead-table';
import { pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { QUOTE_LEAD_STATUSES } from '@/lib/services-consoles';
import { listLeads, SERVICES_PAGE_SIZE } from '@/lib/server/services';

export const metadata: Metadata = { title: 'Quotes' };

const PATH = '/services-marketplace/quotes';

const LABELS = { quoted: 'Waiting', won: 'Hired', lost: 'Not chosen' } as const;

export default async function QuotesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = QUOTE_LEAD_STATUSES.find((value) => value === one(params['status'])) ?? 'quoted';
  const offset = offsetOf(one(params['offset']));
  const leads = await listLeads({ status, offset });

  return (
    <>
      <PageHeader
        title="Quotes"
        description="What businesses quoted, by whether the person is still deciding, hired them, or chose somebody else."
      />
      <nav aria-label="Quote status" className="flex gap-4 text-sm">
        {QUOTE_LEAD_STATUSES.map((value) => (
          <Link
            key={value}
            href={pageHref(PATH, { status: value }, 0) as Route}
            aria-current={value === status ? 'page' : undefined}
            className={value === status ? 'font-medium' : 'text-link underline underline-offset-2'}
          >
            {LABELS[value]}
          </Link>
        ))}
      </nav>
      <Panel
        title={LABELS[status]}
        description={
          leads.ok ? pageSummary(leads.data.items.length, leads.data.total, 'quotes') : undefined
        }
      >
        {leads.ok ? (
          <>
            <LeadTable
              leads={leads.data.items}
              caption={`Leads whose status is ${status}, with their quotes`}
              empty="No quote is in this state."
            />
            <Pager
              path={PATH}
              params={{ status }}
              offset={offset}
              shown={leads.data.items.length}
              total={leads.data.total}
              pageSize={SERVICES_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={leads.reason} />
        )}
      </Panel>
      <p className="text-sm text-foreground-muted">
        A quote stops being offered after <Key>quote.expiry_days</Key>, set at{' '}
        <Link
          href={'/services-marketplace/matching' as Route}
          className="underline underline-offset-2"
        >
          Matching
        </Link>
        ; the person&rsquo;s comparison ranks live quotes by comparable price and badges.
      </p>
    </>
  );
}
