/**
 * Subscriptions ▸ Plans (`PLAN-1`, feature map §29, §40).
 *
 * The plan builder, by audience — §29 splits it that way because a consumer
 * plan and a business plan grant different keys and sit on different price
 * lists.
 *
 * `PLAN_CATALOGUE` in `@jeiger/contracts` seeds thirteen plans with identity
 * and audience and **no commercial decisions at all**: no price, no interval,
 * no entitlements. A seeded plan is therefore a draft somebody has to finish,
 * and this screen says so rather than letting an empty price read as free.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { formatMoney } from '@jeiger/ui';
import { FEATURE_AUDIENCES, type FeatureAudience } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PlanForm } from '@/components/subscriptions/plan-form';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { listPlans } from '@/lib/server/subscriptions';
import {
  PLAN_FORM_OUTCOMES,
  addOnChoicesFor,
  planFormOutcomeOf,
  planSubscribersPath,
} from '@/lib/plan-form';

export const metadata: Metadata = { title: 'Plans' };

export default async function PlansPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const audience = pickAudience(one(params['audience']));
  const editing = one(params['edit']);
  const outcome = planFormOutcomeOf(one(params['done']));

  const [session, plans] = await Promise.all([currentSession(), listPlans(audience)]);
  const canEdit = session !== undefined && can(session, 'permission.plan.edit');
  const target = plans.ok ? plans.data.find((plan) => plan.id === editing) : undefined;

  return (
    <>
      <PageHeader
        title="Plans"
        description="What JEIGER sells, per audience. A plan is seeded with identity and nothing commercial — no price, no interval, no entitlements — so a seeded plan is a draft somebody has to finish."
        actions={
          <nav className="flex gap-2" aria-label="Audience">
            {FEATURE_AUDIENCES.map((value) => (
              <Link
                key={value}
                href={`/subscriptions/plans?audience=${value}` as Route}
                className={`rounded-card border px-3 py-1 text-sm ${
                  value === audience
                    ? 'border-border-strong bg-surface-muted font-medium'
                    : 'border-border'
                }`}
                aria-current={value === audience ? 'page' : undefined}
              >
                {value}
              </Link>
            ))}
          </nav>
        }
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{PLAN_FORM_OUTCOMES[outcome]}</output>
      )}

      <Panel
        title={`${audience} plans`}
        description="Every plan of this audience, in whatever state. A draft is not sellable; an active plan must have a price unless it is the default."
      >
        {plans.ok ? (
          <DataTable
            caption="Plans for the selected audience, with their price, interval and status."
            empty="No plans for this audience. PLAN_CATALOGUE seeds thirteen across the three, so an empty list means the seed has not been run against this database."
            columns={[
              { key: 'name', header: 'Plan' },
              { key: 'slug', header: 'Slug', mono: true },
              { key: 'price', header: 'Price', numeric: true },
              { key: 'interval', header: 'Interval', mono: true },
              { key: 'trial', header: 'Trial', numeric: true },
              { key: 'status', header: 'Status' },
              { key: 'links', header: '' },
            ]}
            rows={plans.data.map((plan) => ({
              key: plan.id,
              cells: {
                name: (
                  <span className="flex flex-wrap items-baseline gap-2">
                    {plan.name}
                    {plan.isDefault ? (
                      <Badge mono size="sm" tone="uv">
                        audience default
                      </Badge>
                    ) : null}
                  </span>
                ),
                slug: plan.slug,
                price:
                  plan.price === null ? (
                    <span className="text-foreground-subtle">unpriced</span>
                  ) : (
                    formatMoney(plan.price.amount, plan.price.currency)
                  ),
                interval: plan.interval,
                trial: plan.trialDays === 0 ? '—' : `${plan.trialDays} d`,
                status: (
                  <Badge mono size="sm" tone={plan.status === 'active' ? 'success' : 'neutral'}>
                    {plan.status}
                  </Badge>
                ),
                links: (
                  <span className="flex gap-3 text-xs">
                    {canEdit ? (
                      <Link
                        className="text-link underline underline-offset-2"
                        href={`/subscriptions/plans?audience=${audience}&edit=${plan.id}` as Route}
                      >
                        edit
                      </Link>
                    ) : null}
                    <Link
                      className="text-link underline underline-offset-2"
                      href={`/subscriptions/entitlements?planId=${plan.id}` as Route}
                    >
                      matrix
                    </Link>
                    <Link
                      className="text-link underline underline-offset-2"
                      href={planSubscribersPath(plan.id) as Route}
                      aria-label={`Subscribers of ${plan.name}`}
                    >
                      subscribers
                    </Link>
                  </span>
                ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={plans.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel
          title={target === undefined ? 'Create a plan' : `Edit ${target.name}`}
          description={
            target === undefined
              ? 'Slug and audience are identity and cannot be changed afterwards.'
              : 'Slug and audience are absent because they cannot change: a slug is cached in every upgradePath a client holds.'
          }
        >
          <PlanForm
            plan={target}
            csrfField={<CsrfField />}
            initialAudience={audience}
            // TASK-329 · add-ons by name: the other plans of the audience on screen.
            addOnChoices={addOnChoicesFor(plans.ok ? plans.data : [], target, audience)}
          />
        </Panel>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.plan.read</span> and not{' '}
          <span className="font-mono">permission.plan.edit</span>, so the plans are listed and no
          builder is offered.
        </output>
      )}
    </>
  );
}

function pickAudience(value: string | undefined): FeatureAudience {
  const found = FEATURE_AUDIENCES.find((audience) => audience === value);
  return found ?? 'consumer';
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
