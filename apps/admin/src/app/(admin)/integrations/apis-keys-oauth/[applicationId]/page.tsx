/**
 * Integrations ▸ APIs/Keys/OAuth ▸ one application (P91a/P91b's `/admin/api/*`;
 * P91d · TASK-091d; ADR-118, ADR-119).
 *
 * Its credentials — never their secrets, which the business saw once — its
 * metered usage for a month and the monthly rollups billed from it, its
 * business's invoices and the abuse detectors' findings about it.
 *
 * The abuse controls this console holds are **suspend** and **revoke**. A
 * finding is a Trust & Safety case and is decided there — the row links to the
 * case (`caseId`), or says it was recorded but not filed. An invoice is paid
 * by the business and refunded from the finance console, so there is no verb
 * on either list.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge, formatMoney } from '@jeiger/ui';
import { apiUsageMonthOf } from '@jeiger/contracts';
import { z } from 'zod';

import { ReinstateForm, RevokeForm, SuspendForm } from '@/components/api/application-forms';
import { DetectionsTable, InvoicesTable } from '@/components/api/billing-tables';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Dash, DataTable } from '@/components/table';
import {
  API_CONSOLE_OUTCOMES,
  APPLICATIONS_PATH,
  apiConsoleOutcomeOf,
  apiOwnerFilter,
  apiOwnerOf,
  applicationPath,
  monthParam,
} from '@/lib/api-plans';
import { can } from '@/lib/operator';
import {
  apiApplication,
  apiApplicationClients,
  apiApplicationKeys,
  apiApplicationMonths,
  apiApplicationUsage,
  apiDetections,
  apiInvoices,
  apiPlans,
} from '@/lib/server/integrations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Integrations · API application' };

export default async function ApiApplicationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly applicationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ applicationId }, query] = await Promise.all([params, searchParams]);
  if (!z.uuid().safeParse(applicationId).success) notFound();
  const month = monthParam(query['month']);
  const outcome = apiConsoleOutcomeOf(query['done']);

  const [session, application] = await Promise.all([
    currentSession(),
    apiApplication(applicationId),
  ]);
  if (session === undefined) notFound();
  if (!application.ok) {
    if (application.reason === 'not_found') notFound();
    return (
      <>
        <PageHeader title="API application" />
        <ReadNotice reason={application.reason} />
      </>
    );
  }
  const app = application.data;

  const [keys, clients, usage, months, invoices, detections, plans] = await Promise.all([
    apiApplicationKeys(app.id),
    apiApplicationClients(app.id),
    apiApplicationUsage(app.id, month),
    apiApplicationMonths(app.id),
    apiInvoices(apiOwnerFilter(app)),
    apiDetections({ applicationId: app.id }),
    apiPlans(),
  ]);
  const tier = plans.ok ? plans.data.find((plan) => plan.id === app.apiPlanId) : undefined;
  const canEdit = can(session, 'permission.api.manage');
  const path = applicationPath(app.id);
  const owner = apiOwnerOf(app);

  return (
    <>
      <PageHeader
        title={app.name}
        description={
          <>
            {owner.label} <span className="font-mono">{owner.id}</span> · tier{' '}
            {tier?.name ?? <span className="font-mono">{app.apiPlanId}</span>} · version{' '}
            <span className="font-mono">{app.apiVersion}</span> ·{' '}
            <Link href={APPLICATIONS_PATH as Route} className="underline underline-offset-4">
              every application
            </Link>
          </>
        }
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{API_CONSOLE_OUTCOMES[outcome]}</output>
      )}

      <Panel
        title="Standing"
        description="Two machines: a suspension is an administrator's, a past-due invoice the business's. Either one refuses every call."
      >
        <ul className="space-y-1 text-sm">
          <li>
            Status:{' '}
            {app.status === 'active' ? (
              <Badge size="sm">active</Badge>
            ) : (
              <Badge size="sm" tone="danger">
                suspended
              </Badge>
            )}
            {app.suspendedReason === null ? null : (
              <span className="text-foreground-muted"> — “{app.suspendedReason}”</span>
            )}
          </li>
          <li>
            Billing:{' '}
            {app.billingStatus === 'current' ? (
              'current'
            ) : (
              <Badge size="sm" tone="warning">
                past due — calls answer 402 until the failed invoices are paid
              </Badge>
            )}
          </li>
        </ul>
        {canEdit ? (
          <div className="mt-4">
            {app.status === 'active' ? (
              <SuspendForm csrfField={<CsrfField />} applicationId={app.id} />
            ) : (
              <ReinstateForm csrfField={<CsrfField />} applicationId={app.id} />
            )}
          </div>
        ) : null}
      </Panel>

      <Panel
        title="API keys"
        description="The secret was shown to the business once; only its prefix is kept."
      >
        {keys.ok ? (
          <DataTable
            caption="The application's API keys."
            empty="The application holds no key."
            columns={[
              { key: 'name', header: 'Name' },
              { key: 'prefix', header: 'Prefix', mono: true },
              { key: 'scopes', header: 'Scopes', mono: true },
              { key: 'cidrs', header: 'Allowed from', mono: true },
              { key: 'used', header: 'Last used', mono: true },
              { key: 'state', header: 'State' },
            ]}
            rows={keys.data.map((key) => ({
              key: key.id,
              cells: {
                name: key.name,
                prefix: `${key.prefix}…`,
                scopes: key.scopes.join(' '),
                cidrs: key.allowedCidrs.length === 0 ? 'anywhere' : key.allowedCidrs.join(' '),
                used: key.lastUsedAt?.slice(0, 16).replace('T', ' ') ?? <Dash />,
                state:
                  key.status === 'revoked' ? (
                    <span className="text-foreground-subtle">revoked</span>
                  ) : canEdit ? (
                    <RevokeForm
                      csrfField={<CsrfField />}
                      applicationId={app.id}
                      credentialId={key.id}
                      kind="key"
                      name={key.name}
                    />
                  ) : (
                    'active'
                  ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={keys.reason} />
        )}
      </Panel>

      <Panel
        title="OAuth clients"
        description="Client credentials. Revoking one revokes every token it issued."
      >
        {clients.ok ? (
          <DataTable
            caption="The application's OAuth clients."
            empty="The application holds no OAuth client."
            columns={[
              { key: 'name', header: 'Name' },
              { key: 'clientId', header: 'Client id', mono: true },
              { key: 'scopes', header: 'Scopes', mono: true },
              { key: 'state', header: 'State' },
            ]}
            rows={clients.data.map((client) => ({
              key: client.id,
              cells: {
                name: client.name,
                clientId: client.clientId,
                scopes: client.scopes.join(' '),
                state:
                  client.status === 'revoked' ? (
                    <span className="text-foreground-subtle">revoked</span>
                  ) : canEdit ? (
                    <RevokeForm
                      csrfField={<CsrfField />}
                      applicationId={app.id}
                      credentialId={client.id}
                      kind="client"
                      name={client.name}
                    />
                  ) : (
                    'active'
                  ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={clients.reason} />
        )}
      </Panel>

      <Panel
        title={`Usage — ${usage.ok ? usage.data.month : (month ?? apiUsageMonthOf(new Date()))}`}
        description="Calls counted per day and resource, flushed every minute; the month's rollup recomputes hourly and freezes once the month has closed."
      >
        {usage.ok ? (
          <div className="space-y-3">
            {usage.data.totals === null ? (
              <EmptyNotice>The hourly rollup has not computed this month yet.</EmptyNotice>
            ) : (
              <p className="text-sm">
                {usage.data.totals.calls.toLocaleString('en-GB')} calls of{' '}
                {usage.data.totals.includedCalls.toLocaleString('en-GB')} included ·{' '}
                {usage.data.totals.overageCalls.toLocaleString('en-GB')} over, priced{' '}
                {formatMoney(usage.data.totals.overageAmountMinor, usage.data.totals.currency)}
                {usage.data.totals.feeScheduleId === null
                  ? ' (no fee row matched — unpriced)'
                  : ''}{' '}
                · {usage.data.totals.status}
              </p>
            )}
            <DataTable
              caption="Calls per day and resource."
              empty="No call was served this month."
              columns={[
                { key: 'day', header: 'Day', mono: true },
                { key: 'resource', header: 'Resource', mono: true },
                { key: 'calls', header: 'Calls', numeric: true },
              ]}
              rows={usage.data.days.map((day) => ({
                key: `${day.day}-${day.resource}`,
                cells: {
                  day: day.day,
                  resource: day.resource,
                  calls: day.calls.toLocaleString('en-GB'),
                },
              }))}
            />
          </div>
        ) : (
          <ReadNotice reason={usage.reason} />
        )}
      </Panel>

      <Panel
        title="Months"
        description="Every monthly rollup, newest first — what invoices are raised from."
      >
        {months.ok ? (
          <DataTable
            caption="Monthly usage rollups."
            empty="No month has been rolled up."
            columns={[
              { key: 'month', header: 'Month', mono: true },
              { key: 'calls', header: 'Calls', numeric: true },
              { key: 'over', header: 'Over', numeric: true },
              { key: 'amount', header: 'Overage', numeric: true },
              { key: 'status', header: 'State' },
            ]}
            rows={months.data.map((row) => ({
              key: row.month,
              cells: {
                month: (
                  <Link
                    href={`${path}?month=${row.month}` as Route}
                    className="underline underline-offset-4"
                  >
                    {row.month}
                  </Link>
                ),
                calls: row.calls.toLocaleString('en-GB'),
                over: row.overageCalls.toLocaleString('en-GB'),
                amount: formatMoney(row.overageAmountMinor, row.currency),
                status: row.status,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={months.reason} />
        )}
      </Panel>

      <Panel
        title="The business’s invoices"
        description="Every application of this business. Paid by the business; nothing is decided here."
      >
        <InvoicesTable invoices={invoices} />
      </Panel>

      <Panel
        title="Abuse findings"
        description="Each is filed with Trust & Safety once, and decided there."
      >
        <DetectionsTable detections={detections} />
      </Panel>
    </>
  );
}
