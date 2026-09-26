/**
 * Subscriptions ▸ Lifetime Plans (feature map §39 "Subscription bundles &
 * lifetime plans": "Duration catalog, lifetime plan (non-renewing, perpetual
 * entitlement, refund policy), store-product mapping (Apple/Google SKUs)";
 * `MON-3`; TASK-092e over TASK-092b's plans and `billing.lifetime_refund_policy`;
 * ADR-122).
 *
 * ## A view of the plan builder, and the refund policy's home
 *
 * A lifetime plan is an ordinary `plans` row whose interval is `lifetime`, so
 * it is **written by the plan builder** — this page draws the same form with
 * the interval already chosen, and each row links to its edit on Plans. What
 * is new is what the page says about one: it is one payment, it never renews,
 * and a store sells it as a non-consumable (Apple) or one-time product (Play).
 *
 * An audience **default** is `lifetime` too — the schema requires it — but is
 * held by everybody without paying, so it is not listed (`lifetimePlansOf`).
 *
 * ## Built once the renewal rule existed
 *
 * The node was held back until TASK-092b's API, because a builder that offered
 * `lifetime` before the database refused a renewal on it would have sold a
 * plan that renewed.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge, formatMoney } from '@jeiger/ui';

import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PlanForm } from '@/components/subscriptions/plan-form';
import { DataTable } from '@/components/table';
import { PLANS_PATH, lifetimePlansOf } from '@/lib/monetization-consoles';
import { PLAN_FORM_OUTCOMES, planFormOutcomeOf } from '@/lib/plan-form';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';
import { listPlans } from '@/lib/server/subscriptions';

export const metadata: Metadata = { title: 'Lifetime Plans' };

/** The config row this page is the home of. */
const SETTINGS_KEYS: readonly string[] = ['billing.lifetime_refund_policy'];

export default async function LifetimePlansPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const outcome = planFormOutcomeOf((await searchParams)['done']);
  const [session, plans, settings] = await Promise.all([
    currentSession(),
    listPlans(),
    listConfig(),
  ]);
  if (session === undefined) notFound();
  const canEdit = can(session, 'permission.plan.edit');
  const { sold: lifetime, placeholders } = plans.ok
    ? lifetimePlansOf(plans.data)
    : { sold: [], placeholders: [] };

  return (
    <>
      <PageHeader
        title="Lifetime Plans"
        description="Plans bought once and kept for good: one payment, a perpetual entitlement no invoice, store notification, dunning job or sweep can renew, and a refund policy of their own."
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{PLAN_FORM_OUTCOMES[outcome]}</output>
      )}

      <Panel
        title="Lifetime plans"
        description="Every priced or live plan whose interval is lifetime, across the three audiences. The audience defaults are left out — they are held by everybody without paying."
      >
        {plans.ok ? (
          lifetime.length === 0 ? (
            <EmptyNotice>
              No lifetime plan exists, so nothing is sold as a one-off.{' '}
              {canEdit ? 'Create one below.' : 'Creating one needs permission.plan.edit.'}
            </EmptyNotice>
          ) : (
            <DataTable
              caption="Lifetime plans with their price, status and store products."
              empty="No lifetime plans."
              columns={[
                { key: 'name', header: 'Plan' },
                { key: 'audience', header: 'Audience', mono: true },
                { key: 'price', header: 'Price', numeric: true },
                { key: 'status', header: 'Status' },
                { key: 'stores', header: 'Store products', mono: true },
                { key: 'links', header: '' },
              ]}
              rows={lifetime.map((plan) => ({
                key: plan.id,
                cells: {
                  name: (
                    <span className="flex flex-col">
                      <span>{plan.name}</span>
                      <span className="font-mono text-xs text-foreground-muted">{plan.slug}</span>
                    </span>
                  ),
                  audience: plan.audience,
                  price:
                    plan.price === null ? (
                      <span className="text-foreground-subtle">unpriced</span>
                    ) : (
                      formatMoney(plan.price.amount, plan.price.currency)
                    ),
                  status: (
                    <Badge mono size="sm" tone={plan.status === 'active' ? 'success' : 'neutral'}>
                      {plan.status}
                    </Badge>
                  ),
                  stores:
                    plan.storeProducts === null ? (
                      <span className="text-foreground-subtle">web only</span>
                    ) : (
                      <span className="flex flex-col text-xs">
                        <span>Apple non-consumable: {plan.storeProducts.apple ?? '—'}</span>
                        <span>Play one-time: {plan.storeProducts.google ?? '—'}</span>
                      </span>
                    ),
                  links: (
                    <span className="flex gap-3 text-xs">
                      {canEdit ? (
                        <Link
                          className="text-link underline underline-offset-2"
                          href={`${PLANS_PATH}?audience=${plan.audience}&edit=${plan.id}` as Route}
                        >
                          Edit
                        </Link>
                      ) : null}
                      <Link
                        className="text-link underline underline-offset-2"
                        href={`/subscriptions/entitlements?planId=${plan.id}` as Route}
                      >
                        matrix
                      </Link>
                    </span>
                  ),
                },
              }))}
            />
          )
        ) : (
          <ReadNotice reason={plans.reason} />
        )}
        {placeholders.length === 0 ? null : (
          <p className="mt-3 text-sm text-foreground-muted" data-testid="lifetime-placeholders">
            {placeholders.length} unpriced draft {placeholders.length === 1 ? 'plan' : 'plans'} (
            <span className="font-mono">{placeholders.map((plan) => plan.slug).join(', ')}</span>)
            carry the lifetime interval only because the plan seed gives every placeholder one — a
            plan must have an interval, and nobody has chosen theirs. They are not lifetime plans
            until somebody prices them as one on Plans.
          </p>
        )}
      </Panel>

      <Panel
        title="What a lifetime plan is"
        description="The rules TASK-092b put in the API and the database."
      >
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>
            <strong>One payment.</strong> Sold through a single charge, never a subscription: the
            ordinary checkout and plan changes refuse it. No coupon applies.
          </li>
          <li>
            <strong>Never renews.</strong> The purchase becomes one perpetual subscription row with
            no period end and no renewal date, and the database refuses any renewal column on it.
            Cancel, snooze and resume answer “not renewing”. MRR counts it zero.
          </li>
          <li>
            <strong>No trial, intro offer or grace period</strong> — each only means something
            between two payments. Not priced per group, and not free for first-time organizers.
          </li>
          <li>
            <strong>The interval is locked once anybody holds the plan</strong>: moving it across
            the lifetime boundary would change what they bought.
          </li>
          <li>
            <strong>Stores:</strong> map an App Store non-consumable or a Play one-time product in
            the plan's store products. An auto-renewing product mapped to a lifetime plan is refused
            as unknown.
          </li>
          <li>
            <strong>Refunds</strong> follow the policy below: inside its window the buyer may refund
            it themselves, and whether a refund ends the plan is its{' '}
            <span className="font-mono">revokeOn</span>. Subscriptions' own window is{' '}
            <span className="font-mono">billing.refund_window_days</span>.
          </li>
        </ul>
      </Panel>

      {canEdit ? (
        <Panel
          title="Create a lifetime plan"
          description="The plan builder with the interval set to lifetime. Slug and audience are identity and cannot be changed afterwards; a draft sells nothing."
        >
          <PlanForm csrfField={<CsrfField />} initialInterval="lifetime" returnTo="lifetime" />
        </Panel>
      ) : null}

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={SETTINGS_KEYS}
        emptyMessage="The lifetime refund policy is not catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
