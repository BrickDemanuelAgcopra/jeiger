/**
 * An in-process stand-in for `api-core`'s game routes, over real HTTP (P59).
 *
 * It exists so the room can be tested — and load-tested — without PostgreSQL,
 * Cassandra and a NestJS boot, **without** testing it against a mock that
 * agrees with it by construction. Every decision here is made by the same pure
 * functions `GameService` calls (`verifyRpsReveal`, `resolveCycle`,
 * `scoreAfter`, `matchWinner`, `nextRpsGameState`), and every response is the
 * wire shape `@jeiger/contracts` defines, so a room that passes against this is
 * a room that speaks P58's contract. What it does not reproduce — row locks,
 * the Cassandra log, the cost-share binding — is what `apps/api`'s own
 * integration suite covers.
 *
 * Routes, as `apps/api` serves them:
 *
 * - `POST /api/v1/internal/game/heartbeat` · `…/rooms/:id/join` · `…/rooms/:id/start`
 *   · `GET …/rooms/:id/state` — service token required, 401 without it;
 * - `POST /api/v1/games/:id/commit` · `…/reveal` — the **player's** routes. The
 *   stand-in for an access token is a `x-test-user` header, which is the one
 *   liberty taken: authenticating a person is identity's job, not the room's.
 *
 * Room tokens are minted with a fresh Ed25519 pair exactly as
 * `RoomTokenService.mint` does, and `publicKey` is what the room verifies with.
 */

import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { generateKeyPair, SignJWT, jwtVerify, type CryptoKey } from 'jose';
import {
  GAME_SERVICE_TOKEN_HEADER,
  matchWinner,
  nextRpsGameState,
  resolveCycle,
  RPS_ROOM_TOKEN_AUDIENCE,
  RPS_ROOM_TOKEN_TYPE,
  RpsCommitHashSchema,
  RpsHandSchema,
  RpsNonceSchema,
  scoreAfter,
  type RpsCycleResolution,
  type RpsGameState,
  type RpsHandKind,
  type RpsRoomCosmetics,
  type RpsRoomView,
  type RpsScore,
  type RpsSeat,
} from '@jeiger/contracts';
import { verifyRpsReveal } from '@jeiger/contracts/crypto';

export const FAKE_ISSUER = 'http://fake-api.test';
export const FAKE_SERVICE_TOKEN = 'fake-service-token-for-tests';

interface Cycle {
  cycleNo: number;
  opensAt: Date;
  closesAt: Date;
  commit: Record<RpsSeat, string | null>;
  pick: Record<RpsSeat, RpsHandKind | null>;
  resolution: RpsCycleResolution | null;
  resolvedAt: Date | null;
  /** P84c's trash-talk line, written by a job after the cycle resolved. */
  banter?: string | null;
}

interface Game {
  id: string;
  eventId: string;
  players: Record<RpsSeat, string>;
  bestOf: number;
  cycleMinutes: number;
  state: RpsGameState;
  score: RpsScore;
  cycles: Cycle[];
  winner: RpsSeat | null;
  forfeitedBy: RpsSeat | null;
  decidedAt: Date | null;
  /** P102a: what `GET …/cosmetics` answers; unset answers 404 (an API from before P102a). */
  cosmetics?: RpsRoomCosmetics;
}

export interface FakeApiCounters {
  join: number;
  start: number;
  state: number;
  cosmetics: number;
  heartbeat: number;
  commit: number;
  reveal: number;
  forgedReveals: number;
}

export class FakeGameApi {
  readonly games = new Map<string, Game>();
  readonly counters: FakeApiCounters = {
    join: 0,
    start: 0,
    state: 0,
    cosmetics: 0,
    heartbeat: 0,
    commit: 0,
    reveal: 0,
    forgedReveals: 0,
  };
  /** When set, every internal route answers 503 — an API outage. */
  unavailable = false;
  /** Added to every internal response, to model a loaded API. */
  latencyMs = 0;

  private server: Server | undefined;
  private privateKey!: CryptoKey;
  publicKey!: CryptoKey;
  baseUrl = '';

  constructor(private readonly now: () => Date = () => new Date()) {}

  async listen(): Promise<this> {
    ({ privateKey: this.privateKey, publicKey: this.publicKey } = await generateKeyPair('EdDSA', {
      crv: 'Ed25519',
    }));
    this.server = createServer((request, response) => {
      this.route(request, response).catch((error: unknown) => {
        response.writeHead(500).end(String(error));
      });
    });
    // A load run opens thousands of short requests; keep-alive keeps that honest.
    this.server.keepAliveTimeout = 30_000;
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${String(port)}`;
    return this;
  }

  async close(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  /**
   * A game as `GameService.create` leaves it.
   *
   * Since P60 that is `InProgress` with cycle 1 open — accepting opens the first
   * window (PRD §12 q341) — so the room joins a game it never has to start.
   * `openedAtAccept: false` is P58's shape, `Created` with no cycle, which the
   * room's `start` still has to handle for a game created before P60.
   */
  createGame(options: { bestOf?: number; cycleMinutes?: number; openedAtAccept?: boolean } = {}): {
    gameId: string;
    challenger: string;
    challengee: string;
  } {
    const game: Game = {
      id: randomUUID(),
      eventId: randomUUID(),
      players: { challenger: randomUUID(), challengee: randomUUID() },
      bestOf: options.bestOf ?? 3,
      cycleMinutes: options.cycleMinutes ?? 30,
      state: 'Created',
      score: { challenger: 0, challengee: 0 },
      cycles: [],
      winner: null,
      forfeitedBy: null,
      decidedAt: null,
    };
    this.games.set(game.id, game);
    if (options.openedAtAccept !== false) {
      game.state = 'InProgress';
      this.openNextCycle(game);
    }
    return { gameId: game.id, ...game.players };
  }

  /** `RoomTokenService.mint`, claim for claim. */
  async mintRoomToken(
    userId: string,
    gameId: string,
    options: { ttlSeconds?: number; typ?: string; audience?: string; key?: CryptoKey } = {},
  ): Promise<string> {
    const issuedAt = Math.floor(this.now().getTime() / 1000);
    return new SignJWT({ gid: gameId, typ: options.typ ?? RPS_ROOM_TOKEN_TYPE })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
      .setSubject(userId)
      .setIssuer(FAKE_ISSUER)
      .setAudience(options.audience ?? RPS_ROOM_TOKEN_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + (options.ttlSeconds ?? 300))
      .setJti(randomUUID())
      .sign(options.key ?? this.privateKey);
  }

  /** The forfeit job firing: `GameService.closeCycle` for a window whose deadline passed. */
  closeCycle(gameId: string): void {
    const game = this.games.get(gameId);
    const open = game === undefined ? undefined : openCycleOf(game);
    if (game === undefined || open === undefined || game.state !== 'InProgress') return;
    this.decideCycle(game, open);
  }

  view(gameId: string): RpsRoomView | undefined {
    const game = this.games.get(gameId);
    if (game === undefined) return undefined;
    const open = openCycleOf(game);
    return {
      gameId: game.id,
      eventId: game.eventId,
      state: game.state,
      bestOf: game.bestOf,
      score: { ...game.score },
      openCycle:
        open === undefined
          ? null
          : {
              cycleNo: open.cycleNo,
              opensAt: open.opensAt.toISOString(),
              closesAt: open.closesAt.toISOString(),
              challenger: {
                committed: open.commit.challenger !== null,
                revealed: open.pick.challenger !== null,
              },
              challengee: {
                committed: open.commit.challengee !== null,
                revealed: open.pick.challengee !== null,
              },
            },
      cycles: game.cycles
        .filter((cycle) => cycle.resolution !== null)
        .map((cycle) => {
          const resolution = cycle.resolution as RpsCycleResolution;
          return {
            cycleNo: cycle.cycleNo,
            challengerPick: cycle.pick.challenger,
            challengeePick: cycle.pick.challengee,
            kind: resolution.kind,
            reason: resolution.reason,
            winner: 'winner' in resolution ? resolution.winner : null,
            resolvedAt: (cycle.resolvedAt as Date).toISOString(),
            banter: cycle.banter ?? null,
          };
        }),
      winner: game.winner,
      forfeitedBy: game.forfeitedBy,
      fallbackReason: null,
      decidedAt: game.decidedAt?.toISOString() ?? null,
    };
  }

  /* ------------------------------------------------------------------ HTTP */

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake');
    const body = request.method === 'POST' ? await readJson(request) : undefined;
    const send = (status: number, payload?: unknown): void => {
      const write = (): void => {
        if (payload === undefined) response.writeHead(status).end();
        else
          response
            .writeHead(status, { 'content-type': 'application/json' })
            .end(JSON.stringify(payload));
      };
      if (this.latencyMs > 0) setTimeout(write, this.latencyMs);
      else write();
    };

    const internal = url.pathname.match(/^\/api\/v1\/internal\/game\/(.+)$/u);
    if (internal !== null) {
      if (request.headers[GAME_SERVICE_TOKEN_HEADER] !== FAKE_SERVICE_TOKEN) return send(401);
      if (this.unavailable) return send(503);
      return this.internalRoute(request.method ?? '', internal[1] ?? '', body, send);
    }

    const player = url.pathname.match(/^\/api\/v1\/games\/([^/]+)\/(commit|reveal)$/u);
    if (player !== null && request.method === 'POST') {
      const userId = request.headers['x-test-user'];
      if (typeof userId !== 'string') return send(401);
      return this.playerRoute(
        player[1] ?? '',
        player[2] as 'commit' | 'reveal',
        userId,
        body,
        send,
      );
    }
    send(404);
  }

  private async internalRoute(
    method: string,
    path: string,
    body: unknown,
    send: (status: number, payload?: unknown) => void,
  ): Promise<void> {
    if (method === 'POST' && path === 'heartbeat') {
      this.counters.heartbeat += 1;
      return send(204);
    }
    const match = path.match(/^rooms\/([^/]+)\/(join|start|state|cosmetics)$/u);
    if (match === null) return send(404);
    const [, gameId = '', action] = match;
    const game = this.games.get(gameId);

    if (action === 'state' && method === 'GET') {
      this.counters.state += 1;
      const view = this.view(gameId);
      return view === undefined ? send(404) : send(200, view);
    }
    if (action === 'cosmetics' && method === 'GET') {
      this.counters.cosmetics += 1;
      return game?.cosmetics === undefined ? send(404) : send(200, game.cosmetics);
    }
    if (action === 'join' && method === 'POST') {
      this.counters.join += 1;
      const token = (body as { token?: unknown } | undefined)?.token;
      if (typeof token !== 'string' || game === undefined) return send(404);
      try {
        const { payload } = await jwtVerify(token, this.publicKey, {
          issuer: FAKE_ISSUER,
          audience: RPS_ROOM_TOKEN_AUDIENCE,
        });
        if (payload['typ'] !== RPS_ROOM_TOKEN_TYPE || payload['gid'] !== gameId) return send(404);
        const seat = seatOf(game, String(payload['sub']));
        if (seat === undefined) return send(404);
        return send(200, {
          userId: payload['sub'],
          gameId,
          seat,
          state: game.state,
          bestOf: game.bestOf,
          currentCycle: openCycleOf(game)?.cycleNo ?? game.cycles.length,
        });
      } catch {
        return send(404);
      }
    }
    if (action === 'start' && method === 'POST') {
      this.counters.start += 1;
      if (game === undefined) return send(404);
      if (nextRpsGameState(game.state, 'start') !== null) {
        game.state = 'InProgress';
        this.openNextCycle(game);
      }
      return send(200, { currentCycle: game.cycles.length });
    }
    send(404);
  }

  /** `GamesController.commit` / `.reveal`, with `GameService`'s refusals and statuses. */
  private playerRoute(
    gameId: string,
    action: 'commit' | 'reveal',
    userId: string,
    body: unknown,
    send: (status: number, payload?: unknown) => void,
  ): void {
    const game = this.games.get(gameId);
    const seat = game === undefined ? undefined : seatOf(game, userId);
    if (game === undefined || seat === undefined) return send(404);
    if (game.state !== 'InProgress') return send(409, { reason: 'not_in_progress' });
    const cycle = openCycleOf(game);
    if (cycle === undefined) return send(409, { reason: 'no_open_cycle' });
    if (cycle.closesAt.getTime() <= this.now().getTime()) {
      return send(409, { reason: 'window_closed' });
    }
    const input = (body ?? {}) as Record<string, unknown>;

    if (action === 'commit') {
      this.counters.commit += 1;
      const commit = RpsCommitHashSchema.safeParse(input['commit']);
      if (!commit.success) return send(400);
      if (cycle.commit[seat] !== null) return send(409, { reason: 'already_committed' });
      cycle.commit[seat] = commit.data;
      return send(200, {
        cycleNo: cycle.cycleNo,
        bothCommitted: cycle.commit.challenger !== null && cycle.commit.challengee !== null,
      });
    }

    this.counters.reveal += 1;
    const pick = RpsHandSchema.safeParse(input['pick']);
    const nonce = RpsNonceSchema.safeParse(input['nonce']);
    if (!pick.success || !nonce.success) return send(400);
    const commit = cycle.commit[seat];
    if (commit === null) return send(409, { reason: 'not_committed' });
    if (cycle.pick[seat] !== null) return send(409, { reason: 'already_revealed' });
    if (!verifyRpsReveal({ commit, pick: pick.data, nonce: nonce.data })) {
      this.counters.forgedReveals += 1;
      return send(409, { reason: 'forged_reveal' });
    }
    cycle.pick[seat] = pick.data;
    const resolved = cycle.pick.challenger !== null && cycle.pick.challengee !== null;
    if (resolved) this.decideCycle(game, cycle);
    return send(200, { cycleNo: cycle.cycleNo, resolved });
  }

  /** `GameService.decideCycle`, minus the lock, the log and the binding. */
  private decideCycle(game: Game, cycle: Cycle): void {
    const doubleNoPicks = game.cycles.filter(
      (row) => row.resolution?.reason === 'double_no_pick',
    ).length;
    const resolution = resolveCycle({
      challenger: cycle.pick.challenger,
      challengee: cycle.pick.challengee,
      policy: 'replay',
      doubleNoPicksSoFar: doubleNoPicks,
    });
    cycle.resolution = resolution;
    cycle.resolvedAt = this.now();

    if (resolution.kind === 'cancel') {
      game.state = 'Cancelled';
      game.decidedAt = this.now();
      return;
    }
    if (resolution.kind === 'match_forfeit') {
      this.decide(game, resolution.winner, true);
      return;
    }
    game.score = scoreAfter(game.score, resolution);
    const winner = matchWinner(game.score, game.bestOf);
    if (winner !== null) {
      this.decide(game, winner, resolution.kind === 'forfeit');
      return;
    }
    this.openNextCycle(game);
  }

  private decide(game: Game, winner: RpsSeat, forfeit: boolean): void {
    game.state = nextRpsGameState(game.state, 'decide') ?? game.state;
    game.winner = winner;
    game.forfeitedBy = forfeit ? (winner === 'challenger' ? 'challengee' : 'challenger') : null;
    game.decidedAt = this.now();
  }

  private openNextCycle(game: Game): void {
    const opensAt = this.now();
    game.cycles.push({
      cycleNo: game.cycles.length + 1,
      opensAt,
      closesAt: new Date(opensAt.getTime() + game.cycleMinutes * 60_000),
      commit: { challenger: null, challengee: null },
      pick: { challenger: null, challengee: null },
      resolution: null,
      resolvedAt: null,
    });
  }
}

function openCycleOf(game: Game): Cycle | undefined {
  const last = game.cycles.at(-1);
  return last !== undefined && last.resolution === null ? last : undefined;
}

function seatOf(game: Game, userId: string): RpsSeat | undefined {
  if (game.players.challenger === userId) return 'challenger';
  if (game.players.challengee === userId) return 'challengee';
  return undefined;
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}
