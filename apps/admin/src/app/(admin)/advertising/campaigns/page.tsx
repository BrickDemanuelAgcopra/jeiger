/**
 * Advertising ▸ Campaigns (`ADS-1`, `ADS-2`; feature map §26 row "Campaigns":
 * "Campaign mgmt, budget limits, auction/ranking, moderation, tracking,
 * billing"; P79's routes, P95 · TASK-095).
 *
 * The review queue is `status=in_review`, oldest first — the default here,
 * because it is the one list somebody works through. Every other status is a
 * filter away. A row opens the campaign, where the decisions are: approve and
 * reject from the queue, suspend and reinstate once it serves, and its
 * quality. `ads.review_mode = auto` approves a paid promotion on payment and
 * leaves the queue to auction campaigns.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input, Select, formatMoney } from '@jeiger/ui';
import { AD_CAMPAIGN_KINDS, AD_CAMPAIGN_STATUSES } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { AD_CONSOLES } from '@/lib/ad-consoles';
import { offsetOf } from '@/lib/page-queues';
import { can } from '@/lib/operator';
import { adCampaignPage } from '@/lib/server/advertising';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Campaigns' };

const PATH = '/advertising/campaigns';
const PAGE_SIZE = 50;

export default async function CampaignsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const asked = one(params['status']);
  // No `status` is the review queue; `all` is every status.
  const status =
    asked === 'all'
      ? undefined
      : (AD_CAMPAIGN_STATUSES.find((value) => value === asked) ?? 'in_review');
  const kind = AD_CAMPAIGN_KINDS.find((value) => value === one(params['kind']));
  const businessId = one(params['businessId'])?.trim() || undefined;
  const offset = offsetOf(one(params['offset']));
  const [session, campaigns, settings] = await Promise.all([
    currentSession(),
    adCampaignPage({ status, kind, businessId, offset, limit: PAGE_SIZE }),
    listConfig(),
  ]);
  const queue = status === 'in_review';

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Every auction campaign and promotion. The review queue is what waits for a person; open a campaign to decide it."
      />
      <Panel
        title={
          queue ? 'Review queue' : status === undefined ? 'All campaigns' : `Campaigns: ${status}`
        }
        description={
          campaigns.ok
            ? pageSummary(campaigns.data.items.length, campaigns.data.total, 'campaigns')
            : undefined
        }
        actions={
          <form className="flex flex-wrap items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={asked === 'all' ? 'all' : (status ?? 'in_review')}
              options={[
                { value: 'all', label: '— any —' },
                ...AD_CAMPAIGN_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Select
              name="kind"
              label="Kind"
              defaultValue={kind ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...AD_CAMPAIGN_KINDS.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="businessId" label="Business" defaultValue={businessId ?? ''} mono />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {campaigns.ok ? (
          <>
            <DataTable
              caption={queue ? 'Campaigns waiting for review, oldest first' : 'Campaigns'}
              empty={queue ? 'Nothing is waiting for review.' : 'No campaign matched that filter.'}
              columns={[
                { key: 'name', header: 'Campaign' },
                { key: 'kind', header: 'Kind', mono: true },
                { key: 'owner', header: 'Bought by', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'money', header: 'Bid / price', numeric: true },
                { key: 'created', header: 'Created', mono: true },
              ]}
              rows={campaigns.data.items.map((campaign) => ({
                key: campaign.id,
                cells: {
                  name: (
                    <Link
                      href={`${PATH}/${campaign.id}` as Route}
                      className="text-link underline underline-offset-2"
                    >
                      {campaign.name}
                    </Link>
                  ),
                  kind: campaign.kind,
                  owner:
                    campaign.owner === null
                      ? 'erased account'
                      : `${campaign.owner.type} ${campaign.owner.id}`,
                  status: (
                    <Badge mono size="sm">
                      {campaign.status}
                    </Badge>
                  ),
                  money:
                    campaign.priceMinor !== null ? (
                      formatMoney(campaign.priceMinor, campaign.currency)
                    ) : campaign.bidMinor !== null ? (
                      `${formatMoney(campaign.bidMinor, campaign.currency)} ${campaign.bidModel ?? ''}`
                    ) : (
                      <Dash />
                    ),
                  created: campaign.createdAt.slice(0, 16).replace('T', ' '),
                },
              }))}
            />
            <Pager
              path={PATH}
              params={{ status: asked, kind, businessId }}
              offset={offset}
              shown={campaigns.data.items.length}
              total={campaigns.data.total}
              pageSize={PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={campaigns.reason} />
        )}
      </Panel>
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={AD_CONSOLES.campaigns.keys}
        emptyMessage="The campaign rows are not in the catalogue this API serves."
      />
    </>
  );
}
