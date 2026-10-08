/**
 * Monetization ▸ API Plans & Metering (feature map §39 "API plan builder
 * (included calls, rate limits, fields per tier), metering, overage pricing,
 * invoicing, usage dashboards, abuse controls"; `MON-3`, `INT-1`; P91d ·
 * TASK-091d; ADR-118, ADR-119).
 *
 * ## Built inside an unbuilt section
 *
 * Monetization is TASK-092's and every other child is a placeholder. This one
 * ships with its feature, the way Money's five and Advertising ▸
 * Boosts/Spotlights did: `api_plans` **ships empty** and nothing else writes a
 * tier, so until this screen existed the public API had nothing on sale and no
 * business could make an application from any browser (P86c). `nav.test.ts`
 * pins it in `builtOrphans`, with `permission.api.read` rather than the
 * section's `permission.finance.manage`.
 *
 * ## What is decided here, and what is only read
 *
 * The tiers are written here (`permission.api.manage`). Invoices and findings
 * are read: an invoice is charged and paid by the business and refunded from
 * the finance console, and a finding is a Trust & Safety case — the rows link
 * to their application and their case. Overage is priced by the `api_overage`
 * `fee_schedule` row; this page names it rather than editing a second copy.
 *
 * ## SDK licences (TASK-107j)
 *
 * §40 gives the SDK licence manager no node; its admin routes ask this node's
 * keys, so it is the sub-page `./sdk-licences`, linked from the panel below.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge, formatMoney } from '@jeiger/ui';
import { API_INVOICE_STATUSES, CONFIG_KEYS, type ApiInvoiceStatus } from '@jeiger/contracts';

import { CreatePlanForm, EditPlanForm, PlanStatusForms } from '@/components/api/plan-forms';
import { DetectionsTable, InvoicesTable } from '@/components/api/billing-tables';
import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  API_CONSOLE_OUTCOMES,
  API_PLANS_PATH,
  APPLICATIONS_PATH,
  apiConsoleOutcomeOf,
} from '@/lib/api-plans';
import { can } from '@/lib/operator';
import { SDK_INVOICES_PATH, SDK_LICENCES_PATH } from '@/lib/sdk-licences';
import { listConfig } from '@/lib/server/config';
import { apiDetections, apiInvoices, apiPlans } from '@/lib/server/integrations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'API Plans & Metering' };

/**
 * The config keys this page is the home of: every `public_api.*` rule — the
 * abuse thresholds (which ship unset, q762) and the usage-alert percentages sit
 * beside the plan builder, as P91b asked — and `business.api_fields`, the
 * ceiling every tier's place fields are cut to.
 */
const SETTINGS_KEYS: readonly string[] = [
  'business.api_fields',
  ...CONFIG_KEYS.map((entry) => entry.key).filter((key) => key.startsWith('public_api.')),
];

export default async function ApiPlansMeteringPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const outcome = apiConsoleOutcomeOf(query['done']);
  const invoiceStatus = (API_INVOICE_STATUSES as readonly unknown[]).includes(
    query['invoiceStatus'],
  )
    ? (query['invoiceStatus'] as ApiInvoiceStatus)
    : undefined;

  const [session, plans, invoices, detections, settings] = await Promise.all([
    currentSession(),
    apiPlans(),
    apiInvoices({ status: invoiceStatus }),
    apiDetections({}),
    listConfig(),
  ]);
  if (session === undefined) notFound();
  const canEdit = can(session, 'permission.api.manage');

  return (
    <>
      <PageHeader
        title="API Plans & Metering"
        description="The public API's tiers — what each sells, how often, for how much — and what the meter, the invoices and the abuse detectors have made of them. A tier is created as a draft; nothing is sold until it is put on sale."
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{API_CONSOLE_OUTCOMES[outcome]}</output>
      )}

      <Panel
        title="Tiers"
        description="Cheapest first. Editing a tier applies at once to every application on it — its limit, its fields and its OpenAPI document."
      >
        {plans.ok ? (
          plans.data.length === 0 ? (
            <EmptyNotice>
              No tier exists, so the public API sells nothing and no business can make an
              application.{' '}
              {canEdit ? 'Create one below.' : 'Creating one needs permission.api.manage.'}
            </EmptyNotice>
          ) : (
            <DataTable
              caption="API tiers: what each sells and costs, and whether it is on sale."
              empty="No tiers."
              columns={[
                { key: 'name', header: 'Tier' },
                { key: 'status', header: 'Status' },
                { key: 'included', header: 'Included/month', numeric: true },
                { key: 'rate', header: 'Calls/min', numeric: true },
                { key: 'scopes', header: 'Scopes', mono: true },
                { key: 'fields', header: 'Fields' },
                { key: 'price', header: 'Price', numeric: true },
                { key: 'controls', header: 'Change' },
              ]}
              rows={plans.data.map((plan) => ({
                key: plan.id,
                cells: {
                  name: (
                    <span className="flex flex-col">
                      <span>{plan.name}</span>
                      <span className="font-mono text-xs text-foreground-muted">{plan.slug}</span>
                    </span>
                  ),
                  status: (
                    <Badge
                      mono
                      size="sm"
                      tone={
                        plan.status === 'active'
                          ? 'success'
                          : plan.status === 'retired'
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {plan.status}
                    </Badge>
                  ),
                  included: plan.includedCallsPerMonth.toLocaleString('en-GB'),
                  rate: plan.rateLimitPerMinute.toLocaleString('en-GB'),
                  scopes: plan.scopes.length === 0 ? '—' : plan.scopes.join(' '),
                  fields: (
                    <span className="flex flex-col gap-0.5 text-xs">
                      {Object.entries(plan.fields).map(([resource, fields]) => (
                        <span key={resource}>
                          <span className="font-mono">{resource}</span>:{' '}
                          {fields.length === 0 ? 'id only' : fields.join(', ')}
                        </span>
                      ))}
                    </span>
                  ),
                  price: formatMoney(plan.priceMinor, plan.currency),
                  controls: canEdit ? (
                    <PlanStatusForms csrfField={<CsrfField />} plan={plan} />
                  ) : (
                    <span className="text-foreground-subtle">read only</span>
                  ),
                },
              }))}
            />
          )
        ) : (
          <ReadNotice reason={plans.reason} />
        )}
      </Panel>

      {canEdit && plans.ok
        ? plans.data.map((plan) => (
            <Panel
              key={plan.id}
              title={`Edit ${plan.name}`}
              description="Saving replaces every term. Fields a tier stops selling disappear from its applications' next response."
            >
              <details>
                <summary className="cursor-pointer text-sm">Open the terms of {plan.slug}</summary>
                <div className="mt-3">
                  <EditPlanForm csrfField={<CsrfField />} plan={plan} />
                </div>
              </details>
            </Panel>
          ))
        : null}

      {canEdit ? (
        <Panel
          title="Create a tier"
          description="A draft until it is put on sale, so a term typed wrongly sells nothing."
        >
          <CreatePlanForm csrfField={<CsrfField />} />
        </Panel>
      ) : null}

      <Panel
        title="Metering"
        description={
          <>
            Calls are counted per application, flushed every minute and rolled up hourly; overage is
            priced by the <span className="font-mono">api_overage</span> fee row with the call count
            as its base. Each application's days and months are on its page at{' '}
            <Link href={APPLICATIONS_PATH as Route} className="underline underline-offset-4">
              Integrations ▸ APIs/Keys/OAuth
            </Link>
            .
          </>
        }
      >
        <p className="text-sm text-foreground-muted">
          A month closes at the first rollup after it ends; later counters stay unbilled (PRD §12
          q753), and the tier in force at that rollup prices the whole month (q755).
        </p>
      </Panel>

      <Panel
        title="SDK licences"
        description="The engines licensed to a partner's own servers: a licence, its jsk_ keys, per-engine usage and its bills. Read and written with the keys this page asks (PRD §12 q1188); a licence key never reaches the data gateway (ADR-172)."
      >
        <p className="text-sm">
          <Link href={SDK_LICENCES_PATH as Route} className="underline underline-offset-4">
            Open SDK licences
          </Link>{' '}
          ·{' '}
          <Link href={SDK_INVOICES_PATH as Route} className="underline underline-offset-4">
            SDK bills
          </Link>
        </p>
      </Panel>

      <Panel
        title="Invoices"
        description="One per closed application-month, newest first. Read only."
      >
        <nav aria-label="Filter invoices" className="mb-3 flex flex-wrap gap-3 text-sm">
          {[undefined, ...API_INVOICE_STATUSES].map((value) => (
            <Link
              key={value ?? 'all'}
              href={
                (value === undefined
                  ? API_PLANS_PATH
                  : `${API_PLANS_PATH}?invoiceStatus=${value}`) as Route
              }
              aria-current={value === invoiceStatus ? 'page' : undefined}
              className={value === invoiceStatus ? 'font-medium' : 'underline underline-offset-4'}
            >
              {value ?? 'every status'}
            </Link>
          ))}
        </nav>
        <InvoicesTable invoices={invoices} />
      </Panel>

      <Panel
        title="Abuse findings"
        description="Burst and scrape, per application and UTC day. Each is filed with Trust & Safety once and decided there."
      >
        <DetectionsTable detections={detections} />
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={SETTINGS_KEYS}
        emptyMessage="None of the public API keys is catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
