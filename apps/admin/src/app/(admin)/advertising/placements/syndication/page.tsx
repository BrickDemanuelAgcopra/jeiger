/**
 * Advertising ▸ Placements ▸ Syndication (TASK-106n · `MON-3`; feature map
 * §39 "Syndicated / off-platform advertising": "third-party network
 * integrations, revenue-share with networks, syndication reporting"; ADR-166
 * §1, §3). §40 gives syndication no node, so it is a page under Placements,
 * linked from it (the P55 rule).
 *
 * - **The switch and the share** — the `ads_syndication` flag (off withdraws
 *   everything, q1127) and the `ad_syndication_share` row keyed on a network,
 *   written on Revenue Streams; the gross is invoiced nightly with the auction (TASK-106k).
 * - **Networks** — add a draft, activate only when its adapter is installed
 *   (none ships, q1125), retire for good, rename, change a draft's adapter.
 * - **The report** — gross, the network's share and net by network and UTC
 *   day, with unpriced campaign-days counted.
 *
 * Reads ask `permission.ad.read`; every write `permission.ad.manage`.
 */

import { connection } from 'next/server';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, formatMoney } from '@jeiger/ui';

import { NetworkControls, NetworkForm } from '@/components/ad-inventory/forms';
import { CsrfField } from '@/components/csrf-field';
import { FlagStates, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import {
  AD_INVENTORY_OUTCOMES,
  NETWORK_STATUS_TONES,
  PLACEMENTS_PATH,
  REPORT_MAX_DAYS,
  SYNDICATION_PATH,
  adInventoryOutcomeOf,
  reportWindowOf,
} from '@/lib/ad-inventory-consoles';
import { REVENUE_STREAMS_PATH } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import { COMMISSIONS_PATH } from '@/lib/partner-consoles';
import { listNetworks, syndicationReport } from '@/lib/server/ad-inventory';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Syndication' };

function noManage(what: string): React.JSX.Element {
  return (
    <output className="block text-sm text-foreground-muted">
      {what} needs <Key>permission.ad.manage</Key>, which you do not hold.
    </output>
  );
}

export default async function SyndicationPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  await connection();
  const outcome = adInventoryOutcomeOf(params['done']);
  const window = reportWindowOf(params['from'], params['to'], new Date());
  const networkId = typeof params['networkId'] === 'string' ? params['networkId'] : undefined;
  const [session, networks, report, flags] = await Promise.all([
    currentSession(),
    listNetworks(),
    syndicationReport({
      from: window.from,
      to: window.to,
      ...(networkId !== undefined && /^[0-9a-f-]{36}$/u.test(networkId) ? { networkId } : {}),
    }),
    listFlags(),
  ]);
  const canManage = can(session, 'permission.ad.manage');

  return (
    <>
      <PageHeader
        title="Syndication"
        description="Opted-in auction campaigns carried to third-party ad networks. A network reports delivery and gross; it keeps a share, and the rest is JEIGER's."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={PLACEMENTS_PATH as Route}>
          Back to Placements
        </Link>
      </p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {AD_INVENTORY_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="The switch and the share">
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>
            <Key>ads_syndication</Key> off: nothing is opted in or synced, and the minutely sweep
            withdraws every campaign already at a network (PRD §12 q1127).
          </li>
          <li>
            A network keeps the <Key>ad_syndication_share</Key> fee row keyed on its id, fixed per
            campaign-day and never more than the gross — written on{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={REVENUE_STREAMS_PATH as Route}
            >
              Revenue Streams
            </Link>{' '}
            with the network&rsquo;s id in <em>Partner id</em> (see{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={COMMISSIONS_PATH as Route}
            >
              Commissions &amp; Rev-Share
            </Link>
            ). A day with no row is unpriced: share 0.
          </li>
          <li>
            Each night the advertiser is invoiced the gross a network reported, by difference when a
            day is restated (a restatement downwards is netted, never refunded). The share is
            recorded as owed on that invoice and settled with the network off-platform.
          </li>
        </ul>
      </Panel>
      <FlagStates flags={['ads_syndication']} result={flags} />

      <Panel
        title="Networks"
        description="draft → active → retired. A network activates only when its adapter is installed in this deployment; none ships (q1125). GET /admin/ads/networks."
      >
        {networks.ok ? (
          <>
            <p className="mb-3 text-sm text-foreground-muted">
              Installed adapters:{' '}
              {networks.data.adapters.length === 0 ? 'none' : networks.data.adapters.join(', ')}.
            </p>
            <DataTable
              caption="Ad networks"
              columns={[
                { key: 'name', header: 'Network' },
                { key: 'key', header: 'Key', mono: true },
                { key: 'adapter', header: 'Adapter', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'id', header: 'Id (the fee row’s partner id)', mono: true },
                ...(canManage ? [{ key: 'act' as const, header: 'Change' }] : []),
              ]}
              rows={networks.data.items.map((network) => ({
                key: network.id,
                cells: {
                  name: network.name,
                  key: network.key,
                  adapter: `${network.adapter}${network.adapterRegistered ? '' : ' (not installed)'}`,
                  status: (
                    <Badge size="sm" mono tone={NETWORK_STATUS_TONES[network.status]}>
                      {network.status}
                    </Badge>
                  ),
                  id: network.id,
                  act: <NetworkControls network={network} csrfField={<CsrfField />} />,
                },
              }))}
              empty="No network has been added."
            />
          </>
        ) : (
          <ReadNotice reason={networks.reason} />
        )}
        <div className="mt-4">
          {canManage ? (
            <NetworkForm
              adapters={networks.ok ? networks.data.adapters : []}
              csrfField={<CsrfField />}
            />
          ) : (
            noManage('Adding or changing a network')
          )}
        </div>
      </Panel>

      <Panel
        title="Report"
        description={`By network and UTC day, at most ${REPORT_MAX_DAYS} days. GET /admin/ads/syndication/report.`}
      >
        <form
          method="get"
          action={SYNDICATION_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Report window"
        >
          {(['from', 'to'] as const).map((name) => (
            <div key={name} className="grid gap-1.5">
              <label htmlFor={`report-${name}`} className="type-caption text-foreground-muted">
                {name === 'from' ? 'From (UTC day)' : 'To (UTC day)'}
              </label>
              <input
                id={`report-${name}`}
                name={name}
                type="date"
                defaultValue={window[name]}
                className="h-9 rounded-card border border-border bg-surface px-2 font-mono text-sm"
              />
            </div>
          ))}
          <FilterSelect
            id="report-network"
            name="networkId"
            label="Network"
            value={networkId}
            any="every network"
            options={
              networks.ok ? networks.data.items.map((n) => ({ value: n.id, label: n.name })) : []
            }
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {window.adjusted ? (
          <output className="mb-3 block text-sm text-warning">
            That window could not be read, so the last 30 days are shown.
          </output>
        ) : null}
        {report.ok ? (
          <DataTable
            caption="Syndicated delivery by network and day"
            columns={[
              { key: 'day', header: 'Day', mono: true },
              { key: 'network', header: 'Network' },
              { key: 'campaigns', header: 'Campaigns', numeric: true },
              { key: 'impressions', header: 'Impressions', numeric: true },
              { key: 'clicks', header: 'Clicks', numeric: true },
              { key: 'gross', header: 'Gross', numeric: true },
              { key: 'share', header: 'Network share', numeric: true },
              { key: 'net', header: 'Net', numeric: true },
              { key: 'unpriced', header: 'Unpriced days', numeric: true },
            ]}
            rows={report.data.rows.map((row) => ({
              key: `${row.day}:${row.networkId}:${row.currency}`,
              cells: {
                day: row.day,
                network: row.networkName,
                campaigns: row.campaigns,
                impressions: row.impressions,
                clicks: row.clicks,
                gross: formatMoney(row.grossMinor, row.currency),
                share: formatMoney(row.networkShareMinor, row.currency),
                net: formatMoney(row.netMinor, row.currency),
                unpriced: row.unpriced,
              },
            }))}
            empty="No network reported delivery in this window."
          />
        ) : (
          <ReadNotice reason={report.reason} />
        )}
      </Panel>
    </>
  );
}
