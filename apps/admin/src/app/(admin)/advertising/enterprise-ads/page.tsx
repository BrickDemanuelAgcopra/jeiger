/**
 * §40 Advertising ▸ Enterprise Ads (P101j · `ADS-3` over P101c; feature map
 * §39 "Enterprise contract manager, custom pricing, invoicing terms", §26 row
 * 4; ADR-143): every organization's contracts by status, the product
 * catalogue they are written from, and the switches that decide whether
 * anything serves.
 *
 * `permission.ad.read` reads it (the Read-only Auditor too); offering a
 * contract is `permission.ad.manage`. Accepting is the organization's billing
 * member's, from their own console — a contract charges somebody's card.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { AdsSwitches } from '@/components/enterprise-ads/ads-switches';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager } from '@/components/pager';
import { DataTable } from '@/components/table';
import {
  AD_MANAGE,
  CONTRACT_QUEUES,
  CONTRACT_STATUS_MEANING,
  ENTERPRISE_ADS_FEATURES,
  ENTERPRISE_ADS_FLAGS,
  ENTERPRISE_ADS_PATH,
  NEW_CONTRACT_PATH,
  PRICING_LABELS,
  PRODUCT_LABELS,
  contractPath,
  contractQueueOf,
} from '@/lib/enterprise-ads-consoles';
import { can } from '@/lib/operator';
import {
  ENTERPRISE_ADS_PAGE_SIZE,
  contractPage,
  enterpriseProducts,
} from '@/lib/server/enterprise-ads';
import { listFlags } from '@/lib/server/flags';
import { listOrganizations } from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Enterprise Ads' };

const QUEUE_LABELS = { '': 'All', offered: 'Offered', active: 'Active', ended: 'Ended' } as const;
const SERVING = {
  unit: 'A sponsored unit',
  suppression: 'Keeps other advertisers off the covered pages',
  none: 'A placeholder: serves nothing until an adapter exists, so it cannot be sold',
} as const;

function href(status: string): Route {
  return (status === '' ? ENTERPRISE_ADS_PATH : `${ENTERPRISE_ADS_PATH}?status=${status}`) as Route;
}

export default async function EnterpriseAdsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const queue = contractQueueOf(params['status']);
  const offset = Math.max(
    0,
    Number(typeof params['offset'] === 'string' ? params['offset'] : 0) || 0,
  );

  const [session, page, products, flags, organizations] = await Promise.all([
    currentSession(),
    contractPage({ status: queue === '' ? undefined : queue, offset }),
    enterpriseProducts(),
    listFlags(),
    listOrganizations({ status: undefined, cursor: undefined, limit: 100 }),
  ]);
  const canManage = session !== undefined && can(session, AD_MANAGE);
  const names = new Map(
    (organizations.ok ? organizations.data.items : []).map((organization) => [
      organization.id,
      organization.name,
    ]),
  );

  return (
    <>
      <PageHeader
        title="Enterprise Ads"
        description="Contracts offered to enterprise organizations: whole months, one line per product, each priced and capped. Reading needs permission.ad.read; offering, changing and ending need permission.ad.manage."
      />

      <Panel
        title="Contracts"
        actions={
          canManage ? (
            <Link
              href={NEW_CONTRACT_PATH as Route}
              className="text-sm text-link underline underline-offset-2"
            >
              Offer a contract
            </Link>
          ) : undefined
        }
      >
        <nav aria-label="Contract state" className="mb-4 flex flex-wrap gap-4 text-sm">
          {CONTRACT_QUEUES.map((status) => (
            <Link
              key={status}
              href={href(status)}
              aria-current={status === queue ? 'page' : undefined}
              className={
                status === queue
                  ? 'font-medium text-foreground'
                  : 'text-link underline underline-offset-2'
              }
            >
              {QUEUE_LABELS[status]}
            </Link>
          ))}
        </nav>
        {queue === '' ? null : (
          <p className="mb-3 text-sm text-foreground-muted">{CONTRACT_STATUS_MEANING[queue]}</p>
        )}
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : (
          <>
            <DataTable
              caption={`Contracts — ${QUEUE_LABELS[queue].toLowerCase()}`}
              columns={[
                { key: 'organization', header: 'Organization' },
                { key: 'status', header: 'Status' },
                { key: 'term', header: 'Term' },
                { key: 'lines', header: 'Lines' },
              ]}
              rows={page.data.items.map((contract) => ({
                key: contract.id,
                cells: {
                  organization: (
                    <Link
                      href={contractPath(contract.id) as Route}
                      className="text-link underline underline-offset-2"
                      data-testid={`contract-link-${contract.id}`}
                    >
                      {names.get(contract.organizationId) ?? 'An organization that was closed'}
                    </Link>
                  ),
                  status: (
                    <Badge tone={contract.status === 'active' ? 'success' : 'neutral'}>
                      {contract.status}
                      {contract.billingStatus === 'past_due' ? ' · past due' : ''}
                    </Badge>
                  ),
                  term: `${contract.startsOn} – ${contract.endsOn ?? 'until ended'}`,
                  lines: contract.lines.map((line) => PRODUCT_LABELS[line.product]).join(', '),
                },
              }))}
              empty={<EmptyNotice>No contract is in this state.</EmptyNotice>}
            />
            <Pager
              path={ENTERPRISE_ADS_PATH}
              params={{ status: queue === '' ? undefined : queue }}
              offset={offset}
              shown={page.data.items.length}
              total={page.data.total}
              pageSize={ENTERPRISE_ADS_PAGE_SIZE}
            />
          </>
        )}
      </Panel>

      <Panel
        title="Products"
        description="§26 row 4’s placements, from the catalogue every contract line is checked against."
      >
        {!products.ok ? (
          <ReadNotice reason={products.reason} />
        ) : (
          <DataTable
            caption="Enterprise products"
            columns={[
              { key: 'product', header: 'Product' },
              { key: 'serving', header: 'What it does' },
              { key: 'placement', header: 'Placement' },
              { key: 'pricing', header: 'Sold' },
            ]}
            rows={products.data.items.map((item) => ({
              key: item.product,
              cells: {
                product: PRODUCT_LABELS[item.product],
                serving: SERVING[item.serving],
                placement: item.placement ?? '—',
                pricing:
                  item.pricing.length === 0
                    ? 'Not sold'
                    : item.pricing.map((pricing) => PRICING_LABELS[pricing]).join(', '),
              },
            }))}
            empty={<EmptyNotice>No products are catalogued.</EmptyNotice>}
          />
        )}
      </Panel>

      <AdsSwitches
        title="Whether anything serves"
        description="Enterprise advertising is a flag and a plan cell, each asked by can() of the organization member who acts."
        flags={flags}
        flagKeys={ENTERPRISE_ADS_FLAGS.filter((entry) => entry.key === 'enterprise_ads')}
        features={ENTERPRISE_ADS_FEATURES}
      />
    </>
  );
}
