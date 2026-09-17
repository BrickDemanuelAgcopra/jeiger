/**
 * `HttpGameApi` — the room's only door into the API (P59).
 */

import { GAME_SERVICE_TOKEN_HEADER, type RpsRoomView } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { GameApiError, HttpGameApi } from '../src/api/game-api.client.js';
import { Heartbeat } from '../src/api/heartbeat.js';
import { createLogger } from '../src/logger.js';

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const USER = '9a333333-0000-4000-8000-000000000001';

const VIEW: RpsRoomView = {
  gameId: GAME,
  eventId: '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10',
  state: 'Created',
  bestOf: 3,
  score: { challenger: 0, challengee: 0 },
  openCycle: null,
  cycles: [],
  winner: null,
  forfeitedBy: null,
  fallbackReason: null,
  decidedAt: null,
};

function api(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
    respond(String(url), init ?? {}),
  );
  return {
    fetch,
    client: new HttpGameApi({
      baseUrl: 'http://api.internal:3001/',
      serviceToken: 's3cret',
      fetch: fetch as unknown as typeof globalThis.fetch,
    }),
  };
}

describe('HttpGameApi', () => {
  it('calls the internal routes with the service token and nothing that authenticates a person', async () => {
    const { client, fetch } = api(() => Response.json(VIEW));
    await client.state(GAME);

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(`http://api.internal:3001/api/v1/internal/game/rooms/${GAME}/state`);
    const headers = init?.headers as Record<string, string>;
    expect(headers[GAME_SERVICE_TOKEN_HEADER]).toBe('s3cret');
    expect(headers).not.toHaveProperty('authorization');
  });

  it('resolves a seat, and treats 404 and 400 as "not a seat"', async () => {
    const seat = api(() =>
      Response.json({
        userId: USER,
        gameId: GAME,
        seat: 'challengee',
        state: 'Created',
        bestOf: 3,
        currentCycle: 0,
      }),
    );
    await expect(seat.client.resolveSeat(GAME, 'token')).resolves.toEqual({
      userId: USER,
      gameId: GAME,
      seat: 'challengee',
    });
    const body = JSON.parse(String(seat.fetch.mock.calls[0]?.[1]?.body)) as unknown;
    expect(body).toEqual({ token: 'token' });

    const refusals = await Promise.all(
      [404, 400].map((status) =>
        api(() => new Response(null, { status })).client.resolveSeat(GAME, 'token'),
      ),
    );
    expect(refusals).toEqual([undefined, undefined]);
  });

  it('parses rather than casts: a shape it does not know is an error, not a wrong score', async () => {
    const { client } = api(() => Response.json({ ...VIEW, score: { challenger: '2' } }));
    await expect(client.state(GAME)).rejects.toBeInstanceOf(GameApiError);
  });

  it('answers undefined for a game that does not exist', async () => {
    const { client } = api(() => new Response(null, { status: 404 }));
    await expect(client.state(GAME)).resolves.toBeUndefined();
  });

  it('turns a 5xx, a refused connection and a non-JSON body into GameApiError', async () => {
    await expect(
      api(() => new Response('boom', { status: 503 })).client.state(GAME),
    ).rejects.toThrow(/503/u);
    await expect(
      api(() => {
        throw new TypeError('fetch failed');
      }).client.start(GAME),
    ).rejects.toBeInstanceOf(GameApiError);
    await expect(
      api(() => new Response('<html>', { status: 200 })).client.state(GAME),
    ).rejects.toThrow(/not JSON/u);
  });

  it('never quotes a failed response body, which may echo what was sent', async () => {
    const { client } = api(() => new Response('{"token":"leaked"}', { status: 500 }));
    const error = await client.resolveSeat(GAME, 'leaked').catch((caught: unknown) => caught);
    expect(String((error as Error).message)).not.toContain('leaked');
  });

  it('never has more calls open than its bound, however many rooms ask at once', async () => {
    let open = 0;
    let peak = 0;
    const fetch = vi.fn(async () => {
      open += 1;
      peak = Math.max(peak, open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
      return Response.json(VIEW);
    });
    const client = new HttpGameApi({
      baseUrl: 'http://api.internal',
      serviceToken: 's3cret',
      maxConcurrent: 4,
      fetch: fetch as unknown as typeof globalThis.fetch,
    });

    const views = await Promise.all(Array.from({ length: 50 }, () => client.state(GAME)));
    expect(views).toHaveLength(50);
    expect(fetch).toHaveBeenCalledTimes(50);
    expect(peak).toBe(4);
  });

  it('refuses to be built without a service token', () => {
    expect(() => new HttpGameApi({ baseUrl: 'http://x', serviceToken: '' })).toThrow(
      /GAME_SERVICE_TOKEN/u,
    );
  });
});

describe('Heartbeat', () => {
  it('is healthy only while beats are accepted, and counts the failures', async () => {
    let now = 0;
    let fail = false;
    const heartbeatFailed = vi.fn();
    const beat = new Heartbeat(
      {
        heartbeat: async () => {
          if (fail) throw new Error('down');
        },
      },
      {
        intervalMs: 10_000,
        logger: createLogger('fatal'),
        metrics: { heartbeatFailed },
        now: () => now,
      },
    );

    expect(beat.healthy()).toBe(false);
    await beat.beat();
    expect(beat.healthy()).toBe(true);

    fail = true;
    now = 25_000;
    await beat.beat();
    expect(heartbeatFailed).toHaveBeenCalledTimes(1);
    expect(beat.healthy()).toBe(true); // two missed intervals is still a blip

    now = 31_000;
    expect(beat.healthy()).toBe(false);
  });
});
