/**
 * Monetization ▸ White-label Brands (TASK-107e · `MON-4`; feature map §39
 * "White-label / multi-brand deployments", §40; ADR-011, ADR-170, ADR-171).
 * Replaces the TASK-107 placeholder.
 *
 * - **How it works** — the `white_label` switch, how a request finds its
 *   brand, what the operator writes and what JEIGER does, pricing and the
 *   operator's rev-share as `fee_schedule` rows, and the hold that keeps
 *   payouts waiting until it is written.
 * - **The registry** — brands by state (keyset First/Next), each opening its
 *   own page (standing, domains, theme, feature set, rev-share).
 * - **Revenue by brand** — the cross-brand split of `/admin/finance/revenue`
 *   (`dimension=brand`, `core` for the JEIGER core), with the brands' names.
 * - **Register a brand** — for a `permission.finance.manage` holder, over the
 *   `brand`-kind partners; everybody else reads a sentence naming the key.
 *
 * Every registry read asks `permission.plan.read` (PRD §12 q1174); the
 * revenue split asks `permission.analytics.view` and says so when refused.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input, formatMoney } from '@jeiger/ui';
import { BRAND_STATES } from '@jeiger/contracts';

import { BrandForm } from '@/components/brands/forms';
import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { CsrfField } from '@/components/csrf-field';
import { FlagStates, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { one } from '@/components/pager';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import {
  BRAND_OUTCOMES,
  BRAND_PAYOUTS_PATH,
  BRAND_STATE_TONES,
  BRANDS_PATH,
  brandFilterOf,
  brandOutcomeOf,
  brandPath,
  brandRevenueLabel,
} from '@/lib/brand-consoles';
import { instantText, listHref } from '@/lib/certified-partner-consoles';
import { REVENUE_STREAMS_PATH, financeWindowOf } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import { AFFILIATES_PATH, partnerPath } from '@/lib/partner-consoles';
import { brandNames, listBrands } from '@/lib/server/brands';
import { listFlags } from '@/lib/server/flags';
import { revenueBy } from '@/lib/server/monetization';
import { listAllPartners } from '@/lib/server/partners';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'White-label Brands' };

const LINK = 'text-link underline underline-offset-2';

export default async function WhiteLabelBrandsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const outcome = brandOutcomeOf(params['done']);
  const filter = brandFilterOf(params);
  const window = financeWindowOf(one(params['from']), one(params['to']), new Date());
  const [session, brands, names, revenue, flags, operators] = await Promise.all([
    currentSession(),
    listBrands(filter),
    brandNames(),
    revenueBy('brand', window),
    listFlags(),
    listAllPartners({ kind: 'brand' }),
  ]);
  const canManage = can(session, 'permission.finance.manage');
  const liveOperators = operators.ok
    ? operators.data.items
        .filter((partner) => partner.state !== 'terminated')
        .map((partner) => ({ id: partner.id, label: `${partner.name} (${partner.state})` }))
    : [];

  return (
    <>
      <PageHeader
        title="White-label Brands"
        description="A brand is a storefront over the shared JEIGER core: its own name, theme, domains and feature set, run by a brand partner from its business dashboard. The marketplace underneath — listings, events, profiles — is one."
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {BRAND_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="How it works" description="ADR-011 (tenant isolation), ADR-170, ADR-171.">
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>
            The <Key>white_label</Key> flag switches the whole feature: while it is off no request
            is answered as a brand, no account is bound to one, and nothing here can be registered
            or claimed.
          </li>
          <li>
            A request is a brand&rsquo;s when it is addressed to one of the brand&rsquo;s{' '}
            <em>verified</em> domains, or names its slug in the <Key>x-jeiger-brand</Key> header —
            and only while the brand is <em>active</em>. A header naming another brand on a
            brand&rsquo;s domain is refused.
          </li>
          <li>
            An account belongs to the brand it signed up on and signs in only there (ADR-170).
          </li>
          <li>
            The operator writes the theme — <Key>site.name</Key>, <Key>site.logo_url</Key>,{' '}
            <Key>site.favicon_url</Key>, <Key>site.brand_colors</Key> — and JEIGER the feature set
            and every other rule, as <Key>brand:&lt;slug&gt;</Key> rows at System ▸ Config (PRD §12
            q1172).
          </li>
          <li>
            Prices: a <Key>fee_schedule</Key> row whose partner id is the operator partner prices
            that brand&rsquo;s members; with none, they pay JEIGER&rsquo;s. The operator&rsquo;s
            share of JEIGER&rsquo;s fee is the <Key>brand_rev_share</Key> stream, both written on{' '}
            <Link className={LINK} href={REVENUE_STREAMS_PATH as Route}>
              Revenue Streams
            </Link>
            .
          </li>
          <li>
            Shares are paid per brand and currency over Stripe Connect to the operator
            business&rsquo;s account once held <Key>brand.rev_share_hold_days</Key> and above{' '}
            <Key>brand.rev_share_minimums</Key>. Until the hold is written, nothing is paid (PRD §12
            q1182).
          </li>
        </ul>
      </Panel>

      <FlagStates flags={['white_label']} result={flags} title="The switch" />

      <Panel title="Registry" description="Newest first. GET /admin/brands.">
        <form
          method="get"
          action={BRANDS_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Filter brands"
        >
          <FilterSelect
            id="filter-state"
            name="state"
            label="State"
            value={filter.state}
            any="every state"
            options={BRAND_STATES.map((state) => ({ value: state, label: state }))}
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {brands.ok ? (
          <>
            <DataTable
              caption="Brands, newest first"
              columns={[
                { key: 'name', header: 'Brand' },
                { key: 'slug', header: 'Slug', mono: true },
                { key: 'state', header: 'State' },
                { key: 'operator', header: 'Operator partner', mono: true },
                { key: 'country', header: 'Country', mono: true },
                { key: 'created', header: 'Registered', mono: true },
              ]}
              rows={brands.data.items.map((brand) => ({
                key: brand.id,
                cells: {
                  name: (
                    <Link className={LINK} href={brandPath(brand.id) as Route}>
                      {brand.name}
                    </Link>
                  ),
                  slug: brand.slug,
                  state: (
                    <Badge size="sm" mono tone={BRAND_STATE_TONES[brand.state]}>
                      {brand.state}
                    </Badge>
                  ),
                  operator: (
                    <Link className={LINK} href={partnerPath(brand.operatorPartnerId) as Route}>
                      {brand.operatorPartnerId.slice(0, 8)}
                    </Link>
                  ),
                  country: brand.defaultCountry,
                  created: instantText(brand.createdAt),
                },
              }))}
              empty={
                filter.state === undefined
                  ? 'No brand is registered. Register one below.'
                  : 'No brand matches.'
              }
            />
            <KeysetPager
              path={BRANDS_PATH}
              filter={{ state: filter.state }}
              after={filter.after}
              nextAfter={brands.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={brands.reason} />
        )}
        <p className="mt-4 text-sm">
          <Link className={LINK} href={listHref(BRAND_PAYOUTS_PATH, { status: 'failed' }) as Route}>
            Failed operator payouts
          </Link>{' '}
          ·{' '}
          <Link className={LINK} href={BRAND_PAYOUTS_PATH as Route}>
            Every operator payout
          </Link>
        </p>
      </Panel>

      <Panel
        title="Revenue by brand"
        description={`${window.from} to ${window.to}, both days included. Each movement is its payer’s home brand’s, else the request’s storefront’s (ADR-170). Gross is what was charged; net is what JEIGER kept, before any operator share.`}
      >
        <form
          method="get"
          action={BRANDS_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Revenue window"
        >
          {filter.state === undefined ? null : (
            <input type="hidden" name="state" value={filter.state} />
          )}
          <Input name="from" label="From (UTC)" type="date" defaultValue={window.from} />
          <Input name="to" label="To (UTC)" type="date" defaultValue={window.to} />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {window.adjusted ? (
          <output className="mb-3 block text-sm text-warning">
            That window could not be read, so the last 30 days are shown.
          </output>
        ) : null}
        {revenue.ok ? (
          <DataTable
            caption="Revenue by brand and currency"
            empty="Nothing was charged in this window."
            columns={[
              { key: 'brand', header: 'Brand' },
              { key: 'currency', header: 'Currency', mono: true },
              { key: 'count', header: 'Charges', numeric: true },
              { key: 'gross', header: 'Gross', numeric: true },
              { key: 'net', header: 'Net', numeric: true },
              { key: 'refunded', header: 'Refunded', numeric: true },
              { key: 'chargedBack', header: 'Charged back', numeric: true },
            ]}
            rows={revenue.data.items.map((bucket) => ({
              key: `${bucket.key}:${bucket.currency}`,
              cells: {
                brand:
                  bucket.key === 'core' || !names.has(bucket.key) ? (
                    brandRevenueLabel(bucket.key, names)
                  ) : (
                    <Link className={LINK} href={brandPath(bucket.key) as Route}>
                      {brandRevenueLabel(bucket.key, names)}
                    </Link>
                  ),
                currency: bucket.currency,
                count: bucket.count,
                gross: formatMoney(bucket.gross, bucket.currency),
                net: formatMoney(bucket.net, bucket.currency),
                refunded: formatMoney(bucket.refunded, bucket.currency),
                chargedBack: formatMoney(bucket.chargedBack, bucket.currency),
              },
            }))}
          />
        ) : revenue.reason === 'forbidden' ? (
          <output className="block text-sm text-foreground-muted">
            The revenue split needs <Key>permission.analytics.view</Key>, which you do not hold.
          </output>
        ) : (
          <ReadNotice reason={revenue.reason} />
        )}
      </Panel>

      <Panel
        title="Register a brand"
        description="Registered as a draft for a brand partner. It answers no request until it is active."
      >
        {!canManage ? (
          <output className="block text-sm text-foreground-muted">
            Registering or changing a brand needs <Key>permission.finance.manage</Key>, which you do
            not hold.
          </output>
        ) : !operators.ok ? (
          <ReadNotice reason={operators.reason} />
        ) : liveOperators.length === 0 ? (
          <output className="block text-sm text-foreground-muted">
            A brand is run by a live partner of the <em>brand</em> kind, and none is registered.{' '}
            <Link className={LINK} href={AFFILIATES_PATH as Route}>
              Register one at Partnerships/Affiliates
            </Link>{' '}
            first.
          </output>
        ) : (
          <BrandForm operators={liveOperators} csrfField={<CsrfField />} />
        )}
      </Panel>
    </>
  );
}
