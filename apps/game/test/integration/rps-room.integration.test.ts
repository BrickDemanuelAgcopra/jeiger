/* oxlint-disable no-await-in-loop -- a match is a sequence of moves */
/**
 * `RpsRoom` end to end: a real Colyseus server, real WebSockets, two real SDK
 * clients, and an API over real HTTP that decides with the real rules
 * (`RPS-2`, `RPS-6`; PDD §9.2; P59 · TASK-059).
 *
 * The four acceptance criteria, each its own test:
 *
 * 1. **two clients complete a best-of-3 with commit-reveal** — and neither the
 *    room's state nor anything it broadcast ever carried a pick before the cycle
 *    resolved, or a commit hash at all;
 * 2. **a forged reveal is rejected** — by the API, the room shows nothing
 *    changed, and the honest reveal that follows still decides the cycle;
 * 3. **a disconnect and reconnect inside the window keeps the seat and the
 *    state** — the opponent sees the seat drop and return, a stranger cannot
 *    take it meanwhile, and the match continues;
 * 4. **a room rebuilt from nothing shows the same game** — the restart case:
 *    everything a room shows comes from the API.
 *
 * Plus the joins that must be refused, and the timer path: a window the forfeit
 * job resolves with nobody moving still reaches both players.
 */

import type { AddressInfo } from 'node:net';

import { LocalDriver, LocalPresence, matchMaker, type Server } from '@colyseus/core';
import type { Room } from '@colyseus/sdk';
import { RPS_ROOM_NAME, type RpsHandKind } from '@jeiger/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { HttpGameApi } from '../../src/api/game-api.client.js';
import { RoomTokenVerifier } from '../../src/auth/room-token-verifier.js';
import { createLogger } from '../../src/logger.js';
import { MAX_REQUEST_BODY_BYTES, startGameServer } from '../../src/server.js';
import type { GameMetrics } from '../../src/telemetry/metrics.js';
import { FAKE_ISSUER, FAKE_SERVICE_TOKEN, FakeGameApi } from '../support/fake-api.js';
import { eventually, Player } from '../support/player.js';

const RECONNECT_SECONDS = 300;

function recordingMetrics() {
  const counts: Record<string, number> = {};
  const bump = (name: string) => () => {
    counts[name] = (counts[name] ?? 0) + 1;
  };
  const metrics: GameMetrics = {
    roomOpened: bump('roomOpened'),
    roomClosed: bump('roomClosed'),
    reconnect: (outcome) => bump(`reconnect:${outcome}`)(),
    forfeit: (kind) => bump(`forfeit:${kind}`)(),
    resolutionLatency: (stage) => bump(`latency:${stage}`)(),
    apiError: (operation) => bump(`apiError:${operation}`)(),
    heartbeatFailed: bump('heartbeatFailed'),
  };
  return { counts, metrics };
}

let api: FakeGameApi;
let server: Server;
let gameServerUrl: string;
const recorded = recordingMetrics();
const players: Player[] = [];

beforeAll(async () => {
  api = await new FakeGameApi().listen();
  const started = await startGameServer(
    {
      api: new HttpGameApi({ baseUrl: api.baseUrl, serviceToken: FAKE_SERVICE_TOKEN }),
      verifier: new RoomTokenVerifier(FAKE_ISSUER, [api.publicKey]),
      metrics: recorded.metrics,
      logger: createLogger('error'),
      reconnectSeconds: RECONNECT_SECONDS,
      pollMs: 60_000,
      allowedOrigins: ['http://localhost:3000'],
      presence: new LocalPresence(),
      driver: new LocalDriver(),
      ready: async () => true,
    },
    { port: 0, host: '127.0.0.1' },
  );
  await started.accepting;
  server = started.server;
  const address = started.http.address() as AddressInfo;
  gameServerUrl = `ws://127.0.0.1:${String(address.port)}`;
});

afterEach(async () => {
  await Promise.all(players.splice(0).map((player) => player.room?.leave(true).catch(() => 0)));
  await Promise.all(matchMaker.disconnectAll());
});

afterAll(async () => {
  await server.gracefullyShutdown(false);
  await api.close();
});

async function seat(
  gameId: string,
  userId: string,
  options: { join?: boolean } = {},
): Promise<Player> {
  const player = new Player({
    gameServerUrl,
    apiUrl: api.baseUrl,
    gameId,
    userId,
    token: await api.mintRoomToken(userId, gameId),
    authHeaders: { 'x-test-user': userId },
  });
  players.push(player);
  if (options.join !== false) await player.join();
  return player;
}

async function twoPlayers(options: { bestOf?: number; openedAtAccept?: boolean } = {}) {
  const game = api.createGame(options);
  const challenger = await seat(game.gameId, game.challenger);
  const challengee = await seat(game.gameId, game.challengee);
  // Since P60 the window opened when the challenge was accepted; a game created
  // before P60 is opened by the room once both seats are present.
  await eventually(
    () => challenger.state['cycleNo'],
    (cycleNo) => cycleNo === 1,
    { what: 'the first window to open' },
  );
  // Waiting for cycle 1 used to imply both seats had been seen, because only
  // two seats opened it; now it is open from the start, so wait for them too.
  await eventually(
    () =>
      (challenger.state['challenger'] as { connected?: boolean } | undefined)?.connected === true &&
      (challenger.state['challengee'] as { connected?: boolean } | undefined)?.connected === true,
    (both) => both,
    { what: 'both seats to show as connected' },
  );
  return { game, challenger, challengee };
}

/** A seat's synced state as one client sees it. */
const seatSnapshot = (who: Player, which: 'challenger' | 'challengee') =>
  who.state[which] as Record<string, unknown> | undefined;

/** Everything a client received, to prove nothing secret was ever in it. */
function wiretap(room: Room): unknown[] {
  const seen: unknown[] = [];
  room.onMessage('*', (type, payload) => seen.push({ type, payload }));
  room.onStateChange((state) => seen.push(JSON.parse(JSON.stringify(state))));
  return seen;
}

async function playCycle(
  challenger: Player,
  challengee: Player,
  picks: { challenger: RpsHandKind; challengee: RpsHandKind },
  tap?: unknown[],
): Promise<void> {
  const cycleNo = challenger.state['cycleNo'] as number;

  expect((await challenger.commit(picks.challenger, cycleNo)).status).toBe(200);
  expect((await challengee.commit(picks.challengee, cycleNo)).status).toBe(200);
  await eventually(
    () => challengee.state['phase'],
    (phase) => phase === 'reveal',
    { what: 'the reveal phase' },
  );

  // Both have committed and neither has revealed: nothing on either wire may
  // name a hand for this cycle.
  if (tap !== undefined) {
    const decided = (challenger.state['cycles'] as unknown[]).length;
    expect(tap.length).toBeGreaterThan(0);
    const wire = JSON.stringify(tap);
    expect(decided).toBe(cycleNo - 1);
    expect(wire).not.toMatch(/[0-9a-f]{64}/u);
  }

  expect((await challenger.reveal(cycleNo)).status).toBe(200);
  expect((await challengee.reveal(cycleNo)).status).toBe(200);
  await eventually(
    () => (challenger.state['cycles'] as { cycleNo: number }[]).length,
    (count) => count === cycleNo,
    { what: `cycle ${String(cycleNo)} to resolve in the room` },
  );
}

describe('RpsRoom (P59)', () => {
  it('lets two clients complete a best-of-3 with commit-reveal', async () => {
    const { game, challenger, challengee } = await twoPlayers({ bestOf: 3 });
    const tap = wiretap(challengee.room as Room);
    const results: unknown[] = [];
    challengee.room?.onMessage('cycle_resolved', (cycle) => results.push(cycle));
    const decided = new Promise<unknown>((resolve) =>
      challenger.room?.onMessage('match_decided', resolve),
    );

    expect(challenger.state['gameState']).toBe('InProgress');
    expect(challenger.state['bestOf']).toBe(3);
    expect((challenger.state['challenger'] as { connected: boolean }).connected).toBe(true);
    expect((challenger.state['challengee'] as { connected: boolean }).connected).toBe(true);

    // Cycle 1: a draw replays. Cycle 2: challenger. Cycle 3: challenger again.
    await playCycle(challenger, challengee, { challenger: 'rock', challengee: 'rock' }, tap);
    expect(challenger.state['challengerScore']).toBe(0);
    await playCycle(challenger, challengee, { challenger: 'paper', challengee: 'rock' }, tap);
    expect(challenger.state['challengerScore']).toBe(1);
    await playCycle(challenger, challengee, { challenger: 'scissors', challengee: 'paper' }, tap);

    expect(await decided).toEqual({ winner: 'challenger', forfeitedBy: null });
    await eventually(
      () => challengee.state['gameState'],
      (state) => state === 'Finished',
      { what: 'Finished' },
    );
    expect(challengee.state).toMatchObject({
      phase: 'resolved',
      winner: 'challenger',
      challengerScore: 2,
      challengeeScore: 0,
    });
    expect(
      (challengee.state['cycles'] as Record<string, unknown>[]).map((cycle) => [
        cycle['challengerPick'],
        cycle['challengeePick'],
        cycle['winner'],
      ]),
    ).toEqual([
      ['rock', 'rock', ''],
      ['paper', 'rock', 'challenger'],
      ['scissors', 'paper', 'challenger'],
    ]);
    expect(results).toHaveLength(3);

    // The authority agrees, because it decided.
    expect(api.view(game.gameId)).toMatchObject({ state: 'Finished', winner: 'challenger' });
    // The room never persisted a move: every commit and reveal went to the API
    // on the player's route, never through an internal one.
    expect(api.counters.commit).toBeGreaterThanOrEqual(6);
    expect(recorded.counts['latency:observe']).toBeGreaterThanOrEqual(3);
  });

  it('joins a game whose first window opened at accept, and never asks to start it (P60)', async () => {
    const before = api.counters.start;
    const { challenger } = await twoPlayers();
    expect(challenger.state['gameState']).toBe('InProgress');
    expect(challenger.state['cycleNo']).toBe(1);
    expect(api.counters.start).toBe(before);
  });

  it('still opens the first window of a game created before P60', async () => {
    const before = api.counters.start;
    const { challenger } = await twoPlayers({ openedAtAccept: false });
    expect(challenger.state['cycleNo']).toBe(1);
    expect(api.counters.start).toBeGreaterThan(before);
  });

  it('rejects a forged reveal and still accepts the honest one', async () => {
    const { challenger, challengee } = await twoPlayers();
    await challenger.commit('rock', 1);
    await challengee.commit('scissors', 1);
    await eventually(
      () => challenger.state['phase'],
      (phase) => phase === 'reveal',
    );

    const forged = await challenger.forgeReveal('paper', 1);
    expect(forged.status).toBe(409);
    expect(forged.body).toEqual({ reason: 'forged_reveal' });

    // The nudge that followed made the room look again, and nothing moved.
    const beforeState = api.counters.state;
    await eventually(
      () => api.counters.state,
      (count) => count > beforeState,
    );
    expect(challenger.state['phase']).toBe('reveal');
    expect((challenger.state['challenger'] as { revealed: boolean }).revealed).toBe(false);
    expect(challenger.state['cycles']).toHaveLength(0);

    expect((await challenger.reveal(1)).status).toBe(200);
    expect((await challengee.reveal(1)).status).toBe(200);
    await eventually(
      () => challengee.state['challengerScore'],
      (score) => score === 1,
      { what: 'the honest reveal to win the cycle' },
    );
    expect(api.counters.forgedReveals).toBe(1);
  });

  it('keeps the seat and the state across a disconnect and reconnect inside the window', async () => {
    const { game, challenger, challengee } = await twoPlayers();
    await playCycle(challenger, challengee, { challenger: 'paper', challengee: 'rock' });
    await challenger.commit('rock', 2);

    const room = challenger.room as Room;
    const token = room.reconnectionToken;
    const sessionId = room.sessionId;
    await room.leave(false); // not consented: a dropped connection

    await eventually(
      () => (challengee.state['challenger'] as { connected: boolean }).connected,
      (connected) => connected === false,
      { what: 'the opponent to see the drop' },
    );

    // While the seat is held, nobody else can take it — not even the same person
    // on a second device with a fresh token.
    const intruder = await seat(game.gameId, game.challenger, { join: false });
    await expect(intruder.join()).rejects.toThrow();

    const resumed = await challenger.client.reconnect(token);
    challenger.room = resumed;
    expect(resumed.sessionId).toBe(sessionId);

    await eventually(
      () => (challengee.state['challenger'] as { connected: boolean }).connected,
      (connected) => connected === true,
      { what: 'the opponent to see the return' },
    );
    await eventually(
      () => resumed.state as unknown as Record<string, unknown>,
      (state) => state['cycleNo'] === 2 && state['challengerScore'] === 1,
      { what: 'the resumed client to hold the same game' },
    );
    expect(
      (resumed.state as unknown as Record<string, { committed: boolean }>)['challenger']?.committed,
    ).toBe(true);
    expect(recorded.counts['reconnect:resumed']).toBeGreaterThanOrEqual(1);

    // And the match carries on from where it was.
    expect((await challengee.commit('scissors', 2)).status).toBe(200);
    expect((await challenger.reveal(2)).status).toBe(200);
    expect((await challengee.reveal(2)).status).toBe(200);
    await eventually(
      () => challengee.state['gameState'],
      (state) => state === 'Finished',
      { what: 'the match to finish after the reconnect' },
    );
  });

  it('rebuilds a room from the API alone, as after a process restart', async () => {
    const { game, challenger, challengee } = await twoPlayers();
    await playCycle(challenger, challengee, { challenger: 'rock', challengee: 'scissors' });
    await challengee.commit('paper', 2);
    const before = JSON.parse(JSON.stringify(challenger.state)) as Record<string, unknown>;

    // Everything in memory goes.
    await Promise.all(matchMaker.disconnectAll());
    players.splice(0);

    const back = await seat(game.gameId, game.challenger);
    const after = await eventually(
      () => JSON.parse(JSON.stringify(back.state)) as Record<string, unknown>,
      (state) => state['cycleNo'] === 2,
      { what: 'the rebuilt room' },
    );
    for (const key of [
      'gameId',
      'gameState',
      'phase',
      'cycleNo',
      'bestOf',
      'closesAt',
      'challengerScore',
      'challengeeScore',
      'cycles',
    ]) {
      expect(after[key], key).toEqual(before[key]);
    }
    expect((after['challengee'] as { committed: boolean }).committed).toBe(true);
    expect((after['challengee'] as { connected: boolean }).connected).toBe(false);
  });

  it('shows a window the forfeit job resolved while nobody moved', async () => {
    const { game, challenger, challengee } = await twoPlayers();
    await challenger.commit('rock', 1);
    await challenger.reveal(1);
    const resolved = new Promise<Record<string, unknown>>((resolve) =>
      challengee.room?.onMessage('cycle_resolved', resolve),
    );

    // The BullMQ job, which runs whether or not a room exists (PDD §9.2).
    api.closeCycle(game.gameId);
    // In production the room's own deadline timer looks at closes_at + slack
    // (unit-tested in room-sync.test.ts); the window here is thirty real minutes
    // away, so a nudge makes the room look now.
    challengee.room?.send('commit', { cycleNo: 1 });

    expect(await resolved).toMatchObject({ cycleNo: 1, kind: 'forfeit', winner: 'challenger' });
    expect(recorded.counts['forfeit:forfeit']).toBeGreaterThanOrEqual(1);
  });

  it('relays an emote id to the opponent only, and drops free text', async () => {
    const { challenger, challengee } = await twoPlayers();
    const toOpponent: unknown[] = [];
    const toSender: unknown[] = [];
    challengee.room?.onMessage('emote', (message) => toOpponent.push(message));
    challenger.room?.onMessage('emote', (message) => toSender.push(message));

    challenger.room?.send('emote', { emote: 'call me on 555 0100' });
    challenger.room?.send('emote', { emote: 'wave' });

    await eventually(
      () => toOpponent.length,
      (count) => count >= 1,
      { what: 'the emote' },
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(toOpponent).toEqual([{ seat: 'challenger', emote: 'wave' }]);
    expect(toSender).toEqual([]);
    // A refused message is ignored, not a reason to drop the player.
    expect((challengee.state['challenger'] as { connected: boolean }).connected).toBe(true);
  });

  it('shows each seat’s equipped cosmetics read at join, and relays only an owned emote (P102a)', async () => {
    const game = api.createGame();
    api.games.get(game.gameId)!.cosmetics = {
      challenger: {
        arenaSkin: 'phobos',
        skin: 'ember',
        victoryAnimation: 'confetti',
        badge: 'founder',
        emotes: ['blaze', 'wave'],
      },
      challengee: {
        arenaSkin: 'default',
        skin: null,
        victoryAnimation: null,
        badge: null,
        emotes: ['wave', 'gg', 'nice', 'hurry'],
      },
    };
    const challenger = await seat(game.gameId, game.challenger);
    const challengee = await seat(game.gameId, game.challengee);

    await eventually(
      () => seatSnapshot(challengee, 'challenger')?.['arenaSkin'],
      (skin) => skin === 'phobos',
      { what: 'the challenger’s arena in the opponent’s state' },
    );
    expect(seatSnapshot(challengee, 'challenger')).toMatchObject({
      arenaSkin: 'phobos',
      skin: 'ember',
      victoryAnimation: 'confetti',
      badge: 'founder',
    });
    expect(seatSnapshot(challenger, 'challengee')).toMatchObject({
      arenaSkin: 'default',
      skin: '',
      victoryAnimation: '',
      badge: '',
    });
    expect(api.counters.cosmetics).toBeGreaterThanOrEqual(1);

    const toOpponent: unknown[] = [];
    challengee.room?.onMessage('emote', (message) => toOpponent.push(message));
    // `hurry` is a free default, but not in this seat's list; `blaze` is owned.
    challenger.room?.send('emote', { emote: 'hurry' });
    challenger.room?.send('emote', { emote: 'blaze' });
    await eventually(
      () => toOpponent.length,
      (count) => count >= 1,
      { what: 'the owned emote' },
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(toOpponent).toEqual([{ seat: 'challenger', emote: 'blaze' }]);
  });

  describe('refused joins', () => {
    it('refuses a forged, foreign, expired or mistyped token, and a stranger', async () => {
      const game = api.createGame();
      const other = api.createGame();
      const attempts = [
        'not-a-jwt-at-all-but-long-enough',
        await api.mintRoomToken(game.challenger, other.gameId),
        await api.mintRoomToken(game.challenger, game.gameId, { ttlSeconds: -60 }),
        await api.mintRoomToken(game.challenger, game.gameId, { typ: 'access+jwt' }),
        await api.mintRoomToken(game.challenger, game.gameId, { audience: 'jeiger' }),
        await api.mintRoomToken('00000000-0000-4000-8000-000000000000', game.gameId),
      ];
      const joinsBefore = api.counters.join;
      for (const token of attempts) {
        const player = new Player({
          gameServerUrl,
          apiUrl: api.baseUrl,
          gameId: game.gameId,
          userId: game.challenger,
          token,
        });
        await expect(player.join()).rejects.toThrow();
      }
      // Only the last — a valid token for someone who is not in the game — needed the API.
      expect(api.counters.join - joinsBefore).toBe(1);
      expect(await matchMaker.query({ name: RPS_ROOM_NAME })).toHaveLength(0);
    });

    it('opens exactly one room per game, and refuses a second session for a held seat', async () => {
      const { game } = await twoPlayers();
      const second = await seat(game.gameId, game.challengee, { join: false });
      await expect(second.join()).rejects.toThrow();
      expect(await matchMaker.query({ name: RPS_ROOM_NAME })).toHaveLength(1);
    });

    it('refuses a second session for a seat while the room still has space', async () => {
      // The opponent has not arrived, so the room is not full and not locked:
      // only the seat rule stops the same player filling both places.
      const game = api.createGame();
      await seat(game.gameId, game.challenger);
      const secondTab = await seat(game.gameId, game.challenger, { join: false });
      await expect(secondTab.join()).rejects.toThrow();

      // …and the real opponent can still get in.
      const opponent = await seat(game.gameId, game.challengee);
      expect(opponent.room?.sessionId).toBeDefined();
    });

    it('a refused second session leaves the holder connected — it never held the seat (P75)', async () => {
      const game = api.createGame();
      const holder = await seat(game.gameId, game.challenger);
      const relaunched = await seat(game.gameId, game.challenger, { join: false });
      await expect(relaunched.join()).rejects.toThrow();

      // The refused client's drop runs after the refusal; give its patch time to land.
      const opponent = await seat(game.gameId, game.challengee);
      expect(opponent.room?.sessionId).toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((holder.state['challenger'] as { connected?: boolean } | undefined)?.connected).toBe(
        true,
      );
    });

    it('refuses a game the API does not know', async () => {
      const game = api.createGame();
      api.games.delete(game.gameId);
      const ghost = await seat(game.gameId, game.challenger, { join: false });
      await expect(ghost.join()).rejects.toThrow();
    });
  });

  describe('the HTTP surface', () => {
    const http = () => gameServerUrl.replace('ws://', 'http://');

    it('reflects only an allowed Origin — never *', async () => {
      const allowed = await fetch(`${http()}/matchmake/joinOrCreate/rps`, {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:3000' },
      });
      expect(allowed.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');

      const foreign = await fetch(`${http()}/matchmake/joinOrCreate/rps`, {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example' },
      });
      expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    });

    it('closes every matchmaking method but joinOrCreate and reconnect', async () => {
      const game = api.createGame();
      const token = await api.mintRoomToken(game.challenger, game.gameId);
      for (const method of ['create', 'join', 'joinById']) {
        const response = await fetch(`${http()}/matchmake/${method}/rps`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ gameId: game.gameId }),
        });
        expect(response.ok, method).toBe(false);
      }
      expect(await matchMaker.query({ name: RPS_ROOM_NAME })).toHaveLength(0);
    });

    it('answers the health probes', async () => {
      expect((await fetch(`${http()}/health/live`)).status).toBe(200);
      expect((await fetch(`${http()}/health/ready`)).status).toBe(200);
    });

    it('refuses a body larger than a matchmaking request needs', async () => {
      const response = await fetch(`${http()}/matchmake/joinOrCreate/rps`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameId: 'x', padding: 'x'.repeat(MAX_REQUEST_BODY_BYTES) }),
      });
      expect(response.status).toBe(413);
    });

    it('refuses a WebSocket upgrade from a foreign page', async () => {
      const { WebSocket } = await import('ws');
      const status = await new Promise<number>((resolve) => {
        const socket = new WebSocket(`${gameServerUrl}/anything`, {
          headers: { origin: 'https://evil.example' },
        });
        socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
        socket.on('open', () => resolve(101));
        socket.on('error', () => undefined);
      });
      expect(status).toBe(403);
    });

    // P75: React Native on Android sends the socket's own origin by default;
    // P59 assumed a native client sends none, and every phone got a 403.
    it('admits the socket’s own origin, which is what React Native on Android sends', async () => {
      const { WebSocket } = await import('ws');
      const own = new URL(gameServerUrl);
      const status = await new Promise<number>((resolve) => {
        const socket = new WebSocket(`${gameServerUrl}/anything`, {
          headers: { origin: `http://${own.host}` },
        });
        socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
        socket.on('open', () => {
          socket.close();
          resolve(101);
        });
        socket.on('error', () => undefined);
      });
      expect(status).not.toBe(403);
    });
  });
});
