/**
 * Services Marketplace ▸ Guarantees (`SVC-1`; feature map §21 row "Metrics and
 * Guaranteed": "Calculation, AI scoring, guarantee rules"; P95 · TASK-095).
 *
 * `services.metrics_rules` (q523) decides how response metrics are counted;
 * `services.guarantee_rules` decides who is "Guaranteed" and **ships unset**
 * (q524) — so, on a fresh deployment, nobody is, and the page says that rather
 * than drawing empty thresholds. The AI quality score is `null` until a scorer
 * exists (q526) and is drawn as a dash, never as zero. One business's figures
 * are `GET /admin/services/businesses/:businessId/metrics`.
 */

import type { Metadata } from 'next';
import { Button, Input } from '@jeiger/ui';
import { z } from 'zod';

import { SettingsScreen } from '@/components/config/settings-screen';
import { Facts } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { one } from '@/components/pager';
import { RegionForm, regionOf } from '@/components/services/rules-region';
import { can } from '@/lib/operator';
import {
  GUARANTEE_STATUS_TEXT,
  GUARANTEE_UNMET_TEXT,
  rateText,
  SERVICES_CONSOLES,
} from '@/lib/services-consoles';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { businessMetrics, serviceRules } from '@/lib/server/services';

export const metadata: Metadata = { title: 'Guarantees' };

export default async function GuaranteesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const region = regionOf(one(params['region']));
  const asked = z.uuid().safeParse(one(params['businessId'])?.trim());
  const businessId = asked.success ? asked.data : undefined;
  const [session, rules, metrics, settings] = await Promise.all([
    currentSession(),
    serviceRules(region),
    businessId === undefined ? Promise.resolve(undefined) : businessMetrics(businessId),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Guarantees"
        description="How a business's responsiveness is measured, and what it takes to be shown as Guaranteed."
        actions={<RegionForm region={region} />}
      />
      <Panel
        title={region === undefined ? 'Rules in force globally' : `Rules in force for ${region}`}
      >
        {rules.ok ? (
          <div className="space-y-3">
            <Facts
              items={[
                ['Measured over', `${rules.data.metricsRules.windowDays} days`],
                ['A lead counts after', `${rules.data.metricsRules.graceHours} hours`],
                ['Enough data from', `${rules.data.metricsRules.minLeads} leads`],
              ]}
            />
            {rules.data.guaranteeRules === null ? (
              <output className="block text-sm text-warning">
                <span className="font-mono">services.guarantee_rules</span> is unset, so no business
                is Guaranteed anywhere this resolves (PRD §12 q524). Writing a row below is what
                turns the badge on.
              </output>
            ) : (
              <Facts
                items={[
                  ['Counted leads, at least', String(rules.data.guaranteeRules.minCountedLeads)],
                  ['Response rate, at least', rateText(rules.data.guaranteeRules.minResponseRate)],
                  [
                    'Median response, at most',
                    `${rules.data.guaranteeRules.maxMedianResponseMinutes} minutes`,
                  ],
                ]}
              />
            )}
          </div>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <Panel
        title="One business"
        actions={
          <form className="flex items-end gap-2">
            <Input name="businessId" label="Business id" defaultValue={businessId ?? ''} mono />
            {region === undefined ? null : <input type="hidden" name="region" value={region} />}
            <Button type="submit" size="sm" variant="secondary">
              Measure
            </Button>
          </form>
        }
      >
        {metrics === undefined ? (
          <p className="text-sm text-foreground-muted">
            Enter a business id to see its response figures and whether it qualifies.
          </p>
        ) : metrics.ok ? (
          <div className="space-y-2">
            <Facts
              items={[
                ['Leads in the window', String(metrics.data.leads)],
                ['Counted', String(metrics.data.counted)],
                ['Responded', String(metrics.data.responded)],
                ['Response rate', rateText(metrics.data.responseRate)],
                [
                  'Median response',
                  metrics.data.medianResponseMinutes === null
                    ? '—'
                    : `${metrics.data.medianResponseMinutes} minutes`,
                ],
                ['Enough data', metrics.data.enoughData ? 'yes' : 'not yet'],
                [
                  'Quality score',
                  metrics.data.qualityScore === null
                    ? '— (no scorer, q526)'
                    : String(metrics.data.qualityScore),
                ],
              ]}
            />
            <p className="text-sm">
              {GUARANTEE_STATUS_TEXT[metrics.data.guarantee.status]}
              {metrics.data.guarantee.unmet.length === 0
                ? ''
                : ` Missing: ${metrics.data.guarantee.unmet.map((reason) => GUARANTEE_UNMET_TEXT[reason]).join('; ')}.`}
            </p>
          </div>
        ) : (
          <ReadNotice reason={metrics.reason} />
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={SERVICES_CONSOLES.guarantees.keys}
        emptyMessage="The metrics and guarantee rows are not in the catalogue this API serves."
      />
    </>
  );
}
