/**
 * Services Marketplace ▸ Leads (`SVC-1`; feature map §21 row "Send, compare,
 * message"; P95 · TASK-095).
 *
 * `GET /admin/services/leads` — every project as delivered to one business,
 * newest first. Reading here does **not** mark a lead viewed (the route says
 * so), and nothing here answers one: a lead is the business's to answer, with
 * `permission.inbox.manage` at that business.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { SERVICE_LEAD_STATUSES } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { LeadTable } from '@/components/services/lead-table';
import { pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { listLeads, SERVICES_PAGE_SIZE } from '@/lib/server/services';
import { LEAD_CREDITS_PATH } from '@/lib/services-consoles';

export const metadata: Metadata = { title: 'Leads' };

const PATH = '/services-marketplace/leads';

export default async function LeadsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = SERVICE_LEAD_STATUSES.find((value) => value === one(params['status']));
  const businessId = one(params['businessId'])?.trim() || undefined;
  const offset = offsetOf(one(params['offset']));
  const leads = await listLeads({ status, businessId, offset });

  return (
    <>
      <PageHeader
        title="Leads"
        description="Every project as it reached one business — how it got there, whether it was answered, and how fast. Read-only: a lead is the business's to answer."
      />
      {/* TASK-323 · the one decision about a lead that is the platform's: a sponsored lead's credit. */}
      <p className="text-sm">
        <Link
          href={LEAD_CREDITS_PATH as Route}
          className="text-link underline underline-offset-2"
          data-testid="lead-credits-link"
        >
          Credits asked for sponsored leads
        </Link>
      </p>
      <Panel
        title="Leads"
        description={
          leads.ok ? pageSummary(leads.data.items.length, leads.data.total, 'leads') : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...SERVICE_LEAD_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="businessId" label="Business" defaultValue={businessId ?? ''} mono />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {leads.ok ? (
          <>
            <LeadTable
              leads={leads.data.items}
              caption="Service leads, newest first"
              empty={
                status === undefined && businessId === undefined
                  ? 'No project has been sent to a business yet.'
                  : 'No lead matched that filter.'
              }
            />
            <Pager
              path={PATH}
              params={{ status, businessId }}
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
        <Badge size="sm">nearby</Badge> leads came from Nearby Jobs — a business found the project
        itself — and count against the project&rsquo;s nearby limit, not its direct one.
      </p>
    </>
  );
}
