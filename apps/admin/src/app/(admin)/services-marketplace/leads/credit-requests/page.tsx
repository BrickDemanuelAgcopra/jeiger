/**
 * Services Marketplace ▸ Leads ▸ Credit requests (`SVC-2`; TASK-323, PRD §12
 * q1516).
 *
 * `GET /admin/services/lead-credit-requests` (`permission.services.read`): the
 * credits businesses asked for sponsored leads that could never have been
 * work, oldest first. Deciding one asks `permission.services.manage`; an
 * approval grants the amount to the business as **ad credit**, never cash, in
 * the API's own transaction, and a request already decided is refused — two
 * administrators cannot both grant it.
 *
 * The reasons a business may give are a closed list of things it can do
 * nothing about. "They hired somebody else" is not one of them and cannot be
 * chosen, so it never needs rejecting here.
 *
 * §40 gives this page no node: it is a child of Leads, linked from it.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Select, formatMoney } from '@jeiger/ui';
import { LEAD_CREDIT_STATUSES } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { LeadCreditDecisionForm } from '@/components/services/lead-credit-decision';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { offsetOf } from '@/lib/page-queues';
import { advertiserPath } from '@/lib/ad-consoles';
import { listLeadCreditRequests, SERVICES_PAGE_SIZE } from '@/lib/server/services';
import { currentSession } from '@/lib/server/roles';
import {
  LEAD_CREDITS_PATH,
  LEAD_CREDIT_REASON_LABELS,
  LEAD_CREDIT_STATUS_LABELS,
  leadCreditDecidedOf,
} from '@/lib/services-consoles';

export const metadata: Metadata = { title: 'Lead credit requests' };

const MANAGE = 'permission.services.manage';

export default async function LeadCreditRequestsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  // The queue by default: what is waiting for somebody.
  const raw = one(params['status']);
  const status =
    raw === 'all' ? undefined : (LEAD_CREDIT_STATUSES.find((value) => value === raw) ?? 'pending');
  const offset = offsetOf(one(params['offset']));
  const decided = leadCreditDecidedOf(one(params['decided']));
  const [session, requests] = await Promise.all([
    currentSession(),
    listLeadCreditRequests({ status, offset }),
  ]);
  const canDecide = can(session, MANAGE);
  const csrf = <CsrfField />;

  return (
    <>
      <PageHeader
        title="Lead credit requests"
        description="Credits businesses asked for sponsored leads that could never have been work. An approval is ad credit on the business’s next invoice — never cash."
      />
      {decided === undefined ? null : (
        <output className="block text-sm text-success" data-testid="lead-credit-decided">
          {decided}
        </output>
      )}
      <Panel
        title="Requests"
        description={
          requests.ok
            ? pageSummary(requests.data.items.length, requests.data.total, 'requests')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? 'all'}
              options={[
                ...LEAD_CREDIT_STATUSES.map((value) => ({
                  value,
                  label: LEAD_CREDIT_STATUS_LABELS[value],
                })),
                { value: 'all', label: '— any —' },
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {requests.ok ? (
          <>
            {canDecide ? null : (
              <p
                className="pb-3 text-sm text-foreground-muted"
                data-testid="lead-credit-needs-manage"
              >
                Deciding a request needs {MANAGE}.
              </p>
            )}
            <DataTable
              caption="Credits asked for sponsored leads"
              empty={
                status === 'pending' ? 'Nothing is waiting for review.' : 'No request matches that.'
              }
              columns={[
                { key: 'asked', header: 'Asked', mono: true },
                { key: 'business', header: 'Business' },
                { key: 'amount', header: 'Amount', numeric: true },
                { key: 'reason', header: 'What was wrong' },
                { key: 'note', header: 'Their note' },
                { key: 'status', header: 'Status' },
                { key: 'decide', header: '' },
              ]}
              rows={requests.data.items.map((request) => ({
                key: request.leadId,
                cells: {
                  asked: request.requestedAt.slice(0, 10),
                  business: (
                    <Link
                      href={advertiserPath(request.businessId) as Route}
                      className="font-mono text-xs text-link underline underline-offset-2"
                      aria-label={`Credits and invoices of ${request.businessId}`}
                    >
                      {request.businessId}
                    </Link>
                  ),
                  amount: formatMoney(request.amountMinor, request.currency, 'en'),
                  reason: LEAD_CREDIT_REASON_LABELS[request.reason],
                  note: request.note ?? <Dash />,
                  status: (
                    <span className="flex flex-col gap-1">
                      <Badge size="sm">{LEAD_CREDIT_STATUS_LABELS[request.status]}</Badge>
                      {request.decisionNote === null ? null : (
                        <span className="text-xs text-foreground-muted">
                          {request.decisionNote}
                        </span>
                      )}
                    </span>
                  ),
                  decide:
                    canDecide && request.status === 'pending' ? (
                      <LeadCreditDecisionForm csrfField={csrf} leadId={request.leadId} />
                    ) : null,
                },
              }))}
            />
            <Pager
              path={LEAD_CREDITS_PATH}
              params={{ status: status ?? 'all' }}
              offset={offset}
              shown={requests.data.items.length}
              total={requests.data.total}
              pageSize={SERVICES_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={requests.reason} />
        )}
      </Panel>
      <p className="text-sm text-foreground-muted">
        A request may be made once per lead, inside the window set by{' '}
        <span className="font-mono text-xs">services.lead_credit_rules</span>. Until that row is
        set, no business can ask.
      </p>
    </>
  );
}
