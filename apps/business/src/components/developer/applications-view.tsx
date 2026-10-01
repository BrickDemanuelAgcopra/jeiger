/**
 * The Developer portal's landing page: the owner's API applications, and a
 * new one (P93c · `INT-1`; feature map §36 row 2 "Developer console:
 * applications, API keys, OAuth clients, scopes, rate limits, logs, versions";
 * §39 "Developer portal: pick plan, keys, usage & billing"; a Pro Network's,
 * §27 row 2 "API", P100i over P100h).
 *
 * Drawn for a listing at `/b/:businessId/developer` and for a network at
 * `/n/:networkId/developer`; the route decides who may open it, this decides
 * nothing about permissions.
 *
 * ## What starts something is decided by the owner's plan
 *
 * `api.access` is asked of the **listing owner's** plan with its categories,
 * or of a network's **founder's** organizer plan while the network is approved
 * (`ApiAccessService.decide`, ADR-138 §2) — which is why the answer comes from
 * the rules read rather than `/me/can`: the viewer's own plan is not the
 * question. With it refused, the form is replaced by a sentence worded by
 * `can()`'s step; the applications already made stay listed and revocable.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { ApplicationForm } from '@/components/developer/application-form';
import { DeveloperHeader } from '@/components/developer/developer-header';
import { StartRefusalNotice } from '@/components/developer/start-refusal';
import { Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  developerApplicationPath,
  developerTabPath,
  type DeveloperOwner,
} from '@/lib/developer-nav';
import { applicationStartRefusal, formatInstant, versionChoices } from '@/lib/developer-view';
import { applications, developerRules, plansOnSale } from '@/lib/server/developer';

export async function DeveloperApplicationsView({
  owner,
  permissions,
  done,
}: {
  readonly owner: DeveloperOwner;
  readonly permissions: readonly string[];
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const [t, locale, rules, plans, apps] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    developerRules(owner),
    plansOnSale(owner),
    applications(owner),
  ]);
  const planName = new Map(plans.ok ? plans.data.map((plan) => [plan.id, plan.name]) : []);

  return (
    <div className="flex flex-col gap-6">
      <DeveloperHeader owner={owner} permissions={permissions} active="" done={done} />

      <Panel title={t('applications.heading')} description={t('applications.hint')}>
        {!apps.ok ? (
          <ReadNotice reason={apps.reason} />
        ) : (
          <DataTable
            caption={t('applications.heading')}
            empty={t('applications.empty')}
            columns={[
              { key: 'name', header: t('applications.name') },
              { key: 'plan', header: t('applications.plan') },
              { key: 'version', header: t('applications.version'), mono: true },
              { key: 'status', header: t('applications.status') },
              { key: 'created', header: t('applications.created') },
            ]}
            rows={apps.data.map((app) => ({
              key: app.id,
              cells: {
                name: (
                  <Link
                    href={developerApplicationPath(owner, app.id) as Route}
                    className="text-link underline underline-offset-2"
                    data-testid={`application-link-${app.id}`}
                  >
                    {app.name}
                  </Link>
                ),
                plan: planName.get(app.apiPlanId) ?? t('applications.planOffSale'),
                version: app.apiVersion,
                status: (
                  <span className="flex flex-wrap gap-1">
                    <Badge size="sm" data-status={app.status}>
                      {t(`applicationStatuses.${app.status}`)}
                    </Badge>
                    {app.billingStatus === 'past_due' ? (
                      <Badge size="sm" tone="danger" data-testid={`application-past-due-${app.id}`}>
                        {t('billingStatuses.past_due')}
                      </Badge>
                    ) : null}
                  </span>
                ),
                created: formatInstant(app.createdAt, locale),
              },
            }))}
          />
        )}
      </Panel>

      <Panel title={t('applications.new')} description={t('applications.newHint')}>
        {!rules.ok ? (
          <ReadNotice reason={rules.reason} />
        ) : !plans.ok ? (
          <ReadNotice reason={plans.reason} />
        ) : (
          <NewApplication
            owner={owner}
            refusal={applicationStartRefusal(
              rules.data,
              apps.ok ? apps.data.length : 0,
              plans.data.length,
            )}
            plans={plans.data}
            versions={versionChoices(rules.data)}
            plansPath={developerTabPath(owner, 'plans')}
            plansLabel={t('tabs.plans')}
          />
        )}
      </Panel>
    </div>
  );
}

function NewApplication({
  owner,
  refusal,
  plans,
  versions,
  plansPath,
  plansLabel,
}: {
  readonly owner: DeveloperOwner;
  readonly refusal: ReturnType<typeof applicationStartRefusal>;
  readonly plans: Parameters<typeof ApplicationForm>[0]['plans'];
  readonly versions: ReturnType<typeof versionChoices>;
  readonly plansPath: string;
  readonly plansLabel: string;
}): React.JSX.Element {
  if (refusal !== null) {
    return (
      <StartRefusalNotice
        ownerType={owner.type}
        refusal={refusal}
        testId="application-start-refused"
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">
        <Link href={plansPath as Route} className="text-link underline underline-offset-2">
          {plansLabel}
        </Link>
      </p>
      <ApplicationForm owner={owner} plans={plans} versions={versions} csrfField={<CsrfField />} />
    </div>
  );
}
