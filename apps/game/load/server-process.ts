/**
 * The system under load, in its own process (P59 load harness).
 *
 * A real `buildGameServer` on a real socket, plus the in-process API from
 * `test/support/fake-api.ts` answering over real HTTP with a configurable delay.
 * Kept out of the driver's process so two thousand client sockets do not share
 * an event loop with the server they are measuring.
 *
 * Speaks to its parent over IPC:
 *
 * - on start → `{ type: 'ready', gameServerUrl, apiUrl }`
 * - `{ type: 'games', count }` → `{ type: 'games', games: [...] }` with room tokens minted
 * - `{ type: 'stats' }` → `{ type: 'stats', rss, heapUsed, cpu, rooms, counters }`
 * - `{ type: 'stop' }` → exits
 */

import type { AddressInfo } from 'node:net';

import { LocalDriver, LocalPresence, matchMaker } from '@colyseus/core';

import { HttpGameApi } from '../src/api/game-api.client.js';
import { RoomTokenVerifier } from '../src/auth/room-token-verifier.js';
import { createLogger } from '../src/logger.js';
import { startGameServer } from '../src/server.js';
import type { GameMetrics } from '../src/telemetry/metrics.js';
import { FAKE_ISSUER, FAKE_SERVICE_TOKEN, FakeGameApi } from '../test/support/fake-api.js';

type Request = { type: 'games'; count: number } | { type: 'stats' } | { type: 'stop' };

const send = (message: unknown): void => {
  process.send?.(message);
};

const latencyMs = Number(process.env['LOAD_API_LATENCY_MS'] ?? '5');
const api = await new FakeGameApi().listen();
api.latencyMs = latencyMs;

const latencies: Record<string, number[]> = { deadline: [], observe: [] };
const counts: Record<string, number> = {};
const bump = (name: string): void => {
  counts[name] = (counts[name] ?? 0) + 1;
};
const metrics: GameMetrics = {
  roomOpened: () => bump('roomOpened'),
  roomClosed: () => bump('roomClosed'),
  reconnect: (outcome) => bump(`reconnect:${outcome}`),
  forfeit: (kind) => bump(`forfeit:${kind}`),
  resolutionLatency: (stage, ms) => void latencies[stage]?.push(ms),
  apiError: (operation) => bump(`apiError:${operation}`),
  heartbeatFailed: () => bump('heartbeatFailed'),
};

const started = await startGameServer(
  {
    api: new HttpGameApi({ baseUrl: api.baseUrl, serviceToken: FAKE_SERVICE_TOKEN }),
    verifier: new RoomTokenVerifier(FAKE_ISSUER, [api.publicKey]),
    metrics,
    logger: createLogger('warn'),
    reconnectSeconds: 300,
    pollMs: 20_000,
    allowedOrigins: [],
    presence: new LocalPresence(),
    driver: new LocalDriver(),
    ready: async () => true,
  },
  { port: 0, host: '127.0.0.1' },
);
await started.accepting;
const { server } = started;
const address = started.http.address() as AddressInfo;
const { port } = address;
const cpuAtStart = process.cpuUsage();

process.on('message', (message: Request) => {
  void (async () => {
    switch (message.type) {
      case 'games': {
        const games = await Promise.all(
          Array.from({ length: message.count }, async () => {
            const game = api.createGame();
            return {
              ...game,
              challengerToken: await api.mintRoomToken(game.challenger, game.gameId, {
                ttlSeconds: 3600,
              }),
              challengeeToken: await api.mintRoomToken(game.challengee, game.gameId, {
                ttlSeconds: 3600,
              }),
            };
          }),
        );
        send({ type: 'games', games });
        break;
      }
      case 'stats': {
        const memory = process.memoryUsage();
        const cpu = process.cpuUsage(cpuAtStart);
        send({
          type: 'stats',
          rss: memory.rss,
          heapUsed: memory.heapUsed,
          cpuUserMs: cpu.user / 1000,
          cpuSystemMs: cpu.system / 1000,
          rooms: (await matchMaker.query({})).length,
          counts,
          latencies,
          api: api.counters,
        });
        break;
      }
      case 'stop':
        await server.gracefullyShutdown(false);
        await api.close();
        process.exit(0);
    }
  })();
});

send({ type: 'ready', gameServerUrl: `ws://127.0.0.1:${String(port)}`, apiUrl: api.baseUrl });
