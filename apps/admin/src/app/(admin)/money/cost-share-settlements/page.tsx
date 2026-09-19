/**
 * Money ▸ Cost-Share Settlements (P77 · TASK-077b · `CS-8`, `PAY-3`; feature
 * map §12 "Fee engine, split payments, refunds, disputes", §28, §40; ADR-085).
 *
 * Every settlement with its money: what was agreed, what is held, what reached
 * the venue and what went back — **per currency**, because adding pounds to
 * euros is not a total. A row opens the settlement, where finance acts.
 *
 * `permission.finance.manage` reads it (the Money console's read permission,
 * ADR-084 §8). Nothing here edits a rule: the payment window, reminders,
 * retries, the deposit rule and `event.charge_at` are config rows, named below.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { SETTLEMENT_STATUSES, SettlementStatusSchema } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { adminSettlements } from '@/lib/server/settlements';

export const metadata: Metadata = { title: 'Cost-Share Settlements' };

const BASE = '/money/cost-share-settlements';

const SETTLEMENT_RULE_KEYS = [
  'event.charge_at',
  'settlement.payment_window_hours',
  'settlement.payment_reminder_hours',
  'settlement.retry_schedule_hours',
  'settlement.max_attempts',
  'settlement.deposit_retained_on_cancel',
  'settlement.dispute_report_reason',
] as const;

export default async function CostShareSettlementsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const status = SettlementStatusSchema.safeParse(query['status']);
  const settlements = await adminSettlements(status.success ? { status: status.data } : {});

  return (
    <>
      <PageHeader
        title="Cost-Share Settlements"
        description="Every confirmed Meetup and Date Event's money: each share charged at the agreed time, the venue paid after the event, less commission."
      />

      <nav aria-label="Filter by status" className="flex flex-wrap gap-2 text-sm">
        <Link href={BASE as Route} className="text-link underline-offset-2 hover:underline">
          all
        </Link>
        {SETTLEMENT_STATUSES.map((value) => (
          <Link
            key={value}
            href={`${BASE}?status=${value}` as Route}
            aria-current={status.success && status.data === value ? 'page' : undefined}
            className="text-link underline-offset-2 hover:underline aria-[current=page]:font-semibold"
          >
            {value.replaceAll('_', ' ')}
          </Link>
        ))}
      </nav>

      {settlements.ok ? (
        <>
          <Panel
            title="Totals"
            description="Per currency, over the settlements listed: agreed, held now (paid less refunded), transferred to venues, and refunded."
          >
            {settlements.data.totals.length === 0 ? (
              <p className="text-sm text-foreground-muted">No settlements yet.</p>
            ) : (
              <dl
                className="grid grid-cols-[auto_repeat(5,1fr)] gap-x-6 gap-y-1 text-sm"
                data-testid="settlement-totals"
              >
                {settlements.data.totals.map((line) => (
                  <div key={line.currency} className="contents">
                    <dt className="font-mono">{line.currency}</dt>
                    <dd>{`${line.count} settlements`}</dd>
                    <dd>{`Agreed ${formatMoney(line.total, line.currency)}`}</dd>
                    <dd>{`Held ${formatMoney(line.collected, line.currency)}`}</dd>
                    <dd>{`Paid out ${formatMoney(line.paidOut, line.currency)}`}</dd>
                    <dd>{`Refunded ${formatMoney(line.refunded, line.currency)}`}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Panel>

          <Panel
            title="Settlements"
            description={`${settlements.data.total} in all; the newest 100 shown.`}
          >
            <DataTable
              caption="Settlements, newest first: the event, status and any hold, what was agreed and is held, the venue payout's state, and whether a game decided the shares."
              empty="No settlements match."
              columns={[
                { key: 'event', header: 'Event' },
                { key: 'status', header: 'Status' },
                { key: 'total', header: 'Agreed', numeric: true },
                { key: 'collected', header: 'Held', numeric: true },
                { key: 'payout', header: 'Payout' },
                { key: 'decided', header: 'Decided by' },
                { key: 'region', header: 'Region', mono: true },
              ]}
              rows={settlements.data.items.map((settlement) => ({
                key: settlement.id,
                cells: {
                  event: (
                    <Link
                      href={`${BASE}/${settlement.id}` as Route}
                      className="text-link underline-offset-2 hover:underline"
                    >
                      {settlement.eventTitle ?? 'Untitled event'}
                    </Link>
                  ),
                  status: (
                    <span className="flex flex-wrap items-center gap-1">
                      <Badge mono size="sm">
                        {settlement.status}
                      </Badge>
                      {settlement.holdReason === null ? null : (
                        <span className="text-xs text-foreground-muted">
                          {settlement.holdReason.replaceAll('_', ' ')}
                        </span>
                      )}
                      {settlement.openDisputes > 0 ? (
                        <span className="text-xs text-danger">{`${settlement.openDisputes} disputed`}</span>
                      ) : null}
                    </span>
                  ),
                  total: formatMoney(settlement.totalAmount, settlement.currency),
                  collected: formatMoney(settlement.collectedAmount, settlement.currency),
                  payout: settlement.payoutStatus,
                  decided: settlement.decidedByRps ? 'RPS (loser pays)' : 'agreed shares',
                  region: settlement.region ?? '—',
                },
              }))}
            />
          </Panel>
        </>
      ) : (
        <ReadNotice reason={settlements.reason} />
      )}

      <Panel title="Rules" description="Edited in Central Settings and the fee schedule, not here.">
        <p className="text-sm text-foreground-muted">
          When shares are charged, how long a payer has, the reminders, the saved-card retries, the
          deposit rule and the dispute reason are the config rows{' '}
          {SETTLEMENT_RULE_KEYS.map((key, index) => (
            <span key={key}>
              <span className="font-mono">{key}</span>
              {index < SETTLEMENT_RULE_KEYS.length - 1 ? ', ' : ''}
            </span>
          ))}
          . The commissions are the <span className="font-mono">commission_costshare</span>,{' '}
          <span className="font-mono">commission_rps</span> and{' '}
          <span className="font-mono">commission_venue_booking</span> fee-schedule streams.
        </p>
      </Panel>
    </>
  );
}
