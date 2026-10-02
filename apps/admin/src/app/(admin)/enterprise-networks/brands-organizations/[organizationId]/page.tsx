/**
 * One organization (P101f · `ADS-3`): its status and the decision, who
 * founded it, its locations, its lead-routing rules and the leads they routed,
 * its bulk uploads and where its data feeds are. Everything but the decision
 * is its own team's, read here and never edited.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { OrganizationDecisionForm } from '@/components/organizations/organization-decision-form';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { can } from '@/lib/operator';
import {
  BULK_PATH,
  LOCATIONS_PATH,
  ORGANIZATIONS_PATH,
  ORGANIZATION_STATUS_MEANING,
  forOrganization,
  organizationDecidedOf,
  organizationStatusTone,
} from '@/lib/organization-consoles';
import {
  organizationLocations,
  organizationRoutes,
  organizationRouting,
  readOrganization,
} from '@/lib/server/organizations';
import { currentSession } from '@/lib/server/roles';
import { WEBHOOKS_PATH } from '@/lib/webhook-consoles';

export const metadata: Metadata = { title: 'Organization' };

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

export default async function OrganizationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { organizationId } = await params;
  const query = await searchParams;
  const decided = organizationDecidedOf(
    typeof query['decided'] === 'string' ? query['decided'] : undefined,
  );

  const [session, organization, locations, routing, routes] = await Promise.all([
    currentSession(),
    readOrganization(organizationId),
    organizationLocations(organizationId),
    organizationRouting(organizationId),
    organizationRoutes(organizationId),
  ]);
  if (!organization.ok && organization.reason === 'not_found') notFound();
  const canDecide = session !== undefined && can(session, 'permission.enterprise.manage');

  if (!organization.ok) {
    return (
      <>
        <PageHeader title="Organization" />
        <Panel title="Organization">
          <ReadNotice reason={organization.reason} />
        </Panel>
      </>
    );
  }
  const row = organization.data;
  const names = new Map(
    locations.ok
      ? locations.data.items.map((location) => [location.businessId, location.businessName])
      : [],
  );

  return (
    <>
      <PageHeader
        title={row.name}
        description={
          <Link
            className="text-link underline underline-offset-2"
            href={ORGANIZATIONS_PATH as Route}
          >
            Brands/Organizations
          </Link>
        }
      />

      {decided === undefined ? null : (
        <output className="block text-sm text-success">
          Decided: the organization is now {decided}. The decision and its note are in the audit
          log.
        </output>
      )}

      <Panel title="Status and decision">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={organizationStatusTone(row.status)}>{row.status}</Badge>
            <p className="text-sm text-foreground-muted">
              {ORGANIZATION_STATUS_MEANING[row.status]}
            </p>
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
            <dt className="text-foreground-muted">Active locations</dt>
            <dd>{row.locationCount}</dd>
            <dt className="text-foreground-muted">Last note</dt>
            <dd>{row.decisionNote ?? <Dash />}</dd>
            <dt className="text-foreground-muted">Description</dt>
            <dd className="whitespace-pre-line">{row.description ?? <Dash />}</dd>
          </dl>
          <OrganizationDecisionForm
            organizationId={row.id}
            status={row.status}
            csrfField={<CsrfField />}
            canDecide={canDecide}
          />
        </div>
      </Panel>

      <Panel
        title="Locations"
        description="Every listing it has run, now and before. Its own team adds and removes them; a listing can also leave on its own."
      >
        {!locations.ok ? (
          <ReadNotice reason={locations.reason} />
        ) : (
          <>
            <DataTable
              caption="The organization’s locations"
              columns={[
                { key: 'listing', header: 'Listing' },
                { key: 'code', header: 'Store code', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'joined', header: 'Joined' },
                { key: 'ended', header: 'Ended' },
              ]}
              rows={locations.data.items.map((location) => ({
                key: location.id,
                cells: {
                  listing: (
                    <Link
                      href={`/businesses/${encodeURIComponent(location.businessId)}` as Route}
                      className="text-link underline underline-offset-2"
                    >
                      {location.businessName ?? location.businessId}
                    </Link>
                  ),
                  code: location.storeCode ?? <Dash />,
                  status: location.status,
                  joined: when(location.joinedAt),
                  ended: when(location.endedAt),
                },
              }))}
              empty={<EmptyNotice>No listing has ever been a location.</EmptyNotice>}
            />
            <p className="pt-2 text-sm">
              <Link
                className="text-link underline underline-offset-2"
                href={forOrganization(LOCATIONS_PATH, row.id) as Route}
              >
                Open in ▸ Locations
              </Link>{' '}
              ·{' '}
              <Link
                className="text-link underline underline-offset-2"
                href={forOrganization(BULK_PATH, row.id) as Route}
              >
                Its bulk uploads
              </Link>
            </p>
          </>
        )}
      </Panel>

      <Panel
        title="Lead routing"
        description="The routing engine: rules its team saved, the first that matches routes a lead, the fallback when none does. Read-only here."
      >
        {!routing.ok ? (
          <ReadNotice reason={routing.reason} />
        ) : routing.data.updatedAt === null ? (
          <EmptyNotice>No rules saved: leads go to each listing’s own team.</EmptyNotice>
        ) : (
          <div className="space-y-2 text-sm">
            <p>
              {routing.data.rules.length} rule{routing.data.rules.length === 1 ? '' : 's'}, saved{' '}
              {when(routing.data.updatedAt)}. Fallback:{' '}
              <span className="font-mono">{routing.data.fallback.kind}</span>.
            </p>
            <ol className="list-inside list-decimal">
              {routing.data.rules.map((rule, index) => (
                <li key={`${rule.name}-${String(index)}`}>
                  {rule.name} — {rule.when.map((condition) => condition.kind).join(' and ')} →{' '}
                  <span className="font-mono">{rule.action.kind}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </Panel>

      <Panel title="Routed leads" description="The most recent leads the rules routed, and where.">
        {!routes.ok ? (
          <ReadNotice reason={routes.reason} />
        ) : (
          <DataTable
            caption="Routed leads"
            columns={[
              { key: 'when', header: 'Routed' },
              { key: 'source', header: 'Source' },
              { key: 'listing', header: 'Listing' },
              { key: 'rule', header: 'Rule' },
              { key: 'assignee', header: 'Assigned to' },
            ]}
            rows={routes.data.items.map((route) => ({
              key: route.id,
              cells: {
                when: when(route.routedAt),
                source: route.source,
                listing: names.get(route.businessId) ?? route.businessId,
                rule:
                  route.ruleName ??
                  (route.ruleIndex === null ? 'Fallback' : `#${String(route.ruleIndex + 1)}`),
                assignee:
                  route.assigneeUserId === null ? (
                    'The listing’s team'
                  ) : (
                    <UserLink userId={route.assigneeUserId} />
                  ),
              },
            }))}
            empty={<EmptyNotice>No lead has been routed.</EmptyNotice>}
          />
        )}
      </Panel>

      <Panel
        title="Data feeds"
        description="The feed manager: an organization’s signed webhooks are listed with every other owner’s."
      >
        <Link
          className="text-sm text-link underline underline-offset-2"
          href={`${WEBHOOKS_PATH}?ownerType=organization` as Route}
        >
          Integrations ▸ Webhooks, organizations’ feeds
        </Link>
      </Panel>
    </>
  );
}
