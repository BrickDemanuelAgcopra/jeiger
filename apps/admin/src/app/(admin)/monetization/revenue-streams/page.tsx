/**
 * Monetization ▸ Revenue Streams (feature map §39 "Every stream below maps to
 * an admin component so pricing, fees and eligibility are data, not code";
 * "Revenue attribution & finance analytics"; `MON-1`, `MON-2`, `MON-5`;
 * TASK-092e over TASK-092d's `GET /admin/fee-schedule/streams` and TASK-092a's
 * `GET /admin/finance/attribution` and `revenue?dimension=partner`; ADR-121,
 * ADR-124).
 *
 * ## Every stream, priced or said to be unpriced
 *
 * The streams read lists all of `FEE_STREAMS` in catalogue order, each with the
 * requirement that names it, and a stream no row prices is listed as
 * **unpriced** rather than left out — production ships `fee_schedule` empty
 * (q33, q789), and "we charge nothing here" must be a sentence somebody can
 * read. The rows themselves are written here too: the fee schedule's own
 * routes had no caller in any console, so an unpriced stream could only be
 * priced with `curl`.
 *
 * ## Attribution is a figure over a window, and an empty window has none
 *
 * `coverage` is `null` when the window holds no ledger row. That is drawn as a
 * dash and a sentence, never 0% (everything missing) or 100% (nothing
 * missing). Revenue by partner reads `none` as "No partner" — the key the API
 * gives a row with no `partner_id`, which is most of them until P106's
 * registry exists.
 *
 * Reads ask two permissions: the streams `permission.plan.read` (the node's),
 * the attribution and revenue `permission.analytics.view`. A role holding one
 * sees that half and a sentence for the other.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Badge, Button, Input, formatMoney } from '@jeiger/ui';
import type { FeeScheduleRow, RevenueStream } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { CreateFeeRowForm, DeactivateFeeRowForm } from '@/components/monetization/fee-row-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  MONETIZATION_OUTCOMES,
  REVENUE_STREAMS_PATH,
  coverageText,
  financeWindowOf,
  monetizationOutcomeOf,
  revenueKeyLabel,
  streamWaveLabel,
  utcInputValue,
} from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import { attributionCoverage, revenueBy, revenueStreams } from '@/lib/server/monetization';
import { currentSession } from '@/lib/server/roles';
import { listPlans } from '@/lib/server/subscriptions';

export const metadata: Metadata = { title: 'Revenue Streams' };

const STATUS_TONE = {
  priced: 'success',
  scheduled: 'warning',
  unpriced: 'neutral',
} as const;

const ROW_STATE_TONE = {
  in_force: 'success',
  scheduled: 'warning',
  superseded: 'neutral',
  inactive: 'neutral',
} as const;

export default async function RevenueStreamsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  // The query is read before the clock, so `next build` never prerenders a
  // page whose window was fixed at build time (P89c).
  const query = await searchParams;
  const now = new Date();
  const window = financeWindowOf(query['from'], query['to'], now);
  const outcome = monetizationOutcomeOf(query['done']);

  const [session, streams, attribution, partners, plans] = await Promise.all([
    currentSession(),
    revenueStreams(),
    attributionCoverage(window),
    revenueBy('partner', window),
    listPlans(),
  ]);
  if (session === undefined) notFound();
  const canWrite = can(session, 'permission.finance.manage');
  const planSlug = new Map(plans.ok ? plans.data.map((plan) => [plan.id, plan.slug]) : []);

  return (
    <>
      <PageHeader
        title="Revenue Streams"
        description="Every way JEIGER charges, by the requirement that names it, with the fee rows that price it — and how much of the ledger carries the dimensions a revenue report is sliced by."
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{MONETIZATION_OUTCOMES[outcome]}</output>
      )}

      <Panel
        title="Streams"
        description="Every fee stream, in catalogue order. A stream no row in force prices charges nothing; one with only a future row is scheduled."
      >
        {streams.ok ? (
          <div className="space-y-3">
            <p className="text-sm" data-testid="launch-summary">
              Launch streams (MON-2): {streams.data.launch.priced} of {streams.data.launch.total}{' '}
              priced, {streams.data.launch.scheduled} scheduled, {streams.data.launch.unpriced}{' '}
              unpriced.
            </p>
            <DataTable
              caption="Every fee stream with the requirement that names it, whether a row prices it and what the rows in force cover."
              empty="No streams — the catalogue is empty, which it never is."
              columns={[
                { key: 'stream', header: 'Stream', mono: true },
                { key: 'named', header: 'Named by' },
                { key: 'status', header: 'Status' },
                { key: 'coverage', header: 'In force for' },
                { key: 'next', header: 'Next change', mono: true },
                { key: 'rows', header: 'Rows', numeric: true },
              ]}
              rows={streams.data.streams.map((stream) => ({
                key: stream.stream,
                cells: {
                  stream: stream.stream,
                  named: (
                    <span className="flex flex-col">
                      <span>{streamWaveLabel(stream.stream)}</span>
                      {stream.named === null ? null : (
                        <span className="text-xs text-foreground-muted">“{stream.named}”</span>
                      )}
                    </span>
                  ),
                  status: (
                    <Badge mono size="sm" tone={STATUS_TONE[stream.status]}>
                      {stream.status}
                    </Badge>
                  ),
                  coverage: coverageSentence(stream, planSlug),
                  next: stream.nextChangeAt === null ? '—' : stream.nextChangeAt.slice(0, 16),
                  rows: stream.rows.length,
                },
              }))}
            />
          </div>
        ) : (
          <ReadNotice reason={streams.reason} />
        )}
      </Panel>

      {streams.ok ? (
        <Panel
          title="Fee rows"
          description="Per stream, in force first, then scheduled, superseded and inactive. A row is never edited: a price change is a newer row, and the one it replaces is deactivated."
        >
          {streams.data.streams.every((stream) => stream.rows.length === 0) ? (
            <EmptyNotice>
              No fee row exists, so no stream charges anything. Production ships the fee schedule
              empty; staging seeds CA fixtures.
            </EmptyNotice>
          ) : (
            <div className="space-y-2">
              {streams.data.streams
                .filter((stream) => stream.rows.length > 0)
                .map((stream) => (
                  <details key={stream.stream} data-testid={`fee-rows-${stream.stream}`}>
                    <summary className="cursor-pointer text-sm">
                      <span className="font-mono">{stream.stream}</span> — {stream.rows.length}{' '}
                      {stream.rows.length === 1 ? 'row' : 'rows'}
                    </summary>
                    <div className="mt-2">
                      <DataTable
                        caption={`Fee rows for ${stream.stream}.`}
                        empty="No rows."
                        columns={[
                          { key: 'state', header: 'State' },
                          { key: 'rung', header: 'Rung', mono: true },
                          { key: 'keyed', header: 'Keyed on', mono: true },
                          { key: 'from', header: 'Effective', mono: true },
                          { key: 'fee', header: 'Fee', numeric: true },
                          { key: 'bounds', header: 'Floor / ceiling', numeric: true },
                          { key: 'note', header: 'Note' },
                          { key: 'controls', header: '' },
                        ]}
                        rows={stream.rows.map(({ row, state, dimension }) => ({
                          key: row.id,
                          cells: {
                            state: (
                              <Badge mono size="sm" tone={ROW_STATE_TONE[state]}>
                                {state.replace('_', ' ')}
                              </Badge>
                            ),
                            rung: dimension,
                            keyed: keyedOn(row, planSlug),
                            from: row.effectiveDate.slice(0, 16),
                            fee: feeText(row),
                            bounds: `${row.min === null ? '—' : formatMoney(row.min, row.currency)} / ${
                              row.max === null ? '—' : formatMoney(row.max, row.currency)
                            }`,
                            note: row.note ?? '',
                            controls:
                              canWrite && row.active ? (
                                <DeactivateFeeRowForm
                                  csrfField={<CsrfField />}
                                  feeRowId={row.id}
                                  stream={stream.stream}
                                />
                              ) : null,
                          },
                        }))}
                      />
                    </div>
                  </details>
                ))}
            </div>
          )}
        </Panel>
      ) : null}

      {canWrite ? (
        <Panel
          title="Write a fee row"
          description="Applies from its effective date. The most specific row wins — partner, then plan, then region, then global — and among equals the latest to take effect."
        >
          <CreateFeeRowForm csrfField={<CsrfField />} defaultEffectiveDate={utcInputValue(now)} />
        </Panel>
      ) : null}

      <Panel
        title="Attribution"
        description="How much of the ledger carries every dimension its type requires — a sale its stream, region, surface and, when an account paid, the plan in force. Partner is never required."
        actions={<WindowForm from={window.from} to={window.to} />}
      >
        {window.adjusted ? (
          <p className="mb-2 text-sm text-warning">
            That window could not be read, so the last 30 UTC days are shown.
          </p>
        ) : null}
        {attribution.ok ? (
          <div className="space-y-3">
            <p className="text-sm" data-testid="attribution-coverage">
              <span className="type-h3 mr-2 font-mono">
                {coverageText(attribution.data.coverage)}
              </span>
              {attribution.data.coverage === null
                ? `No ledger row was written between ${window.from} and ${window.to} (UTC), so there is nothing to attribute — not a coverage of zero.`
                : `${attribution.data.attributed} of ${attribution.data.rows} ledger rows attributed, ${window.from} to ${window.to} (UTC).`}
            </p>
            {attribution.data.byType.length === 0 ? null : (
              <DataTable
                caption="Attribution by transaction type, with the rows missing each required dimension."
                empty="No rows."
                columns={[
                  { key: 'type', header: 'Type', mono: true },
                  { key: 'rows', header: 'Rows', numeric: true },
                  { key: 'attributed', header: 'Attributed', numeric: true },
                  { key: 'stream', header: 'No stream', numeric: true },
                  { key: 'region', header: 'No region', numeric: true },
                  { key: 'plan', header: 'No plan', numeric: true },
                  { key: 'surface', header: 'No surface', numeric: true },
                ]}
                rows={attribution.data.byType.map((entry) => ({
                  key: entry.type,
                  cells: {
                    type: entry.type,
                    rows: entry.rows,
                    attributed: entry.attributed,
                    stream: entry.gaps.stream,
                    region: entry.gaps.region,
                    plan: entry.gaps.plan,
                    surface: entry.gaps.surface,
                  },
                }))}
              />
            )}
          </div>
        ) : (
          <ReadNotice reason={attribution.reason} />
        )}
      </Panel>

      <Panel
        title="Revenue by partner"
        description="GMV and net over the same window, by the partner the fee row that priced each movement named. Refunds and chargebacks are reported beside GMV, not netted off it."
      >
        {partners.ok ? (
          <DataTable
            caption="Revenue by partner and currency over the window."
            empty="No money moved in this window."
            columns={[
              { key: 'partner', header: 'Partner', mono: true },
              { key: 'gross', header: 'GMV', numeric: true },
              { key: 'net', header: 'Net', numeric: true },
              { key: 'refunded', header: 'Refunded', numeric: true },
              { key: 'chargedBack', header: 'Charged back', numeric: true },
              { key: 'count', header: 'Movements', numeric: true },
            ]}
            rows={partners.data.items.map((bucket) => ({
              key: `${bucket.key}:${bucket.currency}`,
              cells: {
                partner: revenueKeyLabel(bucket.key),
                gross: formatMoney(bucket.gross, bucket.currency),
                net: formatMoney(bucket.net, bucket.currency),
                refunded: formatMoney(bucket.refunded, bucket.currency),
                chargedBack: formatMoney(bucket.chargedBack, bucket.currency),
                count: bucket.count,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={partners.reason} />
        )}
      </Panel>
    </>
  );
}

/** The window picker: a plain GET, so the window is the address bar. */
function WindowForm({
  from,
  to,
}: {
  readonly from: string;
  readonly to: string;
}): React.JSX.Element {
  return (
    <form method="get" action={REVENUE_STREAMS_PATH} className="flex flex-wrap items-end gap-2">
      <Input name="from" label="From (UTC)" type="date" mono defaultValue={from} />
      <Input name="to" label="To (UTC)" type="date" mono defaultValue={to} />
      <Button type="submit" size="sm" variant="secondary">
        Show window
      </Button>
    </form>
  );
}

function coverageSentence(
  stream: RevenueStream,
  planSlug: ReadonlyMap<string, string>,
): React.ReactNode {
  if (stream.status === 'unpriced') {
    return <span className="text-foreground-subtle">unpriced — no row prices it</span>;
  }
  const { coverage } = stream;
  const parts = [
    coverage.global ? 'global' : null,
    coverage.regions.length === 0 ? null : `regions ${coverage.regions.join(', ')}`,
    coverage.planIds.length === 0
      ? null
      : `plans ${coverage.planIds.map((id) => planSlug.get(id) ?? id.slice(0, 8)).join(', ')}`,
    coverage.partnerIds.length === 0 ? null : `${coverage.partnerIds.length} partner(s)`,
  ].filter((part): part is string => part !== null);
  const currencies = coverage.currencies.length === 0 ? '' : ` · ${coverage.currencies.join(', ')}`;
  return parts.length === 0 ? (
    <span className="text-foreground-subtle">nothing in force yet</span>
  ) : (
    `${parts.join('; ')}${currencies}`
  );
}

function keyedOn(row: FeeScheduleRow, planSlug: ReadonlyMap<string, string>): string {
  const parts = [
    row.region === null ? null : row.region,
    row.planId === null ? null : `plan ${planSlug.get(row.planId) ?? row.planId.slice(0, 8)}`,
    row.partnerId === null ? null : `partner ${row.partnerId.slice(0, 8)}`,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? 'global' : parts.join(' · ');
}

function feeText(row: FeeScheduleRow): string {
  if (row.feeType === 'pct') return `${((row.value ?? 0) / 100).toFixed(2)}%`;
  if (row.feeType === 'fixed') return formatMoney(row.value ?? 0, row.currency);
  const rungs = row.tiers?.length ?? 0;
  return `tiered, ${rungs} ${rungs === 1 ? 'rung' : 'rungs'}`;
}
