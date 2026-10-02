/**
 * One enterprise contract (P101j · `ADS-3` over P101c). `permission.ad.read`
 * reads it; while it is **offered** it may be changed in place, and while it is
 * offered or active it may be ended with a note — both `permission.ad.manage`,
 * audited. An accepted contract is not edited: its invoices were raised under
 * its terms, so it is ended and a new one offered.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { ContractForm } from '@/components/enterprise-ads/contract-form';
import { ContractEndForm } from '@/components/enterprise-ads/decision-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  AD_MANAGE,
  CONTRACT_STATUS_MEANING,
  ENTERPRISE_ADS_OUTCOME_TEXT,
  ENTERPRISE_ADS_PATH,
  PRICING_LABELS,
  PRODUCT_LABELS,
  amountText,
  contractEditable,
  enterpriseAdsOutcomeOf,
} from '@/lib/enterprise-ads-consoles';
import { organizationPath } from '@/lib/organization-consoles';
import { can } from '@/lib/operator';
import { readContract } from '@/lib/server/enterprise-ads';
import { organizationLocations, readOrganization } from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Contract' };

export default async function ContractPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ contractId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ contractId }, query] = await Promise.all([params, searchParams]);
  const [session, read] = await Promise.all([currentSession(), readContract(contractId)]);
  if (!read.ok && read.reason === 'not_found') notFound();
  if (!read.ok) {
    return (
      <>
        <PageHeader title="Contract" />
        <ReadNotice reason={read.reason} />
      </>
    );
  }
  const contract = read.data;
  const [organization, locations] = await Promise.all([
    readOrganization(contract.organizationId),
    organizationLocations(contract.organizationId),
  ]);
  const canManage = session !== undefined && can(session, AD_MANAGE);
  const done = enterpriseAdsOutcomeOf(query['done']);
  const locationName = new Map(
    (locations.ok ? locations.data.items : []).map((location) => [
      location.businessId,
      location.businessName ?? 'A listing that no longer exists',
    ]),
  );
  const money = (minor: number | null): string =>
    minor === null ? '—' : `${amountText(minor, contract.currency)} ${contract.currency}`;
  const name = organization.ok ? organization.data.name : 'An organization that was closed';

  return (
    <>
      <PageHeader
        title={`Contract for ${name}`}
        description={CONTRACT_STATUS_MEANING[contract.status]}
      />
      <p className="flex gap-4 text-sm">
        <Link
          href={ENTERPRISE_ADS_PATH as Route}
          className="text-link underline underline-offset-2"
        >
          All contracts
        </Link>
        <Link
          href={organizationPath(contract.organizationId) as Route}
          className="text-link underline underline-offset-2"
        >
          The organization
        </Link>
      </p>
      {done === undefined ? null : (
        <output
          className="block text-sm text-success"
          data-testid="enterprise-ads-done"
          data-outcome={done}
        >
          {ENTERPRISE_ADS_OUTCOME_TEXT[done]}
        </output>
      )}

      <Panel
        title="Terms"
        actions={
          <Badge
            tone={contract.status === 'active' ? 'success' : 'neutral'}
            data-testid="contract-status"
            data-status={contract.status}
          >
            {contract.status}
          </Badge>
        }
      >
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-foreground-muted">Term</dt>
            <dd>
              {contract.startsOn} – {contract.endsOn ?? 'until ended'}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">Invoicing</dt>
            <dd>
              {contract.invoicePeriod}, net {contract.netDays} days
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">Currency and clock</dt>
            <dd>
              {contract.currency} · {contract.timezone}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">Billing</dt>
            <dd>
              {contract.billingStatus === 'past_due' ? 'Past due' : 'In good standing'}
              {contract.acceptedAt === null
                ? ' · not yet accepted'
                : ` · accepted ${contract.acceptedAt.slice(0, 10)}`}
            </dd>
          </div>
          {contract.note === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">Note</dt>
              <dd>{contract.note}</dd>
            </div>
          )}
          {contract.endNote === null ? null : (
            <div className="sm:col-span-3">
              <dt className="text-foreground-muted">Ended because</dt>
              <dd data-testid="contract-end-note">{contract.endNote}</dd>
            </div>
          )}
        </dl>
        <div className="mt-4">
          <DataTable
            caption="Lines"
            columns={[
              { key: 'product', header: 'Product' },
              { key: 'pricing', header: 'Pricing' },
              { key: 'price', header: 'Price', numeric: true },
              { key: 'cap', header: 'Daily cap', numeric: true },
              { key: 'covers', header: 'Covers' },
            ]}
            rows={contract.lines.map((line) => ({
              key: line.id,
              cells: {
                product: PRODUCT_LABELS[line.product],
                pricing: PRICING_LABELS[line.pricing],
                price: money(line.priceMinor),
                cap: money(line.dailyCapMinor),
                covers:
                  line.locationIds.length === 0
                    ? 'Every active location'
                    : line.locationIds
                        .map((id) => locationName.get(id) ?? 'A listing that left')
                        .join(', '),
              },
            }))}
            empty={<EmptyNotice>No lines.</EmptyNotice>}
          />
        </div>
      </Panel>

      {contractEditable(contract.status) && canManage && locations.ok ? (
        <Panel title="Change the offer" description="Saving replaces the terms and every line.">
          <ContractForm
            key={contract.updatedAt}
            organizationId={contract.organizationId}
            locations={locations.data.items
              .filter((location) => location.status === 'active')
              .map((location) => ({
                id: location.businessId,
                label: [location.businessName ?? location.businessId, location.storeCode]
                  .filter((part): part is string => part !== null)
                  .join(' · '),
              }))}
            contract={contract}
            zones={Intl.supportedValuesOf('timeZone')}
            csrfField={<CsrfField />}
          />
        </Panel>
      ) : null}

      <Panel title={contract.status === 'offered' ? 'Withdraw' : 'End'}>
        <ContractEndForm
          contractId={contract.id}
          status={contract.status}
          canManage={canManage}
          csrfField={<CsrfField />}
        />
      </Panel>
    </>
  );
}
