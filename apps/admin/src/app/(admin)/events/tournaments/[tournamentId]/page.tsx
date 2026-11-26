/**
 * One tournament (TASK-244f · `TRN-1`, `TRN-2`, `TRN-5`; PDD §8.14): its
 * organizer, status, divisions and entries, the ruleset version it was
 * published under and the settings frozen then, and its offline-fee bill.
 *
 * The snapshot is the point of `TRN-2`: a tournament plays by the settings it
 * copied at publish (`rulesetSnapshot`), never by the ruleset row, so a later
 * version of the same key changes nothing here. The ruleset's key and version
 * are read from the row the tournament names (`rulesetId`), which a published
 * version never changes.
 *
 * Two writes: cancelling with a reason (`permission.community.manage`, PRD §12
 * q1371 — the organizer's cancel, every paid share refunded, audited), and
 * waiving a pending or failed fee bill (`permission.finance.manage`); reading
 * the bill asks `permission.analytics.view`, and without it the panel says so.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { CancelTournamentForm, WaiveFeeBillForm } from '@/components/tournaments/ruleset-forms';
import { instantText } from '@/lib/certified-partner-consoles';
import { amountText } from '@/lib/enterprise-ads-consoles';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { getRuleset, getTournament, getTournamentFeeBill } from '@/lib/server/tournaments';
import {
  TOURNAMENTS_PATH,
  TOURNAMENT_OUTCOMES,
  TOURNAMENT_PERMISSIONS,
  choiceLabel,
  feeBillWaivable,
  rulesetPath,
  settingsFacts,
  settingsFieldsFor,
  tournamentCancellable,
  tournamentOutcomeOf,
} from '@/lib/tournament-consoles';

export const metadata: Metadata = { title: 'Tournament' };

function backLink(): React.JSX.Element {
  return (
    <Link className="text-link underline underline-offset-2" href={TOURNAMENTS_PATH as Route}>
      Back to Tournaments
    </Link>
  );
}

export default async function TournamentPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly tournamentId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const tournamentId = decodeURIComponent((await params).tournamentId);
  const outcome = tournamentOutcomeOf((await searchParams)['done']);
  if (!IdSchema.safeParse(tournamentId).success) {
    return (
      <>
        <PageHeader title="Tournament" />
        <EmptyNotice>That is not a tournament id. {backLink()}</EmptyNotice>
      </>
    );
  }

  const [session, tournament] = await Promise.all([currentSession(), getTournament(tournamentId)]);
  if (!tournament.ok) {
    return (
      <>
        <PageHeader title="Tournament" />
        {tournament.reason === 'not_found' ? (
          <EmptyNotice>No tournament has that id. {backLink()}</EmptyNotice>
        ) : (
          <ReadNotice reason={tournament.reason} />
        )}
      </>
    );
  }
  const current = tournament.data;
  const canReadBill = can(session, TOURNAMENT_PERMISSIONS.feeBillRead);
  const canWaive = can(session, TOURNAMENT_PERMISSIONS.feeBillWaive);
  const canCancel = can(session, TOURNAMENT_PERMISSIONS.cancel);
  const [ruleset, bill] = await Promise.all([
    getRuleset(current.rulesetId),
    canReadBill ? getTournamentFeeBill(current.id) : Promise.resolve(undefined),
  ]);
  const fields = settingsFieldsFor(current.sport);

  return (
    <>
      <PageHeader title={current.title} description={current.description ?? undefined} />
      <p className="text-sm">{backLink()}</p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {TOURNAMENT_OUTCOMES[outcome]}
        </output>
      )}

      <Panel
        title="Tournament"
        description="Running it — registration, the draw, scores — is the organizer’s. This console reads it and may cancel it."
      >
        <div className="mb-3">
          <Badge size="sm" mono tone="neutral">
            {current.status}
          </Badge>
        </div>
        <Facts
          items={[
            ['Tournament id', current.id],
            ['Organizer', current.organizerName ?? 'Former organizer'],
            ['Organizer id', current.organizerUserId ?? '—'],
            ['Sport', choiceLabel(current.sport)],
            ['Region', current.region],
            ['Currency', current.currency],
            ['Time zone', current.timezone],
            ['Starts', instantText(current.startsAt)],
            ['Ends', instantText(current.endsAt)],
            ['Platform fee paid by', current.feePayer],
            ['Completion grant', instantText(current.completionGrantAt)],
            ['Created', instantText(current.createdAt)],
          ]}
        />
        {tournamentCancellable(current.status) ? (
          <div className="mt-4">
            {canCancel ? (
              <CancelTournamentForm tournamentId={current.id} csrfField={<CsrfField />} />
            ) : (
              <p className="text-sm text-foreground-muted">
                Cancelling a tournament needs <Key>{TOURNAMENT_PERMISSIONS.cancel}</Key>, which you
                do not hold.
              </p>
            )}
          </div>
        ) : null}
      </Panel>

      <Panel
        title="Ruleset"
        description="The version this tournament names, and the settings it froze when it was published. A later version of the same key never changes them."
      >
        <section aria-label="Ruleset version" className="space-y-3">
          {ruleset.ok ? (
            <Facts
              items={[
                [
                  'Ruleset',
                  <Link
                    key="ruleset"
                    className="text-link underline underline-offset-2"
                    href={rulesetPath(ruleset.data.id) as Route}
                  >
                    {`${ruleset.data.key} v${String(ruleset.data.version)}`}
                  </Link>,
                ],
                ['Name', ruleset.data.name],
                ['Version status now', ruleset.data.status],
              ]}
            />
          ) : (
            <ReadNotice reason={ruleset.reason} />
          )}
        </section>
        <section aria-label="Frozen settings" className="mt-4 space-y-2">
          <h2 className="type-label">Frozen settings</h2>
          {current.rulesetSnapshot === null ? (
            <EmptyNotice>
              A draft has no snapshot yet: it plays by the version it names once it is published.
            </EmptyNotice>
          ) : (
            <Facts items={settingsFacts(fields, current.rulesetSnapshot)} />
          )}
        </section>
      </Panel>

      <Panel title="Divisions">
        <DataTable
          caption="This tournament's divisions"
          columns={[
            { key: 'name', header: 'Division' },
            { key: 'kind', header: 'Entry kind' },
            { key: 'format', header: 'Format' },
            { key: 'capacity', header: 'Capacity', numeric: true },
            { key: 'taken', header: 'Places taken', numeric: true },
            { key: 'waitlisted', header: 'Waitlisted', numeric: true },
            { key: 'fee', header: 'Entry fee', numeric: true },
            { key: 'status', header: 'Status' },
          ]}
          rows={current.divisions.map((division) => ({
            key: division.id,
            cells: {
              name: <span className="font-medium">{division.name}</span>,
              kind: choiceLabel(division.entryKind),
              format: choiceLabel(division.format),
              capacity: division.capacity,
              taken: division.placesTaken,
              waitlisted: division.waitlisted,
              fee:
                division.entryFeeMinor === 0
                  ? 'free'
                  : `${amountText(division.entryFeeMinor, current.currency)} ${current.currency}`,
              status: division.status,
            },
          }))}
          empty="No division yet."
        />
      </Panel>

      <Panel
        title="Offline-fee bill"
        description="The platform fees on this tournament’s offline entries, billed to the organizer once it ends or is cancelled."
      >
        {bill === undefined ? (
          <output className="block text-sm text-foreground-muted">
            Reading the bill needs <Key>{TOURNAMENT_PERMISSIONS.feeBillRead}</Key>, which you do not
            hold.
          </output>
        ) : bill.ok ? (
          <div className="space-y-4">
            <Facts
              items={[
                ['Status', bill.data.status],
                [
                  'Amount',
                  `${amountText(bill.data.amountMinor, bill.data.currency)} ${bill.data.currency}`,
                ],
                ['Attempts', String(bill.data.attempts)],
                ['Next attempt', instantText(bill.data.nextAttemptAt)],
                ['Paid', instantText(bill.data.paidAt)],
                ['Waived because', bill.data.waivedReason ?? '—'],
              ]}
            />
            {feeBillWaivable(bill.data.status) ? (
              canWaive ? (
                <WaiveFeeBillForm tournamentId={current.id} csrfField={<CsrfField />} />
              ) : (
                <output className="block text-sm text-foreground-muted">
                  Waiving a bill needs <Key>{TOURNAMENT_PERMISSIONS.feeBillWaive}</Key>, which you
                  do not hold.
                </output>
              )
            ) : null}
          </div>
        ) : bill.reason === 'not_found' ? (
          <EmptyNotice>
            No bill yet: one is written when the tournament ends or is cancelled.
          </EmptyNotice>
        ) : (
          <ReadNotice reason={bill.reason} />
        )}
      </Panel>
    </>
  );
}
