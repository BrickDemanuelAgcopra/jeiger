/**
 * Games ▸ Leaderboards (`RPS-7`; feature map §13 "visualization", §40; P64).
 *
 * Every board built for the current period — the global one and one per
 * country with a listed player — exactly as the nightly job left them, with
 * ids beside the names and how many players the build left out. The one
 * write on the console is here: a rebuild, for a viewer holding
 * `permission.games.manage`; everybody else reads a sentence naming it.
 */

import type { Metadata } from 'next';
import { Button, Select } from '@jeiger/ui';
import { LEADERBOARD_PERIODS, type LeaderboardPeriod } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { RebuildLeaderboardsForm } from '@/components/games/rebuild-form';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import { listLeaderboards } from '@/lib/server/games';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Leaderboards' };

const COLUMNS = [
  { key: 'rank', header: '#', mono: true, numeric: true },
  { key: 'player', header: 'Player' },
  { key: 'user', header: 'Account', mono: true },
  { key: 'wins', header: 'Wins', mono: true, numeric: true },
  { key: 'played', header: 'Played', mono: true, numeric: true },
  { key: 'rate', header: 'Win rate', mono: true, numeric: true },
] as const;

const PERIOD_LABEL: Readonly<Record<LeaderboardPeriod, string>> = {
  weekly: 'This week',
  all_time: 'All time',
};

export default async function LeaderboardsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const raw = one(params['period']);
  const period = LEADERBOARD_PERIODS.find((value) => value === raw) ?? 'weekly';

  const [session, boards] = await Promise.all([currentSession(), listLeaderboards(period)]);
  const canRebuild = session !== undefined && can(session, 'permission.games.manage');

  return (
    <>
      <PageHeader
        title="Leaderboards"
        description="Ranked by wins, then win rate, then fewer forfeits given, then who got there first (rankStandings in @jeiger/contracts). A player who opted out, or whom a contributor hides, is on no board; the count of them is shown, never who. Rebuilt nightly by rps.stats_cron."
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="period"
              label="Period"
              defaultValue={period}
              options={LEADERBOARD_PERIODS.map((value) => ({ value, label: PERIOD_LABEL[value] }))}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      />

      <Panel
        title="Rebuild"
        description="Enqueues the same job the night runs, so a change to rps.leaderboard or a privacy opt-out shows without waiting. Written to admin_audit."
      >
        {canRebuild ? (
          <RebuildLeaderboardsForm csrfField={<CsrfField />} />
        ) : (
          <p className="text-sm text-foreground-muted">
            Requesting a rebuild needs <span className="font-mono">permission.games.manage</span>,
            which this session does not hold. The boards below are read with{' '}
            <span className="font-mono">permission.games.read</span>.
          </p>
        )}
      </Panel>

      {boards.ok ? (
        boards.data.length === 0 ? (
          <Panel title={PERIOD_LABEL[period]}>
            <p className="text-sm text-foreground-muted">
              No board has been built for this period yet — the nightly job has not run since the
              period began, or no game has ended.
            </p>
          </Panel>
        ) : (
          boards.data.map((board) => (
            <Panel
              key={board.region ?? 'global'}
              title={board.region === null ? 'Everywhere' : `Country ${board.region}`}
              description={`Built ${board.computedAt} · ${board.entries.length} listed · ${board.hiddenCount} hidden by choice or by a contributor`}
            >
              <DataTable
                caption={`The ${PERIOD_LABEL[period].toLowerCase()} board for ${board.region ?? 'everywhere'}`}
                columns={COLUMNS}
                rows={board.entries.map((entry) => ({
                  key: entry.userId,
                  cells: {
                    rank: entry.rank,
                    player: entry.displayName,
                    user: entry.userId,
                    wins: entry.wins,
                    played: entry.played,
                    rate: `${entry.winRatePct}%`,
                  },
                }))}
                empty="Nobody qualified for this board."
              />
            </Panel>
          ))
        )
      ) : (
        <Panel title={PERIOD_LABEL[period]}>
          <ReadNotice reason={boards.reason} />
        </Panel>
      )}
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
