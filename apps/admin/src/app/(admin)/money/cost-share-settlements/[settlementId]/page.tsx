/**
 * One cost-share settlement (P77 · TASK-077b · `CS-8`, `PAY-3`; ADR-085).
 *
 * Its terms, each share with its attempts and state, the append-only
 * transition log, and the four decisions finance can take — each offered only
 * when the API's `actions` say it would be accepted **and** the operator holds
 * its permission (`permission.finance.manage` to release a hold or retry a
 * payout, `permission.refund.issue` to refund or cancel). A hold with an open
 * card dispute says so instead of offering a release (ADR-009 q2).
 *
 * Payers are shown by account id or as a participant invited by address —
 * never a contact: finance does not need an address to refund a card.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema, type AdminSettlementDetail } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import {
  SettlementControl,
  type SettlementControlKind,
} from '@/components/money/settlement-controls';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { adminSettlement } from '@/lib/server/settlements';
import { SETTLEMENT_DECISION_DONE, settlementDecisionDone } from '@/lib/settlement-decisions';

export const metadata: Metadata = { title: 'Settlement' };

const PERMISSION = {
  release: 'permission.finance.manage',
  payout: 'permission.finance.manage',
  refund: 'permission.refund.issue',
  cancel: 'permission.refund.issue',
} as const satisfies Record<SettlementControlKind, string>;

const ACTION_KEY = {
  release: 'releaseHold',
  payout: 'retryPayout',
  refund: 'refund',
  cancel: 'cancel',
} as const satisfies Record<SettlementControlKind, keyof AdminSettlementDetail['actions']>;

export default async function SettlementPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly settlementId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ settlementId }, query] = await Promise.all([params, searchParams]);
  const done = settlementDecisionDone(query['done']);
  if (!IdSchema.safeParse(settlementId).success) notFound();

  const [session, detail] = await Promise.all([currentSession(), adminSettlement(settlementId)]);
  if (!detail.ok) {
    if (detail.reason === 'not_found') notFound();
    return (
      <>
        <PageHeader title="Settlement" description="One event's money." />
        <ReadNotice reason={detail.reason} />
      </>
    );
  }
  const { settlement, charges, transitions, actions } = detail.data;
  const money = (amount: number): string => formatMoney(amount, settlement.currency);
  const title = settlement.eventTitle ?? 'Untitled event';
  const offered = (Object.keys(PERMISSION) as SettlementControlKind[]).filter(
    (kind) => actions[ACTION_KEY[kind]] && session !== undefined && can(session, PERMISSION[kind]),
  );

  return (
    <>
      <PageHeader
        title={title}
        description={`Settlement ${settlement.id} — ${settlement.decidedByRps ? 'decided by a Rock-Paper-Scissors Challenge: the loser pays 100%' : 'the shares the parties agreed'}.`}
      />
      <p className="text-sm">
        <Link
          href={'/money/cost-share-settlements' as Route}
          className="text-link underline-offset-2 hover:underline"
        >
          All settlements
        </Link>
      </p>

      <Panel title="Where it stands">
        <dl
          className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm"
          data-testid="settlement-terms"
        >
          <dt>Status</dt>
          <dd>
            <Badge mono size="sm">
              {settlement.status}
            </Badge>
            {settlement.holdReason === null
              ? null
              : ` — held: ${settlement.holdReason.replaceAll('_', ' ')}`}
            {settlement.closeReason === null
              ? null
              : ` — ${settlement.closeReason.replaceAll('_', ' ')}`}
          </dd>
          <dt>Agreed</dt>
          <dd>{money(settlement.totalAmount)}</dd>
          <dt>Held now</dt>
          <dd>{money(settlement.collectedAmount)}</dd>
          <dt>Deposit</dt>
          <dd>
            {money(settlement.depositAmount)}
            {settlement.retainedAmount > 0
              ? ` (${money(settlement.retainedAmount)} kept for the venue on cancellation)`
              : ''}
          </dd>
          <dt>Charged</dt>
          <dd>{`${settlement.chargePolicy} — ${new Date(settlement.chargeDueAt).toUTCString()}`}</dd>
          <dt>Venue paid</dt>
          <dd>{`${settlement.payoutStatus} — due ${new Date(settlement.payoutDueAt).toUTCString()}`}</dd>
          <dt>Commission stream</dt>
          <dd className="font-mono">{settlement.stream}</dd>
          <dt>Region</dt>
          <dd className="font-mono">{settlement.region ?? '—'}</dd>
        </dl>
      </Panel>

      <Panel title="Decisions" description="Each is audited, and each is also checked by the API.">
        {done === null ? null : (
          <output className="block text-sm text-success" data-testid="settlement-done">
            {SETTLEMENT_DECISION_DONE[done]}
          </output>
        )}
        {settlement.openDisputes > 0 ? (
          <p className="text-sm" role="note">
            {`${settlement.openDisputes} card dispute${settlement.openDisputes === 1 ? ' is' : 's are'} open. The settlement stays on hold until the card network decides; a Trust & Safety case was filed on the event.`}
          </p>
        ) : null}
        {offered.length === 0 ? (
          <p className="text-sm text-foreground-muted">Nothing to decide here now.</p>
        ) : (
          <div className="flex flex-wrap gap-3">
            {offered.map((kind) => (
              <SettlementControl
                key={kind}
                kind={kind}
                settlementId={settlement.id}
                subject={title}
                csrfField={<CsrfField />}
              />
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Shares" description="One per paying party; a 0% party is not charged.">
        <DataTable
          caption="Each share: who pays, the percentage and amount, its state, attempts and the last failure, and when it was paid or must be."
          empty="Nobody is charged for this settlement."
          columns={[
            { key: 'payer', header: 'Payer' },
            { key: 'share', header: 'Share', numeric: true },
            { key: 'status', header: 'Status' },
            { key: 'refunded', header: 'Refunded', numeric: true },
            { key: 'attempts', header: 'Attempts', numeric: true },
            { key: 'when', header: 'Paid / pay by' },
          ]}
          rows={charges.map((charge) => ({
            key: charge.id,
            cells: {
              payer: (
                <span className="flex flex-col">
                  <span>{charge.party === 'organizer' ? 'Organizer' : 'Participant'}</span>
                  <span className="font-mono text-xs text-foreground-muted">
                    {charge.payerUserId ?? 'invited by address'}
                  </span>
                </span>
              ),
              share: `${charge.sharePct}% · ${money(charge.amount)}`,
              status: (
                <span className="flex flex-col">
                  <Badge mono size="sm">
                    {charge.status}
                  </Badge>
                  {charge.lastFailureCode === null ? null : (
                    <span className="text-xs text-foreground-muted">{charge.lastFailureCode}</span>
                  )}
                </span>
              ),
              refunded: money(charge.refundedAmount),
              attempts: String(charge.attempts),
              when:
                charge.paidAt !== null
                  ? `paid ${new Date(charge.paidAt).toUTCString()}`
                  : charge.payBy !== null
                    ? `by ${new Date(charge.payBy).toUTCString()}`
                    : '—',
            },
          }))}
        />
      </Panel>

      <Panel
        title="History"
        description="Append-only: every move of the settlement and its shares."
      >
        <DataTable
          caption="Transitions, oldest first."
          empty="No history."
          columns={[
            { key: 'at', header: 'When' },
            { key: 'subject', header: 'Of' },
            { key: 'move', header: 'Move', mono: true },
            { key: 'by', header: 'By' },
            { key: 'reason', header: 'Reason', mono: true },
          ]}
          rows={transitions.map((row, index) => ({
            key: `${row.at}-${index}`,
            cells: {
              at: new Date(row.at).toUTCString(),
              subject: row.subject === 'settlement' ? 'settlement' : 'share',
              move: `${row.from ?? '∅'} → ${row.to}`,
              by: row.actorType,
              reason: row.reason,
            },
          }))}
        />
      </Panel>
    </>
  );
}
