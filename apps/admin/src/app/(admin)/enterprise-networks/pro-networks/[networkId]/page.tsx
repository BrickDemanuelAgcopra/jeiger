/**
 * One Pro Network (P100g · `NET-1`, feature map §27 row 2): the profile, the
 * decision, its groups in every state and its Network Admins.
 *
 * **One decision, and nothing else written here.** Approving, rejecting,
 * suspending and reinstating are the platform's; the profile, the groups and
 * the admins are the network's own admins' acts with their own locks and
 * audit (the P55 rule: a console that acted for an owner would be a
 * transition with no honest actor). So the groups and admins are read through
 * two narrow admin reads added for this page — the network's own routes ask
 * `permission.network.manage` **at the network**, which no operator holds.
 *
 * People are ids linked to their account page, never an address (P85e).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { NetworkDecisionForm } from '@/components/networks/network-decision-form';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import {
  NETWORK_STATUS_MEANING,
  PRO_NETWORKS_PATH,
  decidedOf,
  networkStatusTone,
  segmentsHref,
} from '@/lib/network-consoles';
import { can } from '@/lib/operator';
import { networkAdmins, networkGroups, readNetwork } from '@/lib/server/networks';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Pro Network' };

function when(iso: string | null): React.ReactNode {
  return iso === null ? <Dash /> : iso.slice(0, 16).replace('T', ' ');
}

function UserLink({ userId }: { readonly userId: string }): React.JSX.Element {
  return (
    <Link
      href={`/users/${encodeURIComponent(userId)}` as Route}
      className="font-mono text-xs text-link underline underline-offset-2"
    >
      {userId}
    </Link>
  );
}

export default async function ProNetworkPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly networkId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { networkId } = await params;
  const query = await searchParams;
  const decided = decidedOf(typeof query['decided'] === 'string' ? query['decided'] : undefined);

  const [session, network, groups, admins] = await Promise.all([
    currentSession(),
    readNetwork(networkId),
    networkGroups(networkId),
    networkAdmins(networkId),
  ]);
  if (!network.ok && network.reason === 'not_found') notFound();

  const canDecide = session !== undefined && can(session, 'permission.enterprise.manage');

  if (!network.ok) {
    return (
      <>
        <PageHeader title="Pro Network" />
        <Panel title="Network">
          <ReadNotice reason={network.reason} />
        </Panel>
      </>
    );
  }
  const row = network.data;

  return (
    <>
      <PageHeader
        title={row.name}
        description={
          <>
            <Link
              className="text-link underline underline-offset-2"
              href={PRO_NETWORKS_PATH as Route}
            >
              Pro Networks
            </Link>{' '}
            ▸ <span className="font-mono">{row.slug}</span>
          </>
        }
      />

      {decided === undefined ? null : (
        <output className="block text-sm text-success">
          Decided: the network is now {decided}. The decision and its note are in the audit log.
        </output>
      )}

      <Panel title="Status and decision">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={networkStatusTone(row.status)}>{row.status}</Badge>
            <p className="text-sm text-foreground-muted">{NETWORK_STATUS_MEANING[row.status]}</p>
          </div>
          <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-foreground-muted">Founded by</dt>
            <dd>
              {row.ownerUserId === null ? (
                'An erased account'
              ) : (
                <UserLink userId={row.ownerUserId} />
              )}
            </dd>
            <dt className="text-foreground-muted">Founded</dt>
            <dd>{when(row.createdAt)}</dd>
            <dt className="text-foreground-muted">Last decided by</dt>
            <dd>{row.decidedBy === null ? <Dash /> : <UserLink userId={row.decidedBy} />}</dd>
            <dt className="text-foreground-muted">Decided</dt>
            <dd>{when(row.decidedAt)}</dd>
            <dt className="text-foreground-muted">Note</dt>
            <dd>{row.decisionNote ?? <Dash />}</dd>
          </dl>
          <NetworkDecisionForm
            networkId={row.id}
            status={row.status}
            csrfField={<CsrfField />}
            canDecide={canDecide}
          />
        </div>
      </Panel>

      <Panel
        title="Profile"
        description="The network’s own admins edit this; it is shown here to decide on."
      >
        <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-foreground-muted">Description</dt>
          <dd className="whitespace-pre-line">{row.description ?? <Dash />}</dd>
          {/* Links as text, not anchors: a moderator deciding on a link should
              read it before anything follows it. */}
          <dt className="text-foreground-muted">Website</dt>
          <dd className="break-all font-mono text-xs">{row.websiteUrl ?? <Dash />}</dd>
          <dt className="text-foreground-muted">Links</dt>
          <dd>
            {row.socialLinks.length === 0 ? (
              <Dash />
            ) : (
              <ul>
                {row.socialLinks.map((link) => (
                  <li key={link.url} className="break-all">
                    {link.label}: <span className="font-mono text-xs">{link.url}</span>
                  </li>
                ))}
              </ul>
            )}
          </dd>
          <dt className="text-foreground-muted">Logo / header</dt>
          <dd>
            {row.logoMediaId === null ? 'No logo' : 'A logo'} ·{' '}
            {row.headerMediaId === null ? 'no header' : 'a header'} — the network&rsquo;s own
            photos.
          </dd>
          <dt className="text-foreground-muted">Sponsors shown</dt>
          <dd>
            {row.sponsors.length} — decided at{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/enterprise-networks/sponsors' as Route}
            >
              Enterprise &amp; Networks ▸ Sponsors
            </Link>
          </dd>
          <dt className="text-foreground-muted">Saved segments</dt>
          <dd>
            <Link
              className="text-link underline underline-offset-2"
              href={segmentsHref({ subject: 'network', subjectId: row.id }) as Route}
            >
              This network&rsquo;s segments
            </Link>
          </dd>
        </dl>
      </Panel>

      <Panel
        title="Groups"
        description={`${row.activeGroupCount} active. Every invitation is listed, in every state; a group is in one network at a time, and only its Primary Organizer says yes.`}
      >
        {!groups.ok ? (
          <ReadNotice reason={groups.reason} />
        ) : (
          <DataTable
            caption="The network’s groups"
            columns={[
              { key: 'group', header: 'Group' },
              { key: 'status', header: 'In the network' },
              { key: 'groupStatus', header: 'Group status' },
              { key: 'invited', header: 'Invited' },
              { key: 'joined', header: 'Joined' },
              { key: 'ended', header: 'Ended' },
            ]}
            rows={groups.data.items.map((membership) => ({
              key: membership.id,
              cells: {
                group: (
                  <Link
                    href={`/groups/all/${encodeURIComponent(membership.groupId)}` as Route}
                    className="text-link underline underline-offset-2"
                  >
                    {membership.groupName}
                  </Link>
                ),
                status: membership.status,
                groupStatus: membership.groupStatus,
                invited: when(membership.invitedAt),
                joined: when(membership.joinedAt),
                ended: when(membership.endedAt),
              },
            }))}
            empty={<EmptyNotice>This network has never invited a group.</EmptyNotice>}
          />
        )}
      </Panel>

      <Panel
        title="Network Admins"
        description={`${row.adminCount} of at most network.admins_max. Its admins add and remove each other; the last one cannot be removed.`}
      >
        {!admins.ok ? (
          <ReadNotice reason={admins.reason} />
        ) : (
          <DataTable
            caption="The network’s admins"
            columns={[
              { key: 'user', header: 'Account' },
              { key: 'grantedBy', header: 'Granted by' },
              { key: 'grantedAt', header: 'Granted' },
            ]}
            rows={admins.data.items.map((admin) => ({
              key: admin.assignmentId,
              cells: {
                user: <UserLink userId={admin.userId} />,
                grantedBy:
                  admin.grantedBy === null ? <Dash /> : <UserLink userId={admin.grantedBy} />,
                grantedAt: when(admin.grantedAt),
              },
            }))}
            empty={<EmptyNotice>Nobody administers this network.</EmptyNotice>}
          />
        )}
      </Panel>
    </>
  );
}
