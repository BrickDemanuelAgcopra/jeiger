/**
 * The room's only way to learn anything: `api-core`'s internal game routes
 * (P58's `GameInternalController`, P59's `/state`).
 *
 * | method | route |
 * |---|---|
 * | `resolveSeat` | `POST /api/v1/internal/game/rooms/:gameId/join` |
 * | `start` | `POST /api/v1/internal/game/rooms/:gameId/start` |
 * | `state` | `GET  /api/v1/internal/game/rooms/:gameId/state` |
 * | `heartbeat` | `POST /api/v1/internal/game/heartbeat` |
 *
 * There is deliberately no `commit` and no `reveal` here. A player moves on
 * their own authenticated routes (ADR-066 §7), so nothing this process holds
 * can move for them — the property that survives a compromised game server.
 *
 * Every response is **parsed**, not cast: the API and the room ship
 * separately, and a shape the room does not understand should fail loudly in a
 * log line rather than quietly render a wrong score.
 */

import { z } from 'zod';
import {
  GAME_SERVICE_TOKEN_HEADER,
  RpsGameStateSchema,
  RpsRoomCosmeticsSchema,
  RpsRoomViewSchema,
  RpsSeatSchema,
  type RpsRoomCosmetics,
  type RpsRoomView,
  type RpsSeat,
} from '@jeiger/contracts';

export interface SeatResolution {
  readonly userId: string;
  readonly gameId: string;
  readonly seat: RpsSeat;
}

export interface GameApi {
  /** `undefined` when the API does not recognise the token as a seat in this game. */
  resolveSeat(gameId: string, token: string): Promise<SeatResolution | undefined>;
  /** Open the first window. Idempotent on the API side. */
  start(gameId: string): Promise<void>;
  /** `undefined` for a game that does not exist. */
  state(gameId: string): Promise<RpsRoomView | undefined>;
  /**
   * P102a: each seat's equipped cosmetics, read at join. `undefined` for a
   * game that does not exist **or an API from before P102a** (both 404): the
   * room draws the defaults.
   */
  cosmetics(gameId: string): Promise<RpsRoomCosmetics | undefined>;
  heartbeat(): Promise<void>;
}

/** The API could not be asked, or answered something the room cannot use. */
export class GameApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GameApiError';
  }
}

const SeatResolutionSchema = z.object({
  userId: z.string().min(1),
  gameId: z.string().min(1),
  seat: RpsSeatSchema,
  state: RpsGameStateSchema,
  bestOf: z.int().positive(),
  currentCycle: z.int().nonnegative(),
});

/** Long enough for a loaded API, short enough that a seat reservation (15 s) survives one retry. */
const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * How many internal calls one game server makes at once.
 *
 * Found by the 1,000-room load run (`load/RESULTS.md`): when a cycle closes
 * in every room at the same moment, every room re-reads at the same moment,
 * and an unbounded client opened ~2,000 connections at once and had a third of
 * them refused. A bound turns that spike into a short queue — and the API is a
 * shared service that the game server has no business stampeding.
 */
const DEFAULT_MAX_CONCURRENT = 32;

/** A counting semaphore: `run` waits for a slot, then releases it however the work ends. */
class Limiter {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active += 1;
    }
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      // Hand the slot straight to the next waiter, or give it back.
      if (next === undefined) this.active -= 1;
      else next();
    }
  }
}

export class HttpGameApi implements GameApi {
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly serviceToken: string;
  private readonly limiter: Limiter;

  constructor(options: {
    readonly baseUrl: string;
    readonly serviceToken: string;
    readonly timeoutMs?: number;
    readonly maxConcurrent?: number;
    readonly fetch?: typeof fetch;
  }) {
    if (options.serviceToken.length === 0) {
      // P58's guard refuses every call without it; failing here says why.
      throw new Error('HttpGameApi needs GAME_SERVICE_TOKEN');
    }
    this.base = `${options.baseUrl.replace(/\/+$/u, '')}/api/v1/internal/game`;
    this.serviceToken = options.serviceToken;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.limiter = new Limiter(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
  }

  async resolveSeat(gameId: string, token: string): Promise<SeatResolution | undefined> {
    const answer = await this.call('POST', `/rooms/${encodeURIComponent(gameId)}/join`, { token });
    // P58 answers 404 for every refusal — no such game, not a seat, bad token —
    // and 400 for a token too short to be one. Neither is a seat.
    if (answer.status === 404 || answer.status === 400) return undefined;
    const body = SeatResolutionSchema.safeParse(bodyOf(answer));
    if (!body.success) throw new GameApiError('join: unexpected response shape', answer.status);
    return { userId: body.data.userId, gameId: body.data.gameId, seat: body.data.seat };
  }

  async start(gameId: string): Promise<void> {
    bodyOf(await this.call('POST', `/rooms/${encodeURIComponent(gameId)}/start`));
  }

  async state(gameId: string): Promise<RpsRoomView | undefined> {
    const answer = await this.call('GET', `/rooms/${encodeURIComponent(gameId)}/state`);
    if (answer.status === 404) return undefined;
    const body = RpsRoomViewSchema.safeParse(bodyOf(answer));
    if (!body.success) throw new GameApiError('state: unexpected response shape', answer.status);
    return body.data;
  }

  async cosmetics(gameId: string): Promise<RpsRoomCosmetics | undefined> {
    const answer = await this.call('GET', `/rooms/${encodeURIComponent(gameId)}/cosmetics`);
    if (answer.status === 404) return undefined;
    const body = RpsRoomCosmeticsSchema.safeParse(bodyOf(answer));
    if (!body.success)
      throw new GameApiError('cosmetics: unexpected response shape', answer.status);
    return body.data;
  }

  async heartbeat(): Promise<void> {
    const answer = await this.call('POST', '/heartbeat');
    if (answer.status < 200 || answer.status > 299) {
      throw new GameApiError(`heartbeat: ${String(answer.status)}`, answer.status);
    }
  }

  /**
   * One exchange, start to finish, inside a limiter slot — the body is read
   * before the slot is released, because an unread body is still an open
   * connection.
   */
  private call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer> {
    return this.limiter.run(async () => {
      try {
        const response = await this.fetchImpl(`${this.base}${path}`, {
          method,
          headers: {
            [GAME_SERVICE_TOKEN_HEADER]: this.serviceToken,
            accept: 'application/json',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        return { status: response.status, text: await response.text() };
      } catch (error) {
        // undici reports every network failure as "fetch failed" and puts what
        // actually happened (ECONNREFUSED, a timeout) on `cause`. The code is
        // what an operator needs; it carries nothing that was sent.
        const cause =
          error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
        const code = typeof cause?.code === 'string' ? ` (${cause.code})` : '';
        throw new GameApiError(
          `${method} ${path}: ${error instanceof Error ? error.message : String(error)}${code}`,
        );
      }
    });
  }
}

interface Answer {
  readonly status: number;
  readonly text: string;
}

/** The JSON body of a successful answer; a 404 is handled by the caller before this. */
function bodyOf(answer: Answer): unknown {
  if (answer.status < 200 || answer.status > 299) {
    // Never echo the body: an API error envelope may quote what was sent.
    throw new GameApiError(`api answered ${String(answer.status)}`, answer.status);
  }
  if (answer.text === '') return undefined;
  try {
    return JSON.parse(answer.text) as unknown;
  } catch {
    throw new GameApiError('api answered a body that is not JSON', answer.status);
  }
}
