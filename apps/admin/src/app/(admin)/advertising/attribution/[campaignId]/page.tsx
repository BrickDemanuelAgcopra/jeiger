/**
 * One enterprise campaign's offline figures (P101j · `ADS-3` over P101d's
 * `GET /admin/ads/campaigns/:id/attribution`; ADR-144). `permission.ad.read`.
 *
 * By **campaign day** — the campaign's own zone, which is what its figures
 * are keyed by: a conversion on the day of the click it was credited to, a
 * call on the day it rang. Counts only; nothing here names a converter or a
 * caller. The default range is the last fourteen campaign days, read from the
 * clock only after the query string (P89c).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Button, Input } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { ATTRIBUTION_PATH, attributionRangeOf } from '@/lib/enterprise-ads-consoles';
import { adCampaign } from '@/lib/server/advertising';
import { campaignAttribution } from '@/lib/server/enterprise-ads';

export const metadata: Metadata = { title: 'Campaign attribution' };

export default async function CampaignAttributionPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ campaignId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ campaignId }, query] = await Promise.all([params, searchParams]);
  const campaign = await adCampaign(campaignId);
  if (!campaign.ok && campaign.reason === 'not_found') notFound();
  if (!campaign.ok) {
    return (
      <>
        <PageHeader title="Campaign attribution" />
        <ReadNotice reason={campaign.reason} />
      </>
    );
  }
  const item = campaign.data.campaign;
  const range = attributionRangeOf(query['from'], query['to'], new Date(), item.timezone);
  const report = await campaignAttribution(campaignId, range);
  const back =
    item.owner?.type === 'organization'
      ? `${ATTRIBUTION_PATH}?organizationId=${encodeURIComponent(item.owner.id)}`
      : ATTRIBUTION_PATH;

  return (
    <>
      <PageHeader
        title={item.name}
        description={`Offline figures by campaign day, ${item.timezone} days, ${range.from} to ${range.to}.`}
      />
      <p>
        <Link href={back as Route} className="text-sm text-link underline underline-offset-2">
          Attribution
        </Link>
      </p>
      <Panel title="Range">
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Report range">
          <Input type="date" name="from" label="From" defaultValue={range.from} />
          <Input type="date" name="to" label="To" defaultValue={range.to} />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
      </Panel>
      {!report.ok ? (
        <ReadNotice reason={report.reason} />
      ) : (
        <>
          <Panel title="Totals">
            <dl className="grid gap-3 text-sm sm:grid-cols-4" data-testid="attribution-totals">
              <div>
                <dt className="text-foreground-muted">API conversions</dt>
                <dd className="tabular-nums">{report.data.totals.apiConversions}</dd>
              </div>
              <div>
                <dt className="text-foreground-muted">Store Visits</dt>
                <dd className="tabular-nums">{report.data.totals.storeVisits}</dd>
              </div>
              <div>
                <dt className="text-foreground-muted">Counter codes</dt>
                <dd className="tabular-nums">{report.data.totals.counterRedemptions}</dd>
              </div>
              <div>
                <dt className="text-foreground-muted">Calls</dt>
                <dd className="tabular-nums">{report.data.totals.calls}</dd>
              </div>
            </dl>
          </Panel>
          <Panel title="By day">
            <DataTable
              caption="Offline figures by day"
              columns={[
                { key: 'day', header: 'Day' },
                { key: 'api', header: 'API conversions', numeric: true },
                { key: 'visits', header: 'Store Visits', numeric: true },
                { key: 'counter', header: 'Counter codes', numeric: true },
                { key: 'calls', header: 'Calls', numeric: true },
              ]}
              rows={report.data.days.map((day) => ({
                key: day.day,
                cells: {
                  day: day.day,
                  api: day.apiConversions,
                  visits: day.storeVisits,
                  counter: day.counterRedemptions,
                  calls: day.calls,
                },
              }))}
              empty={<EmptyNotice>Nothing offline was credited in this range.</EmptyNotice>}
            />
          </Panel>
        </>
      )}
    </>
  );
}
