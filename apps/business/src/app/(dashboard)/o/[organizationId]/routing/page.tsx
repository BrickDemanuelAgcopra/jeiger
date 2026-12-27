/**
 * An organization's lead routing (P101h · `ADS-3` over P101b; feature map §27
 * row 1 "lead routing", ADR-142 §1): who handles each lead that reaches one of
 * its locations — a Request-a-Quote lead, a message the receptionist took, a
 * customer's new conversation — and the log of what was routed.
 *
 * `permission.team.manage` at the organization, the key all three routes ask.
 * Saving is `@Requires('enterprise.routing')` (flag `enterprise_lead_routing`),
 * so the builder is drawn only where `can()` would let the save through and
 * otherwise a sentence worded by the step; the saved rules and the log are
 * never gated (P100k): a lapse stops routing, it hides nothing. A rule never
 * moves a lead to another listing (q964) — it names who at that listing takes
 * it.
 *
 * The people a rule may name come from the team read: an account whose grant
 * at the organization or one of its groups confers `permission.inbox.manage`
 * (q967), shown by account id as the team page shows them (q937).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { Category } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { gateOrganization } from '@/components/organizations/organization-gate';
import {
  LeadRoutingBuilder,
  type RoutingChoice,
} from '@/components/organizations/organization-routing';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { capabilityStepOf } from '@/lib/organization-capability';
import {
  ORGANIZATION_TEAM,
  organizationConsolePath,
  organizationWritable,
} from '@/lib/organization-nav';
import { leadHandlersOf, routeCursorOf } from '@/lib/organization-routing';
import { can } from '@/lib/server/can';
import {
  leadRoutesOf,
  leadRoutingOf,
  locationGroupsOf,
  locationsOf,
  teamOf,
} from '@/lib/server/organizations';
import { businessCategories } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.routing');
  return { title: t('title') };
}

/** "Parent › Child", so two "Plumbing" children of different roots are told apart. */
function categoryChoices(categories: readonly Category[]): RoutingChoice[] {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const label = (category: Category): string => {
    const names: string[] = [];
    let at: Category | undefined = category;
    for (let depth = 0; at !== undefined && depth < 8; depth += 1) {
      names.unshift(at.name);
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
    return names.join(' › ');
  };
  return categories
    .map((category) => ({ id: category.id, label: label(category) }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

export default async function OrganizationRoutingPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ORGANIZATION_TEAM);
  if (!gate.ok) return gate.page;

  const cursor = routeCursorOf(query['cursor']);
  const [t, format, routing, routes, locations, groups, team, categories, decision] =
    await Promise.all([
      getTranslations('organizations.routing'),
      getFormatter(),
      leadRoutingOf(organizationId),
      leadRoutesOf(organizationId, cursor),
      locationsOf(organizationId),
      locationGroupsOf(organizationId),
      teamOf(organizationId),
      businessCategories(),
      can('enterprise.routing'),
    ]);

  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision)
    : 'closed';
  const allLocations = locations.ok ? locations.data : [];
  const locationName = new Map(
    allLocations.map((location) => [
      location.businessId,
      location.businessName ?? t('goneListing'),
    ]),
  );
  const choices = {
    locations: allLocations
      .filter((location) => location.status === 'active')
      .map((location) => ({
        id: location.businessId,
        label:
          location.storeCode === null
            ? (location.businessName ?? t('goneListing'))
            : `${location.businessName ?? t('goneListing')} · ${location.storeCode}`,
      })),
    groups: groups.ok ? groups.data.map((group) => ({ id: group.id, label: group.name })) : [],
    categories: categories.ok ? categoryChoices(categories.data) : [],
    handlers: team.ok ? leadHandlersOf(team.data).map((id) => ({ id, label: id })) : [],
  };
  const self = organizationConsolePath(organizationId, 'routing');

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel
        title={t('rulesTitle')}
        description={
          routing.ok && routing.data.updatedAt !== null
            ? t('updated', { date: format.dateTime(new Date(routing.data.updatedAt), 'short') })
            : t('neverSaved')
        }
      >
        {!routing.ok ? (
          <ReadNotice reason={routing.reason} />
        ) : step === 'open' ? (
          <LeadRoutingBuilder
            key={organizationId}
            organizationId={organizationId}
            saved={routing.data}
            choices={choices}
            csrfField={<CsrfField />}
          />
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-foreground-muted" data-testid="routing-closed">
              {t(`steps.${step}`)}
            </p>
            <p className="text-sm" data-testid="routing-summary">
              {t('summary', {
                rules: routing.data.rules.length,
                fallback: t(`actions.${routing.data.fallback.kind}`),
              })}
            </p>
          </div>
        )}
      </Panel>

      <Panel title={t('logTitle')} description={t('logHint')}>
        {!routes.ok ? (
          <ReadNotice reason={routes.reason} />
        ) : (
          <div className="flex flex-col gap-3">
            <DataTable
              caption={t('logTitle')}
              empty={t('logEmpty')}
              columns={[
                { key: 'at', header: t('log.at') },
                { key: 'source', header: t('log.source') },
                { key: 'location', header: t('log.location') },
                { key: 'rule', header: t('log.rule') },
                { key: 'assignee', header: t('log.assignee'), mono: true },
              ]}
              rows={routes.data.items.map((route) => ({
                key: route.id,
                cells: {
                  at: format.dateTime(new Date(route.routedAt), 'short'),
                  source: t(`sources.${route.source}`),
                  location: locationName.get(route.businessId) ?? t('goneListing'),
                  rule:
                    route.ruleIndex === null
                      ? t('log.fallback')
                      : (route.ruleName ?? t('log.ruleAt', { position: route.ruleIndex + 1 })),
                  assignee: route.assigneeUserId ?? t('log.locationTeam'),
                },
              }))}
            />
            <p className="flex flex-wrap gap-4 text-sm">
              {cursor === undefined ? null : (
                <Link href={self as Route} className="text-link underline underline-offset-2">
                  {t('log.first')}
                </Link>
              )}
              {routes.data.nextCursor === null ? null : (
                <Link
                  href={`${self}?cursor=${encodeURIComponent(routes.data.nextCursor)}` as Route}
                  className="text-link underline underline-offset-2"
                  data-testid="routing-log-next"
                >
                  {t('log.next')}
                </Link>
              )}
            </p>
          </div>
        )}
      </Panel>
    </>
  );
}
