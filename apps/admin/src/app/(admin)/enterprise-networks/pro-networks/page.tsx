/**
 * Enterprise & Networks ▸ Pro Networks (`NET-1`, feature map §27 row 2, §40 ·
 * P100g).
 *
 * §27's Super Admin column is "Approve/manage, entitlement, limits, privacy
 * controls, keys", and this page is where each of those is either done or
 * pointed at:
 *
 * - **Approve/manage** — the queue, and each network's page decides with a
 *   note (`permission.enterprise.manage`). Reading is `.read`, non-mutating,
 *   so the Read-only Auditor sees everything here and changes nothing.
 * - **Entitlement** — the `pro_networks` and `network_events` flags and the
 *   `network.create`/`event.create.network` plan cells, shown read-only and
 *   edited where every flag and cell is.
 * - **Limits** — `network.admins_max`, through the one config editor.
 *   "Unlimited groups" is the row's own words, so there is no group cap.
 * - **Privacy controls** — a network has none of its own: its page shows only
 *   its approved groups, and each private group's rule decides who sees that
 *   group's events (ADR-136). The panel says so rather than inventing a switch.
 * - **Keys** — a network's API applications are listed with every other
 *   owner's at Integrations ▸ APIs/Keys/OAuth (P100h).
 *
 * The queue is a keyset page (`?cursor=`), the API's own; "First page" goes
 * back to the start because a keyset has no "previous".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  NETWORK_QUEUES,
  PRO_NETWORK_FEATURES,
  PRO_NETWORK_FLAGS,
  PRO_NETWORK_KEYS,
  PRO_NETWORKS_PATH,
  networkPath,
  networkQueueOf,
  networkStatusTone,
} from '@/lib/network-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { listNetworks } from '@/lib/server/networks';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Pro Networks' };

function href(queue: string, cursor?: string): Route {
  const search = new URLSearchParams();
  if (queue !== NETWORK_QUEUES[0].id) search.set('queue', queue);
  if (cursor !== undefined) search.set('cursor', cursor);
  const query = search.toString();
  return (query === '' ? PRO_NETWORKS_PATH : `${PRO_NETWORKS_PATH}?${query}`) as Route;
}

export default async function ProNetworksPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;

  const queue = networkQueueOf(pick('queue'));
  const cursor = pick('cursor');

  const [session, page, settings, flags] = await Promise.all([
    currentSession(),
    listNetworks({ status: queue.status, cursor }),
    listConfig(),
    listFlags(),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Pro Networks"
        description="Networks of groups run by Network Admins. A network is founded pending and reaches none of its groups until it is approved here. Seeing this console needs permission.enterprise.read; deciding needs permission.enterprise.manage."
      />

      <Panel title="Queue">
        <nav aria-label="Network state" className="mb-4 flex flex-wrap gap-4 text-sm">
          {NETWORK_QUEUES.map((tab) => (
            <Link
              key={tab.id}
              href={href(tab.id)}
              aria-current={tab.id === queue.id ? 'page' : undefined}
              className={
                tab.id === queue.id
                  ? 'font-medium text-foreground'
                  : 'text-link underline underline-offset-2'
              }
            >
              {tab.label}
            </Link>
          ))}
        </nav>

        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : (
          <>
            <DataTable
              caption={`Pro Networks — ${queue.label.toLowerCase()}`}
              columns={[
                { key: 'name', header: 'Network' },
                { key: 'slug', header: 'Address', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'groups', header: 'Active groups', numeric: true },
                { key: 'created', header: 'Founded' },
              ]}
              rows={page.data.items.map((network) => ({
                key: network.id,
                cells: {
                  name: (
                    <Link
                      href={networkPath(network.id) as Route}
                      className="text-link underline underline-offset-2"
                    >
                      {network.name}
                    </Link>
                  ),
                  slug: network.slug,
                  status: <Badge tone={networkStatusTone(network.status)}>{network.status}</Badge>,
                  groups: network.activeGroupCount,
                  created: network.createdAt.slice(0, 16).replace('T', ' '),
                },
              }))}
              empty={<EmptyNotice>No network is in this state.</EmptyNotice>}
            />
            <nav aria-label="Pages" className="flex gap-4 pt-3 text-sm">
              {cursor === undefined ? null : (
                <Link href={href(queue.id)} className="text-link underline underline-offset-2">
                  First page
                </Link>
              )}
              {page.data.nextCursor === null ? null : (
                <Link
                  href={href(queue.id, page.data.nextCursor)}
                  className="text-link underline underline-offset-2"
                >
                  Next page
                </Link>
              )}
            </nav>
          </>
        )}
      </Panel>

      <Panel
        title="Who may found one, and run a cross-group event"
        description="§27’s “entitlement”: two flags and two plan cells, each asked by can() in that order."
      >
        <ul className="space-y-2 text-sm text-foreground-muted">
          {PRO_NETWORK_FLAGS.map((entry) => {
            const flag = flags.ok ? flags.data.find((row) => row.key === entry.key) : undefined;
            return (
              <li key={entry.key}>
                Flag <span className="font-mono">{entry.key}</span> is{' '}
                <strong>
                  {!flags.ok
                    ? 'unreadable here'
                    : flag === undefined
                      ? 'not catalogued in this database'
                      : flag.state}
                </strong>
                . {entry.decides}
              </li>
            );
          })}
          {PRO_NETWORK_FEATURES.map((entry) => (
            <li key={entry.key}>
              Plan cell <span className="font-mono">{entry.key}</span>. {entry.decides}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-foreground-muted">
          Flags are edited at{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/system/feature-flags' as Route}
          >
            System ▸ Feature Flags
          </Link>{' '}
          and plan cells at{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/subscriptions/entitlements' as Route}
          >
            Subscriptions ▸ Entitlements
          </Link>
          . Neither is decided here, and this console never branches on a plan name.
        </p>
      </Panel>

      <Panel title="Privacy controls and keys" description="§27’s other two Super Admin items.">
        <div className="space-y-2 text-sm text-foreground-muted">
          <p>
            A network has <strong>no privacy setting of its own</strong>. Its public page lists only
            its approved groups, and a network event is seen through each participating
            group&rsquo;s own rule — a private group&rsquo;s members see it, strangers do not. A
            suspended network&rsquo;s admins reach none of its groups; its groups and their members
            are untouched.
          </p>
          <p>
            A network&rsquo;s API applications and keys are listed with every other owner&rsquo;s at{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/integrations/apis-keys-oauth' as Route}
            >
              Integrations ▸ APIs/Keys/OAuth
            </Link>
            , where the owner column says &ldquo;Network&rdquo;.
          </p>
        </div>
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={canEdit}
        keys={[...PRO_NETWORK_KEYS]}
        emptyMessage="No network settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
