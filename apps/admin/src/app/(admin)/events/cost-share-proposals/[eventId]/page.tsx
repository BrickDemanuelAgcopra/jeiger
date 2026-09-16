/**
 * One negotiation's round history (`CS-5`, `CS-6`; feature map §12, §40).
 *
 * The organizer's own response console, read by somebody who is not the
 * organizer. Same participants, same rounds, same order — and the same
 * omissions, which is the part worth stating:
 *
 * - **no `decidedBy`**: a round shows whether and when it was decided, never by
 *   which account;
 * - **no invitation token**: a link is `linkOpen`, never its hash. An
 *   administrator has more reason to read the history and no more reason to
 *   hold a live single-use credential.
 *
 * ## Read-only, because PDD gives the decision to the organizer
 *
 * §8.2 gives approve and reject to the organizer, and a console that could
 * answer on their behalf would be a transition whose actor the audit trail
 * could not honestly name. The screen says so rather than leaving an operator
 * looking for a button.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';
import type { ProposalRoundView } from '@jeiger/contracts';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { readProposal } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Negotiation' };

export default async function ProposalDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
}): Promise<React.JSX.Element> {
  const { eventId } = await params;
  const proposal = await readProposal(eventId);

  if (!proposal.ok && proposal.reason === 'not_found') notFound();

  return (
    <>
      <PageHeader
        title="Negotiation"
        description={
          proposal.ok ? (
            <>
              <Badge tone={proposal.data.state === 'Confirmed' ? 'success' : 'warning'}>
                {proposal.data.state}
              </Badge>{' '}
              <Badge tone="neutral">{proposal.data.eventType}</Badge>{' '}
              {proposal.data.scheme === null ? null : (
                <span className="font-mono text-xs">{proposal.data.scheme}</span>
              )}
            </>
          ) : undefined
        }
      />

      {proposal.ok ? (
        <>
          <Panel
            title="Where it stands"
            description={`Round ceiling: ${
              proposal.data.maxRounds === null
                ? 'none set'
                : String(proposal.data.maxRounds)
            }. Invitations expire ${
              proposal.data.inviteExpiresAt === null
                ? 'never'
                : proposal.data.inviteExpiresAt.slice(0, 16).replace('T', ' ')
            }.`}
          >
            <dl className="grid gap-3 sm:grid-cols-4">
              {Object.entries(proposal.data.counts).map(([status, count]) => (
                <div key={status}>
                  <dt className="type-caption text-foreground-muted">{status}</dt>
                  <dd className="text-2xl tabular-nums">{count}</dd>
                </div>
              ))}
            </dl>
          </Panel>

          {proposal.data.participants.map((participant) => (
            <Panel
              key={participant.participantId}
              title={participant.name}
              description={`${participant.status}${
                participant.sharePct === null ? '' : ` · ${String(participant.sharePct)}%`
              }${participant.linkOpen ? ' · invitation link unused' : ''}`}
            >
              {participant.rounds.length === 0 ? (
                <EmptyNotice>
                  No counter-proposal. This participant either has not answered yet or accepted or
                  rejected outright — a round only exists when somebody proposes different terms.
                </EmptyNotice>
              ) : (
                <DataTable
                  caption={`Counter-proposal rounds opened by ${participant.name}`}
                  columns={[
                    { key: 'round', header: 'Round', numeric: true },
                    { key: 'status', header: 'Status' },
                    { key: 'proposed', header: 'Proposed' },
                    { key: 'opened', header: 'Opened', mono: true },
                    { key: 'window', header: 'Window closes', mono: true },
                    { key: 'decided', header: 'Decided', mono: true },
                  ]}
                  rows={participant.rounds.map((round) => ({
                    key: round.id,
                    cells: {
                      round: round.roundNo,
                      status: (
                        <Badge tone={round.status === 'pending' ? 'warning' : 'neutral'}>
                          {round.status}
                        </Badge>
                      ),
                      proposed: <Proposed round={round} />,
                      opened: round.createdAt.slice(0, 16).replace('T', ' '),
                      window: round.expiresAt.slice(0, 16).replace('T', ' '),
                      decided: round.decidedAt?.slice(0, 16).replace('T', ' ') ?? <Dash />,
                    },
                  }))}
                  empty="Nothing."
                />
              )}
            </Panel>
          ))}

          <Panel title="Who decides">
            <p className="text-sm text-foreground-muted">
              Approving or rejecting a counter-proposal is the organizer’s, on their own response
              console — PDD §8.2 gives them the decision, and a decision made from here would be a
              transition whose actor the audit trail could not honestly name. An undecided round
              lapses on its own when the window above closes.
            </p>
            <p className="mt-2 text-sm text-foreground-muted">
              This view carries no invitation token and never names the account that decided a
              round. The event itself is on{' '}
              <Link href="/events/all" className="underline underline-offset-2">
                Events ▸ All
              </Link>
              .
            </p>
          </Panel>
        </>
      ) : (
        <Panel title="Negotiation">
          <ReadNotice reason={proposal.reason} />
        </Panel>
      )}
    </>
  );
}

/** What a round proposed: any combination of share, time and venue. */
function Proposed({ round }: { readonly round: ProposalRoundView }): React.JSX.Element {
  const parts: string[] = [];
  if (round.proposedPct !== null) parts.push(`${String(round.proposedPct)}%`);
  if (round.proposedStartsAt !== null) {
    parts.push(round.proposedStartsAt.slice(0, 16).replace('T', ' '));
  }
  if (round.proposedVenue !== null) parts.push(round.proposedVenue.name);
  // A round always proposes something — the API refuses an empty counter — so
  // an empty cell here would mean the read lost it rather than that none was made.
  return parts.length === 0 ? <Dash /> : <span className="text-sm">{parts.join(' · ')}</span>;
}
