/**
 * Advertising ▸ Advertisers (`ADS-1`; feature map §26 row "Campaigns":
 * "billing"; P95 · TASK-095).
 *
 * `GET /admin/ads/advertisers` — every business that buys auction campaigns on
 * postpaid credit, and its standing. `past_due` is a business whose daily
 * invoice was declined: its campaigns stop serving until it pays (PRD §12
 * q501, q516). An **organizer** buying an Event Boost is not an advertiser — a
 * person pays prepaid, on-session, and has no row here (P87a).
 *
 * `hasPaymentMethod` is always `false` on this route, deliberately: whether a
 * card is saved is the billing member's business, not the console's. The
 * column is not drawn rather than drawn as a misleading "no".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Select } from '@jeiger/ui';
import { AD_ADVERTISER_STATUSES } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one, pageHref } from '@/components/pager';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { advertiserPath } from '@/lib/ad-consoles';
import { offsetOf } from '@/lib/page-queues';
import { adAdvertisers } from '@/lib/server/advertising';

export const metadata: Metadata = { title: 'Advertisers' };

const PATH = '/advertising/advertisers';
const PAGE_SIZE = 50;

export default async function AdvertisersPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = AD_ADVERTISER_STATUSES.find((value) => value === one(params['status']));
  const offset = offsetOf(one(params['offset']));
  const advertisers = await adAdvertisers({ status, offset, limit: PAGE_SIZE });

  return (
    <>
      <PageHeader
        title="Advertisers"
        description="Businesses that run auction campaigns on credit, and whether their billing is in good standing."
      />
      <Panel
        title="Advertisers"
        description={
          advertisers.ok
            ? pageSummary(advertisers.data.items.length, advertisers.data.total, 'advertisers')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Standing"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...AD_ADVERTISER_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {advertisers.ok ? (
          <>
            <DataTable
              caption="Advertisers and their billing standing"
              empty={
                status === undefined
                  ? 'No business has started advertising.'
                  : 'No advertiser is in that standing.'
              }
              columns={[
                { key: 'business', header: 'Business', mono: true },
                { key: 'standing', header: 'Standing' },
                { key: 'billing', header: 'Billed to', mono: true },
                { key: 'since', header: 'Since', mono: true },
                { key: 'campaigns', header: 'Campaigns' },
                { key: 'credits', header: 'Credits' },
              ]}
              rows={advertisers.data.items.map((advertiser) => ({
                key: advertiser.businessId,
                cells: {
                  business: advertiser.businessId,
                  standing:
                    advertiser.status === 'past_due' ? (
                      <Badge tone="danger" size="sm">
                        past due — not serving
                      </Badge>
                    ) : (
                      <Badge size="sm">active</Badge>
                    ),
                  billing: advertiser.billingUserId ?? <Dash />,
                  since: advertiser.createdAt.slice(0, 10),
                  campaigns: (
                    <Link
                      href={
                        pageHref(
                          '/advertising/campaigns',
                          { status: 'all', businessId: advertiser.businessId },
                          0,
                        ) as Route
                      }
                      className="text-link underline underline-offset-2"
                    >
                      Campaigns
                    </Link>
                  ),
                  // TASK-320 · the advertiser's ad credits: read, grant, take back.
                  credits: (
                    <Link
                      href={advertiserPath(advertiser.businessId) as Route}
                      className="text-link underline underline-offset-2"
                      aria-label={`Credits of ${advertiser.businessId}`}
                    >
                      Credits
                    </Link>
                  ),
                },
              }))}
            />
            <Pager
              path={PATH}
              params={{ status }}
              offset={offset}
              shown={advertisers.data.items.length}
              total={advertisers.data.total}
              pageSize={PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={advertisers.reason} />
        )}
      </Panel>
      <p className="text-sm text-foreground-muted">
        Invoices are raised daily for completed local days and charged to the billing member&rsquo;s
        card; a decline makes the advertiser past due and stops every campaign until it pays. An
        organizer&rsquo;s Event Boost is paid up front and has no advertiser row.
      </p>
    </>
  );
}
