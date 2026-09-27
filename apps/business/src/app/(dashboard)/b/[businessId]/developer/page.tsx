/**
 * The Developer portal's landing page: this listing's API applications, and a
 * new one (P93c · `INT-1`; feature map §36 row 2 "Developer console:
 * applications, API keys, OAuth clients, scopes, rate limits, logs, versions";
 * §39 "Developer portal: pick plan, keys, usage & billing").
 *
 * Every read here asks `permission.developer.manage` at the business, so the
 * page is refused as a whole without it (a Billing Only member reaches the
 * one tab they may open, Billing, from the account's Billing section).
 *
 * ## What starts something is decided by the owner's plan
 *
 * `api.access` is asked of the **listing owner's** plan with its categories
 * (`ApiAccessService.decide`), which is why the answer comes from the rules
 * read rather than `/me/can`: an Administrator's own plan is not the question.
 * With it refused, the form is replaced by a sentence worded by `can()`'s step;
 * the applications already made stay listed and revocable.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { ApplicationForm } from '@/components/developer/application-form';
import { DeveloperHeader } from '@/components/developer/developer-header';
import { StartRefusalNotice } from '@/components/developer/start-refusal';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import {
  DEVELOPER_PERMISSION,
  developerApplicationPath,
  developerTabPath,
} from '@/lib/developer-nav';
import { applicationStartRefusal, formatInstant, versionChoices } from '@/lib/developer-view';
import { can } from '@/lib/membership';
import { applications, developerRules, plansOnSale } from '@/lib/server/developer';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.applications') };
}

export default async function DeveloperPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  const [t, locale, rules, plans, apps] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    developerRules(businessId),
    plansOnSale(businessId),
    applications(businessId),
  ]);
  const planName = new Map(plans.ok ? plans.data.map((plan) => [plan.id, plan.name]) : []);

  return (
    <div className="flex flex-col gap-6">
      <DeveloperHeader
        businessId={businessId}
        permissions={mine.permissions}
        active=""
        done={query['done']}
      />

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
                    href={developerApplicationPath(businessId, app.id) as Route}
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
            businessId={businessId}
            refusal={applicationStartRefusal(
              rules.data,
              apps.ok ? apps.data.length : 0,
              plans.data.length,
            )}
            plans={plans.data}
            versions={versionChoices(rules.data)}
            plansPath={developerTabPath(businessId, 'plans')}
            plansLabel={t('tabs.plans')}
          />
        )}
      </Panel>
    </div>
  );
}

function NewApplication({
  businessId,
  refusal,
  plans,
  versions,
  plansPath,
  plansLabel,
}: {
  readonly businessId: string;
  readonly refusal: ReturnType<typeof applicationStartRefusal>;
  readonly plans: Parameters<typeof ApplicationForm>[0]['plans'];
  readonly versions: ReturnType<typeof versionChoices>;
  readonly plansPath: string;
  readonly plansLabel: string;
}): React.JSX.Element {
  if (refusal !== null) {
    return <StartRefusalNotice refusal={refusal} testId="application-start-refused" />;
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">
        <Link href={plansPath as Route} className="text-link underline underline-offset-2">
          {plansLabel}
        </Link>
      </p>
      <ApplicationForm
        businessId={businessId}
        plans={plans}
        versions={versions}
        csrfField={<CsrfField />}
      />
    </div>
  );
}
