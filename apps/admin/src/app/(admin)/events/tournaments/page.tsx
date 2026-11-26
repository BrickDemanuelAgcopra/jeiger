/**
 * Events ▸ Tournaments (TASK-244f · `TRN-1`, `TRN-9`; feature map §14a, §40;
 * PDD §8.14 "Admin": read every tournament).
 *
 * Every tournament on the platform, newest first, filtered by status and paged
 * as `GET /admin/tournaments` pages (`limit`/`offset`). The API filters by
 * status only, so this list does too.
 *
 * ## Read-only, because a tournament is its organizer's
 *
 * Publishing, opening registration, the draw, scoring and cancelling are the
 * organizer's moves on `/tournaments/:id/manage`, each under the tournament's
 * own lock with its own audit row and its refunds. The admin controller offers
 * none of them, so this console draws none (PDD §8.14). The one write an
 * administrator has here is waiving an offline-fee bill, on a tournament's page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button } from '@jeiger/ui';
import { TOURNAMENT_STATUSES } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager } from '@/components/pager';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { instantText } from '@/lib/certified-partner-consoles';
import { listTournaments } from '@/lib/server/tournaments';
import {
  RULESETS_PATH,
  TOURNAMENTS_PATH,
  TOURNAMENT_PAGE_SIZE,
  choiceLabel,
  offsetOf,
  tournamentPath,
  tournamentStatusFilterOf,
} from '@/lib/tournament-consoles';

export const metadata: Metadata = { title: 'Tournaments' };

export default async function TournamentsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = tournamentStatusFilterOf(params);
  const offset = offsetOf(params);
  const tournaments = await listTournaments({
    ...(status === undefined ? {} : { status }),
    offset,
  });

  return (
    <>
      <PageHeader
        title="Tournaments"
        description="Every tournament on the platform, any status, newest first. Running one — registration, the draw, scores, cancelling — is its organizer’s; this console reads them and keeps the rules they are played under."
      />

      <Panel
        title="Tournaments"
        description={
          tournaments.ok
            ? pageSummary(
                tournaments.data.items.length,
                tournaments.data.total,
                'tournaments',
                'tournament',
              )
            : undefined
        }
        actions={
          <form className="flex items-end gap-2" aria-label="Filter tournaments">
            <FilterSelect
              id="tournaments-status"
              name="status"
              label="Status"
              value={status}
              any="any status"
              options={TOURNAMENT_STATUSES.map((value) => ({ value, label: choiceLabel(value) }))}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {tournaments.ok ? (
          <>
            <DataTable
              caption="Tournaments across the platform"
              columns={[
                { key: 'title', header: 'Tournament' },
                { key: 'sport', header: 'Sport' },
                { key: 'organizer', header: 'Organizer' },
                { key: 'region', header: 'Region', mono: true },
                { key: 'starts', header: 'Starts', mono: true },
                { key: 'divisions', header: 'Divisions', numeric: true },
                { key: 'entries', header: 'Entries', numeric: true },
                { key: 'status', header: 'Status' },
              ]}
              rows={tournaments.data.items.map((tournament) => ({
                key: tournament.id,
                cells: {
                  title: (
                    <Link
                      className="font-medium text-link underline underline-offset-2"
                      href={tournamentPath(tournament.id) as Route}
                    >
                      {tournament.title}
                    </Link>
                  ),
                  sport: choiceLabel(tournament.sport),
                  organizer: tournament.organizerName ?? <Dash />,
                  region: tournament.region,
                  starts: instantText(tournament.startsAt),
                  divisions: tournament.divisions.length,
                  entries: tournament.divisions.reduce(
                    (sum, division) => sum + division.placesTaken,
                    0,
                  ),
                  status: (
                    <Badge size="sm" mono tone="neutral">
                      {tournament.status}
                    </Badge>
                  ),
                },
              }))}
              empty={
                status === undefined
                  ? 'No tournament has been drafted yet.'
                  : `No tournament is ${choiceLabel(status)}.`
              }
            />
            <Pager
              path={TOURNAMENTS_PATH}
              params={{ status }}
              offset={offset}
              shown={tournaments.data.items.length}
              total={tournaments.data.total}
              pageSize={TOURNAMENT_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={tournaments.reason} />
        )}
      </Panel>

      <Panel title="The rules they are played under">
        <p className="text-sm text-foreground-muted">
          A tournament copies its ruleset’s settings when it is published and plays by that copy
          ever after, so a later version never changes a tournament already running. The versions
          are on{' '}
          <Link href={RULESETS_PATH as Route} className="underline underline-offset-2">
            Events ▸ Tournament Rulesets
          </Link>
          ; which plans may create tournaments is{' '}
          <Link href="/subscriptions/entitlements" className="underline underline-offset-2">
            Subscriptions ▸ Entitlements
          </Link>{' '}
          (<span className="font-mono">tournament.*</span>), and the{' '}
          <span className="font-mono">tournaments</span> flag and each sport’s flag are on{' '}
          <Link href="/system/feature-flags" className="underline underline-offset-2">
            System ▸ Feature Flags
          </Link>
          .
        </p>
      </Panel>
    </>
  );
}
