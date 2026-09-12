/**
 * Subscriptions ▸ Pricing/Geo (`PLAN-1`, feature map §29, §40).
 *
 * What a plan costs, where it is sold, and where it costs something else. Three
 * fields of the same `plans` row seen together across every plan at once, which
 * is the view the builder cannot give: "is anything priced in EUR" and "which
 * plans are unavailable in Germany" are questions about the *set*.
 *
 * ## Editing is the builder's job and this screen says where
 *
 * One editor per field family is the rule the whole console follows. Pricing is
 * three fields of `PlanInput`, so it is edited on Plans — a second editor here
 * would be a second place for `geoPricing`'s shape to drift from the schema.
 *
 * ## Money is minor units and is rendered as money
 *
 * `formatMoney` is `@jeiger/ui`'s, the same helper every surface uses. A
 * console that printed `499` would be a console somebody reads as £499.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import type { GeoPricing } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { listPlans } from '@/lib/server/subscriptions';

export const metadata: Metadata = { title: 'Pricing/Geo' };

export default async function PricingGeoPage(): Promise<React.JSX.Element> {
  const plans = await listPlans();

  return (
    <>
      <PageHeader
        title="Pricing/Geo"
        description="Every plan's price, its per-country overrides, its intro offer and where it may be sold — across all three audiences at once."
      />

      <Panel
        title="Prices"
        description="A plan with no price is a draft. An active plan must have one unless it is its audience's default, which the schema enforces."
      >
        {plans.ok ? (
          <DataTable
            caption="Every plan, its base price and interval, its per-country overrides, its intro offer and its country eligibility."
            empty="No plans exist yet."
            columns={[
              { key: 'plan', header: 'Plan' },
              { key: 'price', header: 'Base price', numeric: true },
              { key: 'geo', header: 'Country overrides' },
              { key: 'intro', header: 'Intro offer' },
              { key: 'countries', header: 'Sold in' },
              { key: 'tax', header: 'Tax' },
            ]}
            rows={plans.data.map((plan) => ({
              key: plan.id,
              cells: {
                plan: (
                  <span className="flex flex-wrap items-baseline gap-2">
                    {plan.name}
                    <Badge mono size="sm">
                      {plan.audience}
                    </Badge>
                    {plan.status === 'active' ? null : (
                      <Badge mono size="sm" tone="neutral">
                        {plan.status}
                      </Badge>
                    )}
                  </span>
                ),
                price:
                  plan.price === null ? (
                    <span className="text-foreground-subtle">unpriced</span>
                  ) : (
                    `${formatMoney(plan.price.amount, plan.price.currency)} / ${plan.interval}`
                  ),
                geo: <GeoPrices pricing={plan.geoPricing} />,
                intro:
                  plan.introOffer === null ? (
                    <span className="text-xs text-foreground-subtle">none</span>
                  ) : (
                    <span className="font-mono text-xs">
                      {`${formatMoney(plan.introOffer.price.amount, plan.introOffer.price.currency)} × ${plan.introOffer.periods}`}
                    </span>
                  ),
                countries:
                  plan.countryEligibility.length === 0 ? (
                    <span className="text-xs text-foreground-subtle">everywhere</span>
                  ) : (
                    <span className="font-mono text-xs">{plan.countryEligibility.join(', ')}</span>
                  ),
                tax:
                  plan.tax === null ? (
                    <span className="text-xs text-foreground-subtle">unset</span>
                  ) : (
                    <span className="font-mono text-xs">
                      {plan.tax.category ?? 'no category'} ·{' '}
                      {plan.tax.pricesIncludeTax ? 'inclusive' : 'exclusive'}
                    </span>
                  ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={plans.reason} />
        )}
      </Panel>

      <Panel title="Changing any of this">
        <p className="text-sm text-foreground-muted">
          Every field above is part of a plan and is edited on{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/subscriptions/plans' as Route}
          >
            Subscriptions ▸ Plans
          </Link>
          . A second editor here would be a second place for{' '}
          <span className="font-mono">geoPricing</span>&rsquo;s shape to drift from the schema that
          validates it. The tax column is a <em>category</em> and never a rate: rates are{' '}
          <span className="font-mono">tax.default_rate_bps</span> and its region overrides, because
          a rate frozen into a plan row would make a legal change into a deploy.
        </p>
      </Panel>
    </>
  );
}

/**
 * A plan's per-country overrides, as badges.
 *
 * A component rather than an inline cell because it branches: a plan with no
 * overrides says so in words, and a cell that rendered an empty row of badges
 * would read as a rendering failure.
 */
function GeoPrices({ pricing }: { readonly pricing: GeoPricing }): React.JSX.Element {
  const entries = Object.entries(pricing);
  if (entries.length === 0) return <span className="text-xs text-foreground-subtle">none</span>;

  return (
    <span className="flex flex-wrap gap-1.5">
      {entries.map(([country, price]) => (
        <Badge key={country} mono size="sm">
          {`${country} ${formatMoney(price.amount, price.currency)}`}
        </Badge>
      ))}
    </span>
  );
}
