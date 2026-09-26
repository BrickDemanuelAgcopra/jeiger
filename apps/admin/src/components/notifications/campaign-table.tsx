/**
 * Email and push campaigns as a table (P90e · TASK-090e) — counts only, never
 * people: the platform keeps no list of who a campaign reached beyond the
 * delivery log (ADR-117 §4).
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import type { MarketingCampaign, MarketingCampaignStatus } from '@jeiger/contracts';

import { DataTable } from '@/components/table';
import { CHANNEL_LABELS, STATUS_LABELS, campaignPath, placeLabel } from '@/lib/campaigns';

const STATUS_TONE: Readonly<
  Record<MarketingCampaignStatus, 'success' | 'neutral' | 'warning' | 'danger'>
> = {
  queued: 'neutral',
  sending: 'warning',
  sent: 'success',
  failed: 'danger',
};

export function CampaignStatusBadge({
  status,
}: {
  readonly status: MarketingCampaignStatus;
}): React.JSX.Element {
  return (
    <Badge tone={STATUS_TONE[status]} size="sm">
      {STATUS_LABELS[status]}
    </Badge>
  );
}

export function CampaignTable({
  campaigns,
  empty,
}: {
  readonly campaigns: readonly MarketingCampaign[];
  readonly empty: React.ReactNode;
}): React.JSX.Element {
  return (
    <DataTable
      caption="Email and push campaigns"
      columns={[
        { key: 'title', header: 'Title' },
        { key: 'place', header: 'Place' },
        { key: 'channels', header: 'Channels' },
        { key: 'status', header: 'Status' },
        { key: 'consenting', header: 'Opted in at send', numeric: true },
        { key: 'addressed', header: 'Addressed', numeric: true },
        { key: 'sentAt', header: 'Sent', mono: true },
      ]}
      rows={campaigns.map((campaign) => ({
        key: campaign.id,
        cells: {
          title: (
            <Link href={campaignPath(campaign.id) as Route} className="text-link hover:underline">
              {campaign.title}
            </Link>
          ),
          place: placeLabel(campaign.place),
          channels: campaign.channels.map((channel) => CHANNEL_LABELS[channel]).join(' · '),
          status: <CampaignStatusBadge status={campaign.status} />,
          consenting: campaign.consentingAtSend,
          addressed: campaign.addressed,
          sentAt: campaign.createdAt,
        },
      }))}
      empty={empty}
    />
  );
}
