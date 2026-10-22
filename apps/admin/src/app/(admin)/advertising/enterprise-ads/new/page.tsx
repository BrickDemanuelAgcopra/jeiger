/**
 * Offer an organization an enterprise contract (P101j · `ADS-3` over P101c's
 * `POST /admin/ads/contracts`). `permission.ad.manage`.
 *
 * The organization is chosen first, by a GET form over the organization list
 * (P101f's picker), because a line names that organization's own locations;
 * only an active organization is offered. One open contract per organization
 * (q976): an organization with an offer or an active contract is refused
 * `contract_open`, and the existing one is changed or ended instead.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { z } from 'zod';

import { CsrfField } from '@/components/csrf-field';
import { ContractForm } from '@/components/enterprise-ads/contract-form';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { AD_MANAGE, ENTERPRISE_ADS_PATH, NEW_CONTRACT_PATH } from '@/lib/enterprise-ads-consoles';
import { can } from '@/lib/operator';
import { listOrganizations, organizationLocations } from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Offer a contract' };

export default async function NewContractPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const chosen = z.uuid().safeParse(params['organizationId']);
  const organizationId = chosen.success ? chosen.data : undefined;

  const [session, list, locations] = await Promise.all([
    currentSession(),
    listOrganizations({ status: 'active', cursor: undefined, limit: 100 }),
    organizationId === undefined
      ? Promise.resolve(undefined)
      : organizationLocations(organizationId),
  ]);
  const canManage = session !== undefined && can(session, AD_MANAGE);
  const organizations = list.ok ? list.data.items : [];
  const chosenOrganization = organizations.find(
    (organization) => organization.id === organizationId,
  );

  return (
    <>
      <PageHeader
        title="Offer a contract"
        description="Whole months, one line per product, each priced the ways the product may be sold. The organization’s billing member accepts it from their console."
      />
      <p>
        <Link
          href={ENTERPRISE_ADS_PATH as Route}
          className="text-sm text-link underline underline-offset-2"
        >
          All contracts
        </Link>
      </p>
      {!canManage ? (
        <Panel title="Offer a contract">
          <p className="text-sm text-foreground-muted">
            Offering a contract needs <code>permission.ad.manage</code>.
          </p>
        </Panel>
      ) : (
        <>
          <Panel title="Organization">
            <form
              method="get"
              action={NEW_CONTRACT_PATH}
              className="flex flex-wrap items-end gap-2"
              aria-label="Choose an organization"
            >
              <div className="space-y-1 text-sm">
                <label htmlFor="organization-picker" className="block type-label">
                  Organization
                </label>
                <select
                  id="organization-picker"
                  name="organizationId"
                  defaultValue={organizationId ?? ''}
                  className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
                >
                  <option value="">Choose…</option>
                  {organizations.map((organization) => (
                    <option key={organization.id} value={organization.id}>
                      {organization.name}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" className="rounded-md border border-border px-3 py-2 text-sm">
                Choose
              </button>
            </form>
          </Panel>
          {organizationId === undefined || chosenOrganization === undefined ? null : (
            <Panel title={`Terms for ${chosenOrganization.name}`}>
              {locations === undefined || !locations.ok ? (
                <ReadNotice reason={locations?.ok === false ? locations.reason : 'unavailable'} />
              ) : (
                <ContractForm
                  organizationId={organizationId}
                  locations={locations.data.items
                    .filter((location) => location.status === 'active')
                    .map((location) => ({
                      id: location.businessId,
                      label: [location.businessName ?? location.businessId, location.storeCode]
                        .filter((part): part is string => part !== null)
                        .join(' · '),
                    }))}
                  zones={Intl.supportedValuesOf('timeZone')}
                  csrfField={<CsrfField />}
                />
              )}
            </Panel>
          )}
        </>
      )}
    </>
  );
}
