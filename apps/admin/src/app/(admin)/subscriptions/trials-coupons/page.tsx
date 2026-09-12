/**
 * Subscriptions ▸ Trials/Coupons (`PLAN-1`, `PLAN-3`, feature map §29, §40).
 *
 * Two ways a subscriber pays less than the list price, on one screen because an
 * operator deciding a promotion is choosing between them.
 *
 * A **trial** is a plan field — `trialDays` — so it is read here across every
 * plan and edited on the builder. A **coupon** is its own row with its own
 * lifecycle, and this is its console.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { CouponToggle, CreateCouponForm } from '@/components/subscriptions/coupon-forms';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { listCoupons, listPlans } from '@/lib/server/subscriptions';

export const metadata: Metadata = { title: 'Trials/Coupons' };

export default async function TrialsCouponsPage(): Promise<React.JSX.Element> {
  const [session, coupons, plans] = await Promise.all([
    currentSession(),
    listCoupons(),
    listPlans(),
  ]);

  const canEdit = session !== undefined && can(session, 'permission.plan.edit');
  const withTrials = plans.ok ? plans.data.filter((plan) => plan.trialDays > 0) : [];

  return (
    <>
      <PageHeader
        title="Trials/Coupons"
        description="The two ways somebody pays less than the list price. A trial belongs to a plan; a coupon is its own row, and it has no edit — a redeemed one is part of somebody's billing history."
      />

      <Panel
        title="Coupons"
        description="Create and withdraw. There is deliberately no edit: changing a redeemed coupon's value would rewrite what somebody was charged."
      >
        {coupons.ok ? (
          <DataTable
            caption="Every coupon, its discount, how long it lasts, how many times it has been redeemed, and whether it is live."
            empty="No coupons exist."
            columns={[
              { key: 'code', header: 'Code', mono: true },
              { key: 'name', header: 'Name' },
              { key: 'discount', header: 'Discount' },
              { key: 'duration', header: 'Duration' },
              { key: 'redeemed', header: 'Redeemed', numeric: true },
              { key: 'scope', header: 'Scope' },
              { key: 'state', header: 'State' },
            ]}
            rows={coupons.data.map((coupon) => ({
              key: coupon.id,
              cells: {
                code: coupon.code,
                name: coupon.name,
                discount:
                  coupon.kind === 'pct' ? (
                    <span className="font-mono">{`${coupon.value / 100}%`}</span>
                  ) : (
                    <span className="font-mono">
                      {formatMoney(coupon.value, coupon.currency ?? 'USD')}
                    </span>
                  ),
                duration: (
                  <span className="font-mono text-xs">
                    {coupon.duration}
                    {coupon.durationInPeriods === null ? '' : ` × ${coupon.durationInPeriods}`}
                  </span>
                ),
                redeemed:
                  coupon.maxRedemptions === null
                    ? `${coupon.redeemedCount} / ∞`
                    : `${coupon.redeemedCount} / ${coupon.maxRedemptions}`,
                scope: (
                  <span className="flex flex-wrap gap-1.5">
                    <Badge mono size="sm">
                      {coupon.planIds.length === 0
                        ? 'every plan'
                        : `${coupon.planIds.length} plans`}
                    </Badge>
                    <Badge mono size="sm">
                      {coupon.countries.length === 0 ? 'everywhere' : coupon.countries.join(', ')}
                    </Badge>
                  </span>
                ),
                state: (
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge mono size="sm" tone={coupon.active ? 'success' : 'neutral'}>
                      {coupon.active ? 'active' : 'withdrawn'}
                    </Badge>
                    {coupon.expiresAt === null ? null : (
                      <span className="font-mono text-xs text-foreground-subtle">
                        {`until ${coupon.expiresAt.slice(0, 10)}`}
                      </span>
                    )}
                    {canEdit ? <CouponToggle coupon={coupon} csrfField={<CsrfField />} /> : null}
                  </span>
                ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={coupons.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel title="Issue a coupon">
          <CreateCouponForm csrfField={<CsrfField />} />
        </Panel>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.plan.read</span> and not{' '}
          <span className="font-mono">permission.plan.edit</span>, so the coupons are listed and no
          controls are offered.
        </output>
      )}

      <Panel title="Trials" description="A plan field, not a table. Edited on the plan builder.">
        {plans.ok ? (
          withTrials.length === 0 ? (
            <p className="text-sm text-foreground-muted">
              No plan offers a trial. <span className="font-mono">trialDays</span> is zero on all of
              them, which is the seeded default — a trial is a commercial decision the catalogue
              deliberately leaves unmade.
            </p>
          ) : (
            <ul className="space-y-1 text-sm">
              {withTrials.map((plan) => (
                <li key={plan.id} className="flex flex-wrap items-baseline gap-2">
                  <Link
                    className="text-link underline underline-offset-2"
                    href={`/subscriptions/plans?audience=${plan.audience}&edit=${plan.id}` as Route}
                  >
                    {plan.name}
                  </Link>
                  <Badge mono size="sm">{`${plan.trialDays} days`}</Badge>
                  <Badge mono size="sm">
                    {plan.audience}
                  </Badge>
                </li>
              ))}
            </ul>
          )
        ) : (
          <ReadNotice reason={plans.reason} />
        )}
      </Panel>
    </>
  );
}
