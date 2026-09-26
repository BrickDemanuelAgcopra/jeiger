/**
 * Monetization ▸ Dynamic Pricing (feature map §39 "Dynamic pricing engine":
 * "price books per country/currency/platform, price tests (A/B), promo & intro
 * offers, store-price parity rules, price-change scheduling"; `MON-3`;
 * TASK-092e over TASK-092c's `/admin/plans/:id/prices`, `…/quote`,
 * `/admin/pricing/{tests,parity}` and `/admin/finance/price-tests/:id/results`;
 * ADR-123).
 *
 * ## One plan at a time
 *
 * A price book is a plan's. The page opens on a plan picker and draws the
 * book, the tests, the parity report and the quote for the plan in the
 * address bar — so a link to "the Pro book" is a link.
 *
 * ## What a row's state means, and what it does not
 *
 * A row is *scheduled*, *in its window* or *ended* — its own dates at the
 * server's `now`. "In its window" is not "charged": the most specific row in
 * force wins (variant, then country, then platform, then the latest), and the
 * plan's own price, geo pricing and intro offer are the book's oldest rows.
 * The **quote** panel is where the question "what would this buyer pay?" is
 * answered, by the same `PLAN_PRICING` the checkout asks.
 *
 * ## Results are sales, not a conversion rate
 *
 * Nothing records who *saw* a price, so a test's results are subscriptions
 * started under each variant and how many still entitle — the API does not
 * pretend a rate (PRD §12 q800), and neither does this page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge, Button, Input, Select, formatMoney } from '@jeiger/ui';
import {
  PRICE_PLATFORMS,
  type Plan,
  type PriceTest,
  type PriceTestResults,
} from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import {
  CreatePriceTestForm,
  EndPriceForm,
  PriceTestStatusForms,
  SchedulePriceForm,
  WithdrawPriceForm,
} from '@/components/monetization/price-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  DYNAMIC_PRICING_PATH,
  MONETIZATION_OUTCOMES,
  PLANS_PATH,
  monetizationOutcomeOf,
  priceRowControls,
  priceRowStateAt,
  quoteQueryOf,
  utcInputValue,
} from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import {
  priceParity,
  priceQuote,
  priceRows,
  priceTestResults,
  priceTests,
} from '@/lib/server/monetization';
import type { ReadResult } from '@/lib/server/read';
import { currentSession } from '@/lib/server/roles';
import { listPlans } from '@/lib/server/subscriptions';

export const metadata: Metadata = { title: 'Dynamic Pricing' };

/** The config row this page is the home of: the store-price parity tolerance. */
const SETTINGS_KEYS: readonly string[] = ['billing.store_price_parity_tolerance_bps'];

const STATE_TONE = { scheduled: 'warning', in_window: 'success', ended: 'neutral' } as const;
const STATE_LABEL = { scheduled: 'scheduled', in_window: 'in its window', ended: 'ended' } as const;

export default async function DynamicPricingPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const now = new Date();
  const outcome = monetizationOutcomeOf(query['done']);

  const [session, plans, settings] = await Promise.all([
    currentSession(),
    listPlans(),
    listConfig(),
  ]);
  if (session === undefined) notFound();
  const canEdit = can(session, 'permission.plan.edit');

  const planId = typeof query['planId'] === 'string' ? query['planId'] : undefined;
  const plan = plans.ok ? plans.data.find((entry) => entry.id === planId) : undefined;

  return (
    <>
      <PageHeader
        title="Dynamic Pricing"
        description="A plan's price book — prices per country, platform and test variant, each in force for a window — the price tests that assign buyers a variant, what the checkout would charge any one buyer, and whether the stores agree with the web."
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{MONETIZATION_OUTCOMES[outcome]}</output>
      )}

      <Panel
        title="Plan"
        description="Every plan of every audience. The book, tests and parity below are this plan's."
      >
        {plans.ok ? (
          <form
            method="get"
            action={DYNAMIC_PRICING_PATH}
            className="flex flex-wrap items-end gap-2"
          >
            <Select
              name="planId"
              label="Plan"
              defaultValue={plan?.id ?? ''}
              options={[
                { value: '', label: 'Choose a plan…' },
                ...plans.data.map((entry) => ({
                  value: entry.id,
                  label: `${entry.audience} · ${entry.name} (${entry.interval}, ${entry.status})`,
                })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Open book
            </Button>
          </form>
        ) : (
          <ReadNotice reason={plans.reason} />
        )}
        {planId !== undefined && plans.ok && plan === undefined ? (
          <p className="mt-2 text-sm text-warning">There is no plan with that id.</p>
        ) : null}
      </Panel>

      {plan === undefined ? null : (
        <PlanBook
          plan={plan}
          canEdit={canEdit}
          canReadResults={can(session, 'permission.analytics.view')}
          now={now}
          query={query}
        />
      )}

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={SETTINGS_KEYS}
        emptyMessage="The store-price parity tolerance is not catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}

async function PlanBook({
  plan,
  canEdit,
  canReadResults,
  now,
  query,
}: {
  readonly plan: Plan;
  readonly canEdit: boolean;
  readonly canReadResults: boolean;
  readonly now: Date;
  readonly query: Readonly<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const asked = query['quote'] === '1';
  const quoteQuery = quoteQueryOf(query);

  const [rows, tests, parity, quote] = await Promise.all([
    priceRows(plan.id),
    priceTests(plan.id),
    priceParity(plan.id),
    asked ? priceQuote(plan.id, quoteQuery) : Promise.resolve(undefined),
  ]);
  const openTests = tests.ok ? tests.data.items.filter((test) => test.status !== 'ended') : [];
  const results: ReadonlyMap<string, ReadResult<PriceTestResults>> = canReadResults
    ? new Map(
        await Promise.all(
          (tests.ok ? tests.data.items : [])
            .filter((test) => test.status !== 'draft')
            .map(async (test) => [test.id, await priceTestResults(test.id)] as const),
        ),
      )
    : new Map();

  return (
    <>
      <Panel
        title={`Price book — ${plan.name}`}
        description={
          <>
            Newest first. The plan's own price, geo pricing and intro offer are the book's oldest
            rows and are edited on{' '}
            <Link
              href={`${PLANS_PATH}?audience=${plan.audience}&edit=${plan.id}` as Route}
              className="underline underline-offset-4"
            >
              Subscriptions ▸ Plans
            </Link>
            ; a row here that is as specific replaces them by being newer.
          </>
        }
      >
        <p className="mb-3 text-sm text-foreground-muted">
          <span className="font-mono">{plan.slug}</span> · {plan.interval} · own price{' '}
          {plan.price === null ? 'none' : formatMoney(plan.price.amount, plan.price.currency)}
          {plan.quantityRule === null
            ? ''
            : ` · per group, at least ${plan.quantityRule.minimumQuantity}`}
        </p>
        {rows.ok ? (
          rows.data.items.length === 0 ? (
            <EmptyNotice>
              No book row. The plan prices from its own fields everywhere it is sold.
            </EmptyNotice>
          ) : (
            <DataTable
              caption="The plan's price book rows, newest first."
              empty="No rows."
              columns={[
                { key: 'state', header: 'State' },
                { key: 'country', header: 'Country', mono: true },
                { key: 'platform', header: 'Platform', mono: true },
                { key: 'price', header: 'Price', numeric: true },
                { key: 'intro', header: 'Intro offer' },
                { key: 'variant', header: 'Test variant', mono: true },
                { key: 'window', header: 'Window (UTC)', mono: true },
                { key: 'controls', header: '' },
              ]}
              rows={rows.data.items.map((row) => {
                const state = priceRowStateAt(row, now);
                const controls = priceRowControls(state);
                return {
                  key: row.id,
                  cells: {
                    state: (
                      <Badge mono size="sm" tone={STATE_TONE[state]}>
                        {STATE_LABEL[state]}
                      </Badge>
                    ),
                    country: row.country ?? 'any',
                    platform: row.platform ?? 'any',
                    price: formatMoney(row.amount, row.currency),
                    intro:
                      row.intro === null
                        ? '—'
                        : `${formatMoney(row.intro.amount, row.currency)} × ${row.intro.periods}`,
                    variant: row.variant ?? '—',
                    window: `${row.effectiveFrom.slice(0, 16)} → ${
                      row.effectiveUntil === null ? 'open' : row.effectiveUntil.slice(0, 16)
                    }`,
                    controls: canEdit ? (
                      <div className="flex flex-wrap items-end gap-2">
                        {controls.end ? (
                          <EndPriceForm
                            csrfField={<CsrfField />}
                            planId={plan.id}
                            priceId={row.id}
                            defaultUntil={utcInputValue(now)}
                          />
                        ) : null}
                        {controls.withdraw ? (
                          <WithdrawPriceForm
                            csrfField={<CsrfField />}
                            planId={plan.id}
                            priceId={row.id}
                          />
                        ) : null}
                      </div>
                    ) : null,
                  },
                };
              })}
            />
          )
        ) : (
          <ReadNotice reason={rows.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel
          title="Schedule a price"
          description="Written once. A price change is the next row, written ahead of time; ending a row early is the only later edit, and a row not yet in force may be withdrawn."
        >
          <SchedulePriceForm csrfField={<CsrfField />} planId={plan.id} tests={openTests} />
        </Panel>
      ) : null}

      <Panel
        title="Quote"
        description="What the checkout would charge one buyer — the book resolved for a country, platform, account (their test variant) and instant. A visitor is priced as control."
      >
        <form method="get" action={DYNAMIC_PRICING_PATH} className="space-y-3">
          <input type="hidden" name="planId" value={plan.id} />
          <input type="hidden" name="quote" value="1" />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Input
              name="country"
              label="Buyer country"
              mono
              maxLength={2}
              defaultValue={quoteQuery.country ?? ''}
            />
            <Select
              name="platform"
              label="Buyer platform"
              defaultValue={quoteQuery.platform ?? 'web'}
              options={PRICE_PLATFORMS.map((value) => ({ value, label: value }))}
            />
            <Input
              name="userId"
              label="Buyer account id"
              mono
              hint="Optional. Their variant of a running test."
              defaultValue={quoteQuery.userId ?? ''}
            />
            <Input
              name="at"
              label="At (UTC)"
              type="datetime-local"
              mono
              hint="Optional. Empty: now."
              defaultValue={quoteQuery.at === undefined ? '' : quoteQuery.at.slice(0, 16)}
            />
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Quote
          </Button>
        </form>
        {quote === undefined ? null : quote.ok ? (
          <dl
            className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]"
            data-testid="price-quote"
          >
            <dt className="text-foreground-muted">First charge</dt>
            <dd className="font-mono">{formatMoney(quote.data.amount, quote.data.currency)}</dd>
            <dt className="text-foreground-muted">List price</dt>
            <dd className="font-mono">{formatMoney(quote.data.listAmount, quote.data.currency)}</dd>
            <dt className="text-foreground-muted">Intro offer</dt>
            <dd className="font-mono">
              {quote.data.introAmount === null
                ? '—'
                : `${formatMoney(quote.data.introAmount, quote.data.currency)} for ${quote.data.introPeriods} period(s)`}
            </dd>
            <dt className="text-foreground-muted">Priced by</dt>
            <dd className="font-mono">
              {quote.data.priceRowId === null
                ? "the plan's own fields"
                : `book row ${quote.data.priceRowId.slice(0, 8)}`}
            </dd>
            <dt className="text-foreground-muted">Test variant</dt>
            <dd className="font-mono">
              {quote.data.priceTest === null ? 'none' : quote.data.priceTest.variant}
            </dd>
            <dt className="text-foreground-muted">Asked for</dt>
            <dd className="font-mono">
              {quote.data.country ?? 'no country'} · {quote.data.platform} ·{' '}
              {quote.data.at.slice(0, 16)}
            </dd>
          </dl>
        ) : quote.reason === 'not_found' ? (
          <output className="mt-3 block text-sm text-foreground-muted" data-testid="price-quote">
            This plan is not sold to that buyer — not on sale, not priced there, or not sold in that
            country.
          </output>
        ) : (
          <div className="mt-3">
            <ReadNotice reason={quote.reason} />
          </div>
        )}
      </Panel>

      <Panel
        title="Price tests"
        description="Draft → running → ended, and nothing back: a restarted test mixes two cohorts. One running test per plan. Buyers are assigned by the flags' hash rollout."
      >
        {tests.ok ? (
          tests.data.items.length === 0 ? (
            <EmptyNotice>No price test on this plan.</EmptyNotice>
          ) : (
            <DataTable
              caption="Price tests on this plan, newest first, with what each variant sold."
              empty="No tests."
              columns={[
                { key: 'test', header: 'Test' },
                { key: 'status', header: 'Status' },
                { key: 'variants', header: 'Variants', mono: true },
                { key: 'results', header: 'Sold (still entitling)' },
                { key: 'controls', header: '' },
              ]}
              rows={tests.data.items.map((test) => ({
                key: test.id,
                cells: {
                  test: (
                    <span className="flex flex-col">
                      <span>{test.name}</span>
                      <span className="font-mono text-xs text-foreground-muted">{test.key}</span>
                    </span>
                  ),
                  status: (
                    <Badge mono size="sm" tone={test.status === 'running' ? 'success' : 'neutral'}>
                      {test.status}
                    </Badge>
                  ),
                  variants: test.variants
                    .map((variant) => `${variant.key} ${(variant.weightBps / 100).toFixed(0)}%`)
                    .join(' · '),
                  results: resultsCell(test, canReadResults, results.get(test.id)),
                  controls: canEdit ? (
                    <PriceTestStatusForms csrfField={<CsrfField />} planId={plan.id} test={test} />
                  ) : null,
                },
              }))}
            />
          )
        ) : (
          <ReadNotice reason={tests.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel
          title="Create a price test"
          description="A draft until it is started. A variant's price is a book row naming the test and the variant; `control` is priced by the book."
        >
          <CreatePriceTestForm csrfField={<CsrfField />} planId={plan.id} />
        </Panel>
      ) : null}

      <Panel
        title="Store-price parity"
        description="The book's web, App Store and Play prices per country, against the tolerance below. A store sells at the price set in its own console; this says where that should agree with the web."
      >
        {parity.ok ? (
          parity.data.rows.length === 0 ? (
            <EmptyNotice>No country is priced for more than one platform.</EmptyNotice>
          ) : (
            <DataTable
              caption={`Web and store prices per country, tolerance ${parity.data.toleranceBps} bps.`}
              empty="No rows."
              columns={[
                { key: 'country', header: 'Country', mono: true },
                { key: 'web', header: 'Web', numeric: true },
                { key: 'apple', header: 'App Store', numeric: true },
                { key: 'google', header: 'Play', numeric: true },
              ]}
              rows={parity.data.rows.map((row) => ({
                key: row.country ?? 'any',
                cells: {
                  country: row.country ?? 'any',
                  web: row.web === null ? '—' : formatMoney(row.web.amount, row.web.currency),
                  apple: storeCell(row.apple, row.appleWithinTolerance),
                  google: storeCell(row.google, row.googleWithinTolerance),
                },
              }))}
            />
          )
        ) : (
          <ReadNotice reason={parity.reason} />
        )}
      </Panel>
    </>
  );
}

function resultsCell(
  test: PriceTest,
  canRead: boolean,
  result: ReadResult<PriceTestResults> | undefined,
): React.ReactNode {
  if (test.status === 'draft') return <span className="text-foreground-subtle">not started</span>;
  if (!canRead) {
    return <span className="text-foreground-subtle">needs permission.analytics.view</span>;
  }
  if (result === undefined) return '—';
  if (!result.ok) return <ReadNotice reason={result.reason} />;
  if (result.data.variants.length === 0) {
    return <span className="text-foreground-subtle">nothing sold yet</span>;
  }
  return (
    <span className="flex flex-col font-mono text-xs">
      {result.data.variants.map((variant) => (
        <span key={variant.variant}>
          {variant.variant}: {variant.subscriptions} ({variant.active})
        </span>
      ))}
    </span>
  );
}

function storeCell(
  price: { readonly amount: number; readonly currency: string } | null,
  within: boolean | null,
): React.ReactNode {
  if (price === null) return '—';
  return (
    <span className="flex items-center justify-end gap-2">
      {formatMoney(price.amount, price.currency)}
      {within === null ? null : (
        <Badge mono size="sm" tone={within ? 'success' : 'warning'}>
          {within ? 'within' : 'outside'}
        </Badge>
      )}
    </span>
  );
}
