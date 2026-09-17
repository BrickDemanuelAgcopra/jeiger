/**
 * Games ▸ Results & Forfeits (`RPS-3`, `RPS-5`, `RPS-6`; feature map §13,
 * §40; P64).
 *
 * Every ended game under one preset filter (`RESULT_SCREENS`), optionally one
 * account's. Read-only: a result was decided under the game's lock and is in
 * the append-only game log, and the cost share it bound is the negotiation's.
 */

import type { Metadata } from 'next';
import { Button, Input, Select } from '@jeiger/ui';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { RESULT_SCREENS, listResults, resultFilterOf } from '@/lib/server/games';

export const metadata: Metadata = { title: 'Results & Forfeits' };

const COLUMNS = [
  { key: 'game', header: 'Game', mono: true },
  { key: 'state', header: 'State' },
  { key: 'how', header: 'Ended by' },
  { key: 'winner', header: 'Winner', mono: true },
  { key: 'score', header: 'Score', mono: true, numeric: true },
  { key: 'cycles', header: 'Cycles', numeric: true },
  { key: 'decided', header: 'Decided', mono: true },
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export default async function ResultsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const filter = resultFilterOf(one(params['filter']));
  const userId = one(params['userId']);
  const validUser = userId !== undefined && UUID.test(userId) ? userId : undefined;

  const results = await listResults({ filter, userId: validUser });

  return (
    <>
      <PageHeader
        title="Results & Forfeits"
        description="How every finished match ended: by play, by a forfeit (somebody never picked inside the window), by the outage fallback (an even split, PDD §9.2), or not at all. The winner's cost share is 0 % and the loser's 100 %, bound by the cost-share module, which is why there is nothing to change here."
      />

      <Panel
        title={RESULT_SCREENS[filter]}
        description={
          results.ok
            ? pageSummary(results.data.items.length, results.data.total, 'games on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="filter"
              label="Ended by"
              defaultValue={filter}
              options={Object.entries(RESULT_SCREENS).map(([value, label]) => ({ value, label }))}
            />
            <Input name="userId" label="Account id" defaultValue={userId ?? ''} />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {results.ok ? (
          <DataTable
            caption="Ended games, newest first, with how each was decided"
            columns={COLUMNS}
            rows={results.data.items.map((game) => ({
              key: game.gameId,
              cells: {
                game: game.gameId,
                state: game.state,
                how:
                  game.state === 'Fallback'
                    ? `fallback (${game.fallbackReason ?? 'unknown'})`
                    : game.forfeitedBy !== null
                      ? 'forfeit'
                      : game.state === 'Finished'
                        ? 'play'
                        : 'cancelled',
                winner: game.winnerId ?? <Dash />,
                score: `${game.score.challenger} – ${game.score.challengee}`,
                cycles: game.cyclesPlayed,
                decided: game.decidedAt ?? <Dash />,
              },
            }))}
            empty={
              filter === 'all' && validUser === undefined
                ? 'No game has ended yet.'
                : 'No game matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={results.reason} />
        )}
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
