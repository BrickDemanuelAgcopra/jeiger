/**
 * Integrations ▸ APIs/Keys/OAuth (feature map §36 row 2, §39, §40; `INT-1`;
 * P91a's `/admin/api/*`; P91d · TASK-091d; ADR-118).
 *
 * Every public-API application a business has made — its tier, its pinned
 * version, and the two machines that can stop it: an administrator's
 * suspension (`status`) and an unpaid invoice (`billingStatus`, P91b), which
 * fail and are lifted separately (the P76 rule). Each row opens the
 * application's page, where its keys and OAuth clients are listed and revoked.
 *
 * Nothing here creates an application or a key: a business does that on its
 * developer portal (TASK-093), and a credential's secret is shown to it once.
 * The tiers they choose from are Monetization ▸ API Plans & Metering.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { API_APPLICATION_STATUSES, type ApiApplicationStatus } from '@jeiger/contracts';
import { z } from 'zod';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { API_PLANS_PATH, APPLICATIONS_PATH, apiOwnerOf, applicationPath } from '@/lib/api-plans';
import { apiApplications, apiPlans } from '@/lib/server/integrations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Integrations · APIs/Keys/OAuth' };

const PAGE = 50;

export default async function ApisKeysOauthPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const status = (API_APPLICATION_STATUSES as readonly unknown[]).includes(query['status'])
    ? (query['status'] as ApiApplicationStatus)
    : undefined;
  const business = z.uuid().safeParse(query['businessId']);
  const businessId = business.success ? business.data : undefined;
  const offsetParam = Number(query['offset']);
  const offset = Number.isSafeInteger(offsetParam) && offsetParam > 0 ? offsetParam : 0;

  const [session, applications, plans] = await Promise.all([
    currentSession(),
    apiApplications({ status, businessId, offset }),
    apiPlans(),
  ]);
  if (session === undefined) notFound();
  const tierName = new Map(plans.ok ? plans.data.map((plan) => [plan.id, plan.name]) : []);

  const next = new URLSearchParams({
    ...(status === undefined ? {} : { status }),
    ...(businessId === undefined ? {} : { businessId }),
    offset: String(offset + PAGE),
  });

  return (
    <>
      <PageHeader
        title="APIs/Keys/OAuth"
        description="The applications businesses have made on the public API, and the keys and OAuth clients each holds. Businesses create them on their developer portal; here they are read, suspended and revoked."
      />

      <Panel
        title="Applications"
        description={
          <>
            Newest first. The tiers they are on are edited at{' '}
            <Link href={API_PLANS_PATH as Route} className="underline underline-offset-4">
              Monetization ▸ API Plans & Metering
            </Link>
            .
          </>
        }
      >
        <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
          <Select
            name="status"
            label="Status"
            defaultValue={status ?? ''}
            options={[
              { value: '', label: 'Any' },
              ...API_APPLICATION_STATUSES.map((value) => ({ value, label: value })),
            ]}
          />
          <Input
            name="businessId"
            label="Business id"
            mono
            defaultValue={businessId ?? ''}
            containerClassName="min-w-72"
          />
          <Button type="submit" size="sm" variant="secondary">
            Filter
          </Button>
        </form>
        {applications.ok ? (
          <div className="space-y-2">
            <p className="text-sm text-foreground-muted">
              {pageSummary(applications.data.items.length, applications.data.total, 'applications')}
            </p>
            <DataTable
              caption="Public API applications: whose, on which tier and version, and whether they are served."
              empty="No business has made an application that matches."
              columns={[
                { key: 'name', header: 'Application' },
                { key: 'owner', header: 'Owner', mono: true },
                { key: 'tier', header: 'Tier' },
                { key: 'version', header: 'Version', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'billing', header: 'Billing' },
                { key: 'created', header: 'Made', mono: true },
              ]}
              rows={applications.data.items.map((application) => ({
                key: application.id,
                cells: {
                  name: (
                    <Link
                      href={applicationPath(application.id) as Route}
                      className="underline underline-offset-4"
                    >
                      {application.name}
                    </Link>
                  ),
                  owner: `${apiOwnerOf(application).label} ${apiOwnerOf(application).id}`,
                  tier: tierName.get(application.apiPlanId) ?? (
                    <span className="font-mono text-xs">{application.apiPlanId}</span>
                  ),
                  version: application.apiVersion,
                  status:
                    application.status === 'active' ? (
                      <Badge size="sm">active</Badge>
                    ) : (
                      <Badge size="sm" tone="danger">
                        suspended
                      </Badge>
                    ),
                  billing:
                    application.billingStatus === 'current' ? (
                      <span className="text-foreground-muted">current</span>
                    ) : (
                      <Badge size="sm" tone="warning">
                        past due
                      </Badge>
                    ),
                  created: application.createdAt.slice(0, 10),
                },
              }))}
            />
            <p className="flex gap-4 text-sm">
              {offset === 0 ? null : (
                <Link href={APPLICATIONS_PATH as Route} className="underline underline-offset-4">
                  First page
                </Link>
              )}
              {offset + applications.data.items.length >= applications.data.total ? null : (
                <Link
                  href={`${APPLICATIONS_PATH}?${next.toString()}` as Route}
                  className="underline underline-offset-4"
                >
                  Next page
                </Link>
              )}
            </p>
          </div>
        ) : (
          <ReadNotice reason={applications.reason} />
        )}
      </Panel>
    </>
  );
}
