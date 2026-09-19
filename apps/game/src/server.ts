/**
 * Builds the Colyseus server, with every dependency passed in (P59, ADR-067).
 *
 * `main.ts` wires the real ones — Redis presence and driver, the HTTP API, the
 * key files — and the integration suite wires an in-process API and the local
 * driver. Nothing here reads the environment.
 *
 * ## Three Colyseus defaults this file overrides, and why
 *
 * - **CORS.** Colyseus answers a matchmaking request with the caller's own
 *   `Origin` reflected back and credentials allowed — `*` in all but name, which
 *   CLAUDE.md forbids outright. Only `CORS_ALLOWED_ORIGINS` is reflected; a
 *   native app's matchmake is not a browser request and needs no CORS at all.
 * - **Matchmaking methods.** `create`, `join` and `joinById` are closed, leaving
 *   `joinOrCreate` (by game id) and `reconnect`. PDD §9.2 matchmakes by game
 *   only; a client that could `create` could open a room nobody asked for.
 * - **Where a room is created.** Always on the process that handled the
 *   request. The ingress hashes on `?game=` so both players of a game reach the
 *   same pod (`RPS_ROOM_ROUTING_PARAM`); Colyseus' default of "the process with
 *   fewest rooms" would put the room on a pod neither player's socket reaches.
 *
 * The WebSocket upgrade checks `Origin` against the same list, so a page on
 * another site cannot open a socket with a token it has stolen — **plus the
 * socket's own origin** (`upgradeOriginAllowed`). P59 assumed a native client
 * sends no `Origin`; React Native's Android WebSocket sends
 * `<http|https>://<the socket's own host>` by default (`WebSocketModule
 * .getDefaultOrigin`), so every phone was refused its room with a 403 until
 * the Phase 3 gate's Detox run (P75). A foreign page cannot claim that origin:
 * the browser writes the page's own, and this server serves no pages.
 *
 * ## Listening before Redis answers
 *
 * `Server.listen()` binds the port only after the matchmaker has reached Redis,
 * so with Redis down the process serves nothing — not even `/health/live` — and
 * Kubernetes restarts it in a loop that also drops every open room. That is the
 * failure CLAUDE.md's data-layer rule exists to prevent ("boot never depends on
 * a store being reachable"), found by running the image with Redis absent.
 * `startGameServer` therefore owns the HTTP server: it listens first, then hands
 * the socket to Colyseus through `serverless()`, which binds routes before it
 * waits on the matchmaker. Liveness answers throughout; readiness says 503 until
 * the matchmaker accepts.
 */

import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';

import {
  createEndpoint,
  createRouter,
  defineRoom,
  defineServer,
  matchMaker,
  type MatchMakerDriver,
  type Presence,
  type Server,
} from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { RPS_ROOM_NAME } from '@jeiger/contracts';

import { createRpsRoom, type RpsRoomDependencies } from './rooms/rps-room.js';

export interface GameServerOptions extends RpsRoomDependencies {
  readonly allowedOrigins: readonly string[];
  readonly presence?: Presence;
  readonly driver?: MatchMakerDriver;
  /** Readiness beyond "the matchmaker accepts": the API answered recently, Redis answers. */
  readonly ready: () => Promise<boolean>;
}

/** The only matchmaking methods a client may call. */
export const EXPOSED_MATCHMAKING_METHODS = ['joinOrCreate', 'reconnect'] as const;

/**
 * The largest request body the server reads. A matchmaking body is `{ gameId }`
 * plus Colyseus' own fields; `serverless()` buffers bodies with no limit of its
 * own, so without this a single client could hold the process's memory.
 */
export const MAX_REQUEST_BODY_BYTES = 8 * 1024;

export interface StartedGameServer {
  readonly server: Server;
  readonly http: HttpServer;
  /** Resolves when the matchmaker accepts joins — after Redis has answered. */
  readonly accepting: Promise<void>;
}

export async function startGameServer(
  options: GameServerOptions,
  listen: { readonly port: number; readonly host: string },
): Promise<StartedGameServer> {
  const http = createServer();
  let accepting = false;
  const server = buildGameServer(options, http, () => accepting);

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(listen.port, listen.host, () => {
      http.off('error', reject);
      resolve();
    });
  });

  /*
   * `serverless()` installs its unbounded body pre-reader synchronously, right
   * after binding routes and *before* it waits on the matchmaker — which, during
   * a Redis outage, can be a long time. The guard goes in front of it in that
   * same tick, so no request is ever buffered without the size check.
   */
  const installGuard = (event: string | symbol): void => {
    if (event !== 'request') return;
    http.off('newListener', installGuard);
    queueMicrotask(() => guardRequestBodies(http));
  };
  http.on('newListener', installGuard);

  const ready = (async (): Promise<void> => {
    await server.serverless();
    accepting = true;
  })();
  return { server, http, accepting: ready };
}

/**
 * May a WebSocket upgrade with this `Origin` proceed (P75)?
 *
 * - no `Origin`: a native client that sends none (iOS, a Node client);
 * - an allow-listed web origin (`CORS_ALLOWED_ORIGINS`);
 * - **the socket's own origin**, either scheme, because React Native on Android
 *   sends `http(s)://<host>` of the URL it dials, and TLS may end at the ingress.
 */
export function upgradeOriginAllowed(
  origin: string | null,
  host: string | null,
  allowed: ReadonlySet<string>,
): boolean {
  if (origin === null) return true;
  if (allowed.has(origin)) return true;
  if (host === null || host.length === 0) return false;
  return origin === `http://${host}` || origin === `https://${host}`;
}

export function buildGameServer(
  options: GameServerOptions,
  http: HttpServer,
  isAccepting: () => boolean,
): Server {
  const allowed = new Set(options.allowedOrigins);

  matchMaker.controller.exposedMethods = [...EXPOSED_MATCHMAKING_METHODS];
  /*
   * The defaults are typed as requiring `Access-Control-Allow-Origin`, and the
   * shipped value is `*`. Leaving the key out is the point — an origin that is
   * not on the list gets no CORS header at all — so this one assignment is cast.
   */
  matchMaker.controller.DEFAULT_CORS_HEADERS = {
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  } as unknown as typeof matchMaker.controller.DEFAULT_CORS_HEADERS;
  matchMaker.controller.getCorsHeaders = (headers: Headers): Record<string, string> => {
    const origin = headers.get('origin');
    return origin !== null && allowed.has(origin) ? { 'Access-Control-Allow-Origin': origin } : {};
  };

  const RpsRoom = createRpsRoom(options);

  return defineServer({
    rooms: { [RPS_ROOM_NAME]: defineRoom(RpsRoom).filterBy(['gameId']) },
    routes: createRouter({
      live: createEndpoint('/health/live', { method: 'GET' }, async () =>
        Response.json({ status: 'ok' }),
      ),
      ready: createEndpoint('/health/ready', { method: 'GET' }, async () => {
        const ok = isAccepting() && (await withTimeout(options.ready(), 2_000).catch(() => false));
        return Response.json({ status: ok ? 'ok' : 'unavailable' }, { status: ok ? 200 : 503 });
      }),
    }),
    transport: new WebSocketTransport({
      server: http,
      beforeUpgrade: (request) => {
        const origin = request.headers.get('origin');
        if (!upgradeOriginAllowed(origin, request.headers.get('host'), allowed)) {
          return new Response(null, { status: 403 });
        }
        return undefined;
      },
    }),
    ...(options.presence === undefined ? {} : { presence: options.presence }),
    ...(options.driver === undefined ? {} : { driver: options.driver }),
    selectProcessIdToCreateRoom: async () => matchMaker.processId,
    greet: false,
  });
}

/**
 * Refuse an oversized or unsized body before Colyseus' pre-reader buffers it.
 *
 * Installed after `serverless()`, in front of the one `request` listener it
 * leaves, so it sees every request first.
 */
function guardRequestBodies(http: HttpServer): void {
  const listeners = http.listeners('request') as ((...args: unknown[]) => void)[];
  http.removeAllListeners('request');
  http.on('request', (request: IncomingMessage, response) => {
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const length = Number(request.headers['content-length'] ?? Number.NaN);
      const chunked = request.headers['transfer-encoding'] !== undefined;
      if (chunked || (Number.isFinite(length) && length > MAX_REQUEST_BODY_BYTES)) {
        response.writeHead(413, { connection: 'close' }).end();
        request.destroy();
        return;
      }
    }
    for (const listener of listeners) listener.call(http, request, response);
  });
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
