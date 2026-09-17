/* oxlint-disable no-await-in-loop -- batches are sequential on purpose: a load
   harness that opened every socket at once would measure the kernel's accept
   queue, not the room server. */
/**
 * The 1,000-concurrent-rooms load harness (P59 · TASK-059; PDD §18 "Load").
 *
 * What one run does:
 *
 * 1. forks `server-process.ts` — the real room server plus an API stand-in;
 * 2. joins `--rooms` games × 2 players, `--join-batch` sockets at a time, and
 *    waits for every room to open its first window (the room calls `start`);
 * 3. **holds** every room open at once for `--hold-seconds`, sampling the
 *    server's memory and CPU — the "concurrent" in the acceptance criterion;
 * 4. plays every match to a best-of-3 result (two decisive cycles), all rooms
 *    at once, each move on the API and a nudge to the room — exactly the client
 *    contract in ADR-067 — and times how long each cycle takes to appear in the
 *    *other* player's room after the deciding reveal returns;
 * 5. prints a JSON report and exits non-zero if anything failed.
 *
 * `pnpm --filter @jeiger/game load -- --rooms 1000`
 *
 * What it does **not** measure: `api-core` itself. The API is stubbed with a
 * fixed delay (`LOAD_API_LATENCY_MS`, default 5 ms) so the number is the room
 * server's; the API's own load profile is a k6 concern (P60's burst test).
 */

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Player, eventually } from '../test/support/player.js';

interface GameTicket {
  readonly gameId: string;
  readonly challenger: string;
  readonly challengee: string;
  readonly challengerToken: string;
  readonly challengeeToken: string;
}

interface Stats {
  readonly rss: number;
  readonly heapUsed: number;
  readonly cpuUserMs: number;
  readonly cpuSystemMs: number;
  readonly rooms: number;
  readonly counts: Record<string, number>;
  readonly latencies: Record<string, number[]>;
  readonly api: Record<string, number>;
}

function argument(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : Number(process.argv[index + 1]);
  return value === undefined || Number.isNaN(value) ? fallback : value;
}

const ROOMS = argument('rooms', 1000);
const JOIN_BATCH = argument('join-batch', 100);
const HOLD_SECONDS = argument('hold-seconds', 30);

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

const summary = (values: readonly number[]) => ({
  count: values.length,
  p50: Math.round(percentile(values, 50)),
  p95: Math.round(percentile(values, 95)),
  p99: Math.round(percentile(values, 99)),
  max: Math.round(percentile(values, 100)),
});

const mb = (bytes: number): number => Math.round(bytes / 1024 / 1024);

const child = fork(fileURLToPath(new URL('./server-process.js', import.meta.url)), {
  stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
});

function ask<T>(message: unknown, type: string): Promise<T> {
  return new Promise((resolve) => {
    const listener = (reply: { type: string }) => {
      if (reply.type !== type) return;
      child.off('message', listener);
      resolve(reply as T);
    };
    child.on('message', listener);
    if (message !== undefined) child.send(message as never);
  });
}

const errors: string[] = [];
const fail = (what: string) => (error: unknown) => {
  errors.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
};

const { gameServerUrl, apiUrl } = await ask<{ gameServerUrl: string; apiUrl: string }>(
  undefined,
  'ready',
);
const baseline = await ask<Stats>({ type: 'stats' }, 'stats');
const { games } = await ask<{ games: GameTicket[] }>({ type: 'games', count: ROOMS }, 'games');

/* ------------------------------------------------------------------- join */

const pairs = games.map((game) => ({
  game,
  challenger: new Player({
    gameServerUrl,
    apiUrl,
    gameId: game.gameId,
    userId: game.challenger,
    token: game.challengerToken,
    authHeaders: { 'x-test-user': game.challenger },
  }),
  challengee: new Player({
    gameServerUrl,
    apiUrl,
    gameId: game.gameId,
    userId: game.challengee,
    token: game.challengeeToken,
    authHeaders: { 'x-test-user': game.challengee },
  }),
}));

const joinMs: number[] = [];
const joinStarted = Date.now();
const everyone = pairs.flatMap((pair) => [pair.challenger, pair.challengee]);
for (let i = 0; i < everyone.length; i += JOIN_BATCH) {
  await Promise.all(
    everyone.slice(i, i + JOIN_BATCH).map(async (player) => {
      const started = performance.now();
      try {
        await player.join();
        joinMs.push(performance.now() - started);
      } catch (error) {
        fail('join')(error);
      }
    }),
  );
}
const joinWallMs = Date.now() - joinStarted;

const opened = await Promise.allSettled(
  pairs.map((pair) =>
    eventually(
      () => pair.challengee.state['cycleNo'],
      (cycleNo) => cycleNo === 1,
      { timeoutMs: 60_000, intervalMs: 100, what: 'first window' },
    ),
  ),
);
opened.forEach((result) => {
  if (result.status === 'rejected') fail('open')(result.reason);
});

/* ------------------------------------------------------------------- hold */

const held = await ask<Stats>({ type: 'stats' }, 'stats');
const samples: Stats[] = [];
for (let second = 0; second < HOLD_SECONDS; second += 5) {
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  samples.push(await ask<Stats>({ type: 'stats' }, 'stats'));
}

/* ------------------------------------------------------------------- play */

const visibleMs: number[] = [];
const matchMs: number[] = [];
const playStarted = Date.now();

async function playMatch(pair: (typeof pairs)[number]): Promise<void> {
  const started = performance.now();
  // Two decisive cycles: paper beats rock, twice.
  for (const cycleNo of [1, 2]) {
    const moves = await Promise.all([
      pair.challenger.commit('paper', cycleNo),
      pair.challengee.commit('rock', cycleNo),
    ]);
    if (moves.some((move) => move.status !== 200)) throw new Error(`commit ${String(cycleNo)}`);
    await pair.challenger.reveal(cycleNo);
    const deciding = await pair.challengee.reveal(cycleNo);
    if (deciding.status !== 200) throw new Error(`reveal ${String(cycleNo)}`);
    const decidedAt = performance.now();
    await eventually(
      () => (pair.challenger.state['cycles'] as unknown[] | undefined)?.length ?? 0,
      (count) => count >= cycleNo,
      { timeoutMs: 60_000, intervalMs: 10, what: `cycle ${String(cycleNo)} in the room` },
    );
    visibleMs.push(performance.now() - decidedAt);
  }
  await eventually(
    () => pair.challenger.state['gameState'],
    (state) => state === 'Finished',
    { timeoutMs: 60_000, intervalMs: 20, what: 'Finished' },
  );
  matchMs.push(performance.now() - started);
}

const played = await Promise.allSettled(pairs.map(playMatch));
played.forEach((result) => {
  if (result.status === 'rejected') fail('play')(result.reason);
});
const playWallMs = Date.now() - playStarted;
const after = await ask<Stats>({ type: 'stats' }, 'stats');

/* ----------------------------------------------------------------- report */

const peakRss = Math.max(held.rss, ...samples.map((sample) => sample.rss), after.rss);
const report = {
  configuration: {
    rooms: ROOMS,
    clients: everyone.length,
    joinBatch: JOIN_BATCH,
    holdSeconds: HOLD_SECONDS,
    apiLatencyMs: Number(process.env['LOAD_API_LATENCY_MS'] ?? '5'),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
  },
  join: { wallMs: joinWallMs, perClientMs: summary(joinMs) },
  hold: {
    roomsOpenAtOnce: held.rooms,
    serverRssMb: { baseline: mb(baseline.rss), allRoomsOpen: mb(held.rss), peak: mb(peakRss) },
    serverHeapMb: { baseline: mb(baseline.heapUsed), allRoomsOpen: mb(held.heapUsed) },
    serverCpuMsDuringHold: Math.round(
      (samples.at(-1)?.cpuUserMs ?? held.cpuUserMs) +
        (samples.at(-1)?.cpuSystemMs ?? held.cpuSystemMs) -
        held.cpuUserMs -
        held.cpuSystemMs,
    ),
  },
  play: {
    wallMs: playWallMs,
    matchesFinished: matchMs.length,
    cycleVisibleInRoomMs: summary(visibleMs),
    matchMs: summary(matchMs),
    serverObserveLatencyMs: summary(after.latencies['observe'] ?? []),
  },
  server: { counts: after.counts, api: after.api },
  errors: { count: errors.length, first: errors.slice(0, 10) },
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

await Promise.all(everyone.map((player) => player.room?.leave(true).catch(() => 0)));
child.send({ type: 'stop' });
process.exit(errors.length === 0 && matchMs.length === ROOMS ? 0 : 1);
