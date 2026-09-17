/**
 * Games ▸ RPS Rooms (`RPS-2`, `RPS-3`; feature map §13, §40; P64).
 *
 * Every game in Created or InProgress, with the open cycle's deadline and the
 * game server's last heartbeat — the two facts PDD §9.2's outage fallback is
 * decided from. Read-only: a room is a view over `rps_games`, and the cycle
 * job and the outage sweep are the only honest actors on it.
 */

import type { Metadata } from 'next';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { listRooms } from '@/lib/server/games';

export const metadata: Metadata = { title: 'RPS Rooms' };

const COLUMNS = [
  { key: 'game', header: 'Game', mono: true },
  { key: 'event', header: 'Event', mono: true },
  { key: 'state', header: 'State' },
  { key: 'cycle', header: 'Cycle', numeric: true },
  { key: 'score', header: 'Score', mono: true, numeric: true },
  { key: 'closes', header: 'Window closes', mono: true },
  { key: 'room', header: 'Room', mono: true },
  { key: 'started', header: 'Started', mono: true },
] as const;

export default async function RpsRoomsPage(): Promise<React.JSX.Element> {
  const rooms = await listRooms();

  return (
    <>
      <PageHeader
        title="RPS Rooms"
        description="Games that are open right now. A game whose window closes with no pick is decided by the forfeit job, not by anybody here; a game whose server has been silent past rps.outage_grace_minutes falls back to an even split by the sweep."
      />

      <Panel
        title="Game server"
        description={
          rooms.ok
            ? rooms.data.heartbeatAt === null
              ? 'No heartbeat has ever been recorded — the Colyseus server has not reported in on this environment.'
              : `Last heartbeat ${rooms.data.heartbeatAt}.`
            : undefined
        }
      >
        {rooms.ok ? null : <ReadNotice reason={rooms.reason} />}
      </Panel>

      <Panel
        title="Open games"
        description={
          rooms.ok
            ? pageSummary(rooms.data.items.length, rooms.data.total, 'open games')
            : undefined
        }
      >
        {rooms.ok ? (
          <DataTable
            caption="Every game in Created or InProgress, with its open cycle's deadline"
            columns={COLUMNS}
            rows={rooms.data.items.map((room) => ({
              key: room.gameId,
              cells: {
                game: room.gameId,
                event: room.eventId,
                state: room.state,
                cycle: `${room.currentCycle} / ${room.bestOf}`,
                score: `${room.score.challenger} – ${room.score.challengee}`,
                closes: room.cycleClosesAt ?? <Dash />,
                room: room.roomId ?? <Dash />,
                started: room.startedAt ?? <Dash />,
              },
            }))}
            empty="No game is open right now."
          />
        ) : (
          <ReadNotice reason={rooms.reason} />
        )}
      </Panel>
    </>
  );
}
