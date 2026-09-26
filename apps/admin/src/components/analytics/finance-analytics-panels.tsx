/**
 * Finance analytics beneath Analytics ▸ Revenue (feature map §39 "Revenue
 * attribution & finance analytics", "Pay-to-remove-ads conversion"; `MON-2`,
 * `MON-5`; TASK-092i over TASK-092g's and 092h's routes; ADR-126, ADR-127).
 *
 * Five reads, each with its own panel so a refused or failed one is a sentence
 * beside the others rather than a broken page: unit economics (ARPU, ARPPU),
 * cohort LTV, the linear trend, "remove ads" conversions per placement, and the
 * advertising invoices' CPC/CPM and market split. All five ask
 * `permission.analytics.view`, the Analytics node's.
 *
 * Every money figure is **per currency** — the API never adds currencies and
 * neither does this page — and every `null` is a dash with the reason it is
 * unmeasured. The window is the console's `?days=` (N UTC days ending
 * yesterday); cohorts are the last six UTC months and the forecast the route's
 * own defaults, because both are about months rather than the days above.
 */

import { formatMoney } from '@jeiger/ui';
import type { AnalyticsRangePreset } from '@jeiger/contracts';

import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  COHORT_MONTHS,
  adMarketLabel,
  adPlacementLabel,
  cohortOffsets,
  cohortRangeOf,
  conversionRateText,
  financeWindowForPreset,
  trendDirection,
} from '@/lib/value-driver-consoles';
import {
  adFreeConversions,
  adRevenueSplit,
  cohortLtv,
  revenueForecast,
  unitEconomics,
} from '@/lib/server/monetization';

function money(amount: number | null, currency: string): string {
  return amount === null ? '—' : formatMoney(amount, currency);
}

export async function FinanceAnalyticsPanels({
  preset,
}: {
  readonly preset: AnalyticsRangePreset;
}): Promise<React.JSX.Element> {
  const now = new Date();
  const window = financeWindowForPreset(preset, now);
  const cohortRange = cohortRangeOf(now);

  const [economics, cohorts, forecast, conversions, split] = await Promise.all([
    unitEconomics(window),
    cohortLtv(cohortRange),
    revenueForecast(),
    adFreeConversions(window),
    adRevenueSplit(window),
  ]);
  const windowText = `${window.from} to ${window.to} (UTC)`;

  return (
    <section aria-labelledby="finance-analytics-heading" className="space-y-4">
      <header className="space-y-1">
        <h2 id="finance-analytics-heading" className="type-h3">
          Finance analytics
        </h2>
        <p className="max-w-3xl text-sm text-foreground-muted">
          {`Computed from the ledger when this page is read, over the same ${String(preset)} days as the figures above (${windowText}). A sale is what the revenue report calls one; refunds are not netted off (PRD §12 q828).`}
        </p>
      </header>

      <Panel
        title="ARPU and ARPPU"
        description="Revenue per active account and per paying account, in each currency. Active accounts are counted from the daily sets analytics keeps for 32 days, so a window reaching further back has no ARPU."
      >
        {economics.ok ? (
          <div className="space-y-3">
            <p className="text-sm" data-testid="unit-economics-active">
              {economics.data.activeAccounts === null
                ? 'Active accounts: — · they could not be counted for this window (it starts more than 31 days ago, or analytics could not answer), so ARPU is not measured. ARPPU still is.'
                : `Active accounts: ${String(economics.data.activeAccounts)} · paying accounts: ${String(economics.data.payingAccounts)}.`}
            </p>
            <DataTable
              caption="ARPU and ARPPU per currency over the window."
              empty="Nobody paid anything in this window, so there is nothing to divide."
              columns={[
                { key: 'currency', header: 'Currency', mono: true },
                { key: 'gross', header: 'Gross', numeric: true },
                { key: 'net', header: 'Net', numeric: true },
                { key: 'payers', header: 'Paying accounts', numeric: true },
                { key: 'arpu', header: 'ARPU gross / net', numeric: true },
                { key: 'arppu', header: 'ARPPU gross / net', numeric: true },
              ]}
              rows={economics.data.currencies.map((row) => ({
                key: row.currency,
                cells: {
                  currency: row.currency,
                  gross: formatMoney(row.gross, row.currency),
                  net: formatMoney(row.net, row.currency),
                  payers: row.payingAccounts,
                  arpu: `${money(row.arpu.gross, row.currency)} / ${money(row.arpu.net, row.currency)}`,
                  arppu: `${money(row.arppu.gross, row.currency)} / ${money(row.arppu.net, row.currency)}`,
                },
              }))}
            />
          </div>
        ) : (
          <ReadNotice reason={economics.reason} />
        )}
      </Panel>

      <Panel
        title="Cohort lifetime value"
        description={`The last ${String(COHORT_MONTHS)} UTC months' cohorts — payers grouped by the month of their first sale in a currency — with cumulative revenue per member at each month since. Lapsed payers stay in the cohort's size.`}
      >
        {cohorts.ok ? (
          cohorts.data.cohorts.length === 0 ? (
            <EmptyNotice>{`No first sale fell between ${cohortRange.from} and ${cohortRange.to}, so there is no cohort to follow.`}</EmptyNotice>
          ) : (
            <DataTable
              caption="Cumulative gross revenue per cohort member, by month since the cohort's first sale."
              empty="No cohort."
              columns={[
                { key: 'cohort', header: 'Cohort', mono: true },
                { key: 'currency', header: 'Currency', mono: true },
                { key: 'size', header: 'Members', numeric: true },
                ...cohortOffsets(cohorts.data.cohorts).map((offset) => ({
                  key: `m${String(offset)}`,
                  header: `Month ${String(offset)}`,
                  numeric: true,
                })),
              ]}
              rows={cohorts.data.cohorts.map((cohort) => ({
                key: `${cohort.cohort}:${cohort.currency}`,
                cells: {
                  cohort: cohort.cohort,
                  currency: cohort.currency,
                  size: cohort.size,
                  ...Object.fromEntries(
                    cohortOffsets(cohorts.data.cohorts).map((offset) => {
                      const month = cohort.months[offset];
                      return [
                        `m${String(offset)}`,
                        month === undefined ? '' : formatMoney(month.gross, cohort.currency),
                      ];
                    }),
                  ),
                },
              }))}
            />
          )
        ) : (
          <ReadNotice reason={cohorts.reason} />
        )}
      </Panel>

      <Panel
        title="Forecast"
        description="A straight line through the last six complete months of net revenue, extended three months. It is a trend and says so: it knows nothing about seasonality, a price change or a launch."
      >
        {forecast.ok ? (
          forecast.data.currencies.length === 0 ? (
            <EmptyNotice>
              No net revenue in any of the months read, so there is no trend to draw.
            </EmptyNotice>
          ) : (
            <DataTable
              caption="Net revenue per complete month and the projected months, per currency."
              empty="No currency."
              columns={[
                { key: 'currency', header: 'Currency', mono: true },
                { key: 'history', header: 'History (net per month)' },
                { key: 'trend', header: 'Trend' },
                { key: 'projection', header: 'Projected' },
              ]}
              rows={forecast.data.currencies.map((row) => {
                const direction = trendDirection(row.slope);
                return {
                  key: row.currency,
                  cells: {
                    currency: row.currency,
                    history: row.history
                      .map((month) => `${month.month} ${formatMoney(month.net, row.currency)}`)
                      .join(' · '),
                    trend:
                      direction === null || row.slope === null
                        ? '—'
                        : direction === 'flat'
                          ? 'flat'
                          : `${direction} ${formatMoney(Math.round(Math.abs(row.slope)), row.currency)} a month`,
                    projection:
                      row.projection === null
                        ? '— fewer than three months of history'
                        : row.projection
                            .map(
                              (month) => `${month.month} ${formatMoney(month.net, row.currency)}`,
                            )
                            .join(' · '),
                  },
                };
              })}
            />
          )
        ) : (
          <ReadNotice reason={forecast.reason} />
        )}
      </Panel>

      <Panel
        title="Remove-ads conversions"
        description="Upgrades to an ad-free plan that a placement's “remove ads” prompt brought, divided by the impressions that placement served. A placement that served nothing has no rate — not a rate of zero."
      >
        {conversions.ok ? (
          <div className="space-y-3">
            <p className="text-sm" data-testid="ad-free-totals">
              {`All placements: ${String(conversions.data.totals.conversions)} upgrades from ${String(conversions.data.totals.impressions)} impressions · rate ${conversionRateText(conversions.data.totals.rate)}.`}
            </p>
            <DataTable
              caption="Remove-ads conversions per placement over the window."
              empty="No placement served an impression or brought an upgrade in this window."
              columns={[
                { key: 'placement', header: 'Placement' },
                { key: 'impressions', header: 'Impressions', numeric: true },
                { key: 'conversions', header: 'Upgrades', numeric: true },
                { key: 'rate', header: 'Rate', numeric: true },
                { key: 'revenue', header: 'First charges' },
              ]}
              rows={conversions.data.placements.map((row) => ({
                key: row.placement,
                cells: {
                  placement: adPlacementLabel(row.placement),
                  impressions: row.impressions,
                  conversions: row.conversions,
                  rate: conversionRateText(row.rate),
                  revenue:
                    row.revenue.length === 0
                      ? '—'
                      : row.revenue
                          .map((entry) => formatMoney(entry.amount, entry.currency))
                          .join(' · '),
                },
              }))}
            />
          </div>
        ) : (
          <ReadNotice reason={conversions.reason} />
        )}
      </Panel>

      <Panel
        title="Advertising revenue split"
        description="Paid advertising invoices, split into CPC and CPM lines and by the market each campaign ran in, as frozen when each invoice was raised. The charge was one per invoice; this is reporting. Invoices raised before the split existed count as unsplit."
      >
        {split.ok ? (
          split.data.currencies.length === 0 ? (
            <EmptyNotice>No advertising invoice was paid in this window.</EmptyNotice>
          ) : (
            <DataTable
              caption="Paid advertising invoices per currency, by line and market."
              empty="No currency."
              columns={[
                { key: 'currency', header: 'Currency', mono: true },
                { key: 'invoiced', header: 'Invoiced', numeric: true },
                { key: 'lines', header: 'CPC / CPM' },
                { key: 'markets', header: 'Markets' },
                { key: 'unsplit', header: 'Unsplit', numeric: true },
              ]}
              rows={split.data.currencies.map((row) => ({
                key: row.currency,
                cells: {
                  currency: row.currency,
                  invoiced: formatMoney(row.invoiced, row.currency),
                  lines:
                    row.lines
                      .map(
                        (line) =>
                          `${line.line.toUpperCase()} ${formatMoney(line.amount, row.currency)}`,
                      )
                      .join(' · ') || '—',
                  markets:
                    row.markets
                      .map(
                        (market) =>
                          `${adMarketLabel(market.market)} ${formatMoney(market.amount, row.currency)}`,
                      )
                      .join(' · ') || '—',
                  unsplit: formatMoney(row.unsplit, row.currency),
                },
              }))}
            />
          )
        ) : (
          <ReadNotice reason={split.reason} />
        )}
      </Panel>
    </section>
  );
}
