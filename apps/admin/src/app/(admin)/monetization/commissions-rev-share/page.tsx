/**
 * Monetization ▸ Commissions & Rev-Share (TASK-106l · `MON-4`, `MON-3`;
 * feature map §39 "Transaction commissions & partner revenue-share", §40).
 * Replaces the TASK-106l placeholder.
 *
 * The commission streams keyed on a partner — referral (a Certified Partner
 * program), affiliate (a registry partner), ordering (an integration
 * provider) and the syndication share (an ad network) — with, for each, what
 * it is, who pays whom, the rows that price it today and where it is
 * reconciled. **Nothing is edited here**: every rate is a `fee_schedule` row
 * written on Revenue Streams like every other fee (P92e), and the reconciling
 * screens are the consoles of the things the rows name: affiliate payouts and
 * ordering statements on Partnerships/Affiliates (TASK-106u over P106i's
 * routes); the network share is settled off-platform (PRD §12 q1167).
 *
 * Reads `GET /admin/fee-schedule/streams` (`permission.plan.read`).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { instantText } from '@/lib/certified-partner-consoles';
import { REVENUE_STREAMS_PATH } from '@/lib/monetization-consoles';
import { COMMISSION_STREAMS, feeRowText, partnerIdHref } from '@/lib/partner-consoles';
import { revenueStreams } from '@/lib/server/monetization';

export const metadata: Metadata = { title: 'Commissions & Rev-Share' };

const PARTNER_IS_WORDS = {
  partner: 'a registry partner',
  program: 'a Certified Partner program',
  network: 'a syndication network',
} as const;

export default async function CommissionsRevSharePage(): Promise<React.JSX.Element> {
  const streams = await revenueStreams();

  return (
    <>
      <PageHeader
        title="Commissions & Rev-Share"
        description="The commission streams a partner earns or pays, where each is priced and where it is reconciled. Every rate is a fee_schedule row — written on Revenue Streams, never here."
      />

      <Panel title="Where the rates are written">
        <p className="text-sm">
          Each stream below is priced by rows on{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={REVENUE_STREAMS_PATH as Route}
          >
            Revenue Streams
          </Link>
          . A row naming a partner id wins over a plan, a country or a global row (PDD §13), and a
          stream with no row charges and pays nothing. Revenue by partner is drawn there too.
        </p>
      </Panel>

      {streams.ok ? (
        COMMISSION_STREAMS.map((entry) => {
          const stream = streams.data.streams.find(
            (candidate) => candidate.stream === entry.stream,
          );
          return (
            <Panel key={entry.stream} title={entry.stream} description={entry.what}>
              <ul className="mb-4 list-disc space-y-1.5 pl-5 text-sm">
                <li>
                  {entry.payer === 'jeiger' ? 'JEIGER pays it' : 'The business pays it to JEIGER'}
                  {entry.partnerIs === null
                    ? '; its rows are keyed by country, never by partner.'
                    : `; a row's partner id is ${PARTNER_IS_WORDS[entry.partnerIs]}.`}
                </li>
                <li>Reconciled: {entry.reconciled}</li>
                <li>
                  Today:{' '}
                  {stream === undefined ? (
                    'not in the catalogue the API answered.'
                  ) : (
                    <Badge
                      size="sm"
                      mono
                      tone={
                        stream.status === 'priced'
                          ? 'success'
                          : stream.status === 'scheduled'
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {stream.status}
                    </Badge>
                  )}
                </li>
              </ul>
              <DataTable
                caption={`${entry.stream} rows`}
                columns={[
                  { key: 'state', header: 'State' },
                  { key: 'partner', header: 'Partner' },
                  { key: 'fee', header: 'Rate', numeric: true },
                  { key: 'region', header: 'Country', mono: true },
                  { key: 'from', header: 'From', mono: true },
                ]}
                rows={(stream?.rows ?? []).map(({ row, state }) => {
                  const target =
                    row.partnerId === null ? null : partnerIdHref(entry.partnerIs, row.partnerId);
                  return {
                    key: row.id,
                    cells: {
                      state,
                      partner:
                        row.partnerId === null ? (
                          '—'
                        ) : target === null ? (
                          <span className="font-mono">{row.partnerId}</span>
                        ) : (
                          <Link
                            className="font-mono text-link underline underline-offset-2"
                            href={target as Route}
                          >
                            {row.partnerId}
                          </Link>
                        ),
                      fee: feeRowText(row),
                      region: row.region ?? 'global',
                      from: instantText(row.effectiveDate),
                    },
                  };
                })}
                empty="No row: this stream is unpriced, so nothing is charged or paid on it."
              />
            </Panel>
          );
        })
      ) : streams.reason === 'forbidden' ? (
        <Panel title="Streams">
          <output className="block text-sm text-foreground-muted">
            Reading fee rows needs <Key>permission.plan.read</Key>, which you do not hold.
          </output>
        </Panel>
      ) : (
        <Panel title="Streams">
          <ReadNotice reason={streams.reason} />
        </Panel>
      )}
    </>
  );
}
