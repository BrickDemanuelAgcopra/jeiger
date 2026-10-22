/**
 * §40 Advertising ▸ Attribution (P101j · `ADS-3` over P101d; feature map §26
 * Super Admin "offline attribution, tracking numbers"; ADR-144).
 *
 * `permission.ad.read`, read-only. One organization is chosen by a GET form
 * over the organization list (P101f's picker): its tracking numbers — each
 * forwarding calls to one location and counted against the campaign that
 * showed it — and its enterprise campaigns, each opening its offline figures
 * (API conversions, Store Visits, calls) by campaign day. Nothing here names
 * a converter or a caller, because nothing stored does. Revenue attribution
 * (which stream earned a charge) is Monetization ▸ Revenue Streams.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { z } from 'zod';

import { SettingsScreen } from '@/components/config/settings-screen';
import { AdsSwitches } from '@/components/enterprise-ads/ads-switches';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { AD_CONSOLES } from '@/lib/ad-consoles';
import {
  ATTRIBUTION_PATH,
  ENTERPRISE_ADS_FLAGS,
  attributionPath,
} from '@/lib/enterprise-ads-consoles';
import { can } from '@/lib/operator';
import { adCampaignPage } from '@/lib/server/advertising';
import { listConfig } from '@/lib/server/config';
import { trackingNumbers } from '@/lib/server/enterprise-ads';
import { listFlags } from '@/lib/server/flags';
import { listOrganizations, organizationLocations } from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Attribution' };

export default async function AttributionPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const chosen = z.uuid().safeParse(params['organizationId']);
  const organizationId = chosen.success ? chosen.data : undefined;

  const [session, list, numbers, campaigns, locations, flags, settings] = await Promise.all([
    currentSession(),
    listOrganizations({ status: undefined, cursor: undefined, limit: 100 }),
    organizationId === undefined ? Promise.resolve(undefined) : trackingNumbers({ organizationId }),
    organizationId === undefined
      ? Promise.resolve(undefined)
      : adCampaignPage({ kind: 'enterprise', limit: 100, offset: 0 }),
    organizationId === undefined
      ? Promise.resolve(undefined)
      : organizationLocations(organizationId),
    listFlags(),
    listConfig(),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');
  const organizations = (list.ok ? list.data.items : []).filter(
    (organization) => organization.status !== 'closed',
  );
  const locationName = new Map(
    (locations?.ok === true ? locations.data.items : []).map((location) => [
      location.businessId,
      location.businessName ?? 'A listing that no longer exists',
    ]),
  );
  const own =
    campaigns?.ok === true
      ? campaigns.data.items.filter(
          (campaign) =>
            campaign.owner?.type === 'organization' && campaign.owner.id === organizationId,
        )
      : [];
  const campaignName = new Map(own.map((campaign) => [campaign.id, campaign.name]));

  return (
    <>
      <PageHeader
        title="Attribution"
        description="Enterprise campaigns’ offline figures — the Conversion API, Store Visits and tracked calls — and the tracking numbers that count calls. Reading needs permission.ad.read."
      />

      <Panel title="Organization">
        <form
          method="get"
          action={ATTRIBUTION_PATH}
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
            Show
          </button>
        </form>
      </Panel>

      {organizationId === undefined ? null : (
        <>
          <Panel
            title="Enterprise campaigns"
            description="Each opens its offline figures by campaign day."
          >
            {campaigns === undefined || !campaigns.ok ? (
              <ReadNotice reason={campaigns?.ok === false ? campaigns.reason : 'unavailable'} />
            ) : (
              <DataTable
                caption="Enterprise campaigns"
                columns={[
                  { key: 'name', header: 'Campaign' },
                  { key: 'product', header: 'Product' },
                  { key: 'status', header: 'Status' },
                ]}
                rows={own.map((campaign) => ({
                  key: campaign.id,
                  cells: {
                    name: (
                      <Link
                        href={attributionPath(campaign.id) as Route}
                        className="text-link underline underline-offset-2"
                        data-testid={`attribution-link-${campaign.id}`}
                      >
                        {campaign.name}
                      </Link>
                    ),
                    product: campaign.enterpriseProduct ?? '—',
                    status: campaign.status,
                  },
                }))}
                empty={<EmptyNotice>This organization has no enterprise campaign.</EmptyNotice>}
              />
            )}
          </Panel>

          <Panel
            title="Tracking numbers"
            description="Each forwards calls to one location and counts them against the campaign that showed it. A released number answers nobody."
          >
            {numbers === undefined || !numbers.ok ? (
              <ReadNotice reason={numbers?.ok === false ? numbers.reason : 'unavailable'} />
            ) : (
              <DataTable
                caption="Tracking numbers"
                columns={[
                  { key: 'number', header: 'Number', mono: true },
                  { key: 'location', header: 'Rings' },
                  { key: 'campaign', header: 'Campaign' },
                  { key: 'provider', header: 'Provider' },
                  { key: 'state', header: 'State' },
                ]}
                rows={numbers.data.items.map((number) => ({
                  key: number.id,
                  cells: {
                    number: number.number,
                    location: locationName.get(number.businessId) ?? 'A location',
                    campaign: campaignName.get(number.campaignId) ?? 'A campaign',
                    provider: number.provider,
                    state:
                      number.releasedAt === null
                        ? `Active since ${number.createdAt.slice(0, 10)}`
                        : `Released ${number.releasedAt.slice(0, 10)}`,
                  },
                }))}
                empty={<EmptyNotice>This organization has no tracking number.</EmptyNotice>}
              />
            )}
          </Panel>
        </>
      )}

      <AdsSwitches
        title="Whether anything offline is credited"
        description="A flag asked in the service at every act that begins something; the routes already ask enterprise.ads."
        flags={flags}
        flagKeys={ENTERPRISE_ADS_FLAGS.filter((entry) => entry.key === 'ads_offline_attribution')}
        features={[]}
      />

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        keys={[...AD_CONSOLES.attribution.keys]}
        emptyMessage="ads.offline_attribution is not catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
