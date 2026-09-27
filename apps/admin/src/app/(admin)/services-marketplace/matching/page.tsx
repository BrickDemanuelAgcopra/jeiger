/**
 * Services Marketplace ▸ Matching (`SVC-1`; feature map §21 row "Send, compare,
 * message": "Matching & lead-distribution rules"; P95 · TASK-095).
 *
 * `services.lead_rules` (PRD §12 q520) and `quote.expiry_days`, resolved by
 * `GET /admin/services/rules` for a chosen country, then edited through the
 * config editor. Who **receives** a project is the business's capability —
 * `raq` asked of each business's own plan at the send (q521) — and the switch
 * over the whole marketplace is the `services` flag; both are named, neither
 * is edited here.
 */

import type { Metadata } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { one } from '@/components/pager';
import { RegionForm, regionOf } from '@/components/services/rules-region';
import { can } from '@/lib/operator';
import { SERVICES_CONSOLES } from '@/lib/services-consoles';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { serviceRules } from '@/lib/server/services';

export const metadata: Metadata = { title: 'Matching' };

export default async function MatchingPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const region = regionOf(one((await searchParams)['region']));
  const [session, rules, settings] = await Promise.all([
    currentSession(),
    serviceRules(region),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Matching"
        description="How many businesses one project may go to, how far Nearby Jobs reaches, how long a project stays open, and how long a quote is good for."
        actions={<RegionForm region={region} />}
      />
      <Panel
        title={region === undefined ? 'In force globally' : `In force for ${region}`}
        description="As the services module resolves each row."
      >
        {rules.ok ? (
          <>
            <Facts
              items={[
                ['Businesses per project', String(rules.data.leadRules.maxBusinessesPerProject)],
                ['Nearby Jobs radius', `${rules.data.leadRules.nearbyRadiusKm} km`],
                ['Nearby leads per project', String(rules.data.leadRules.maxNearbyLeadsPerProject)],
                ['A project stays open', `${rules.data.leadRules.projectOpenDays} days`],
                ['Live projects per person', String(rules.data.leadRules.maxLiveProjectsPerUser)],
                ['Sends per person per day', String(rules.data.leadRules.maxSendsPerDay)],
                ['A quote is valid for', `${rules.data.quoteExpiryDays} days`],
              ]}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              The marketplace is switched on by the <Key>{rules.data.flagKey}</Key> flag (
              <EditorLink href="/system/feature-flags">Feature Flags</EditorLink>). A business
              receives projects only while its own plan grants <Key>{rules.data.featureKey}</Key> (
              <EditorLink href="/subscriptions/entitlements">Entitlements</EditorLink>), asked of
              each business at the send; answering a lead needs{' '}
              <Key>{rules.data.leadPermission}</Key> at that business.
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>
      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={SERVICES_CONSOLES.matching.keys}
        emptyMessage="The matching rows are not in the catalogue this API serves."
      />
    </>
  );
}
