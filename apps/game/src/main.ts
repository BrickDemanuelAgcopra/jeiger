/**
 * `colyseus` entry point (PDD §16) — the process `infra/docker/colyseus.Dockerfile`
 * runs (P59 · TASK-059, ADR-067).
 *
 * Boot order, and what each failure means:
 *
 * 1. **Environment** — `gameEnvSchema`; a missing value is a deployment that can
 *    never work, so the process exits naming it.
 * 2. **Telemetry** — before any instrument exists (see `telemetry/otel.ts`).
 * 3. **The public key** — also a boot-time dependency: without it no room token
 *    can ever be verified.
 * 4. **Listen** — at once, before Redis is known to answer (see `server.ts`):
 *    `/health/live` works from here on, and `/health/ready` stays 503 until the
 *    matchmaker accepts, the API has taken a heartbeat, and Redis answers.
 * 5. **Heartbeat**, then wait for the matchmaker.
 *
 * SIGTERM goes through Colyseus' graceful shutdown: the process stops accepting
 * joins, disconnects its rooms, and exits. Players reconnect through the
 * ingress to a pod that rebuilds the room from the API — nothing is lost,
 * because nothing here was ever the truth.
 */

import { RedisDriver } from '@colyseus/redis-driver';
import { RedisPresence } from '@colyseus/redis-presence';
import { gameEnvSchema, parseEnv } from '@jeiger/config';

import { HttpGameApi } from './api/game-api.client.js';
import { Heartbeat } from './api/heartbeat.js';
import { RoomTokenVerifier } from './auth/room-token-verifier.js';
import { createLogger, messageOf } from './logger.js';
import { redisOptionsFrom } from './redis-options.js';
import { startGameServer } from './server.js';
import { createGameMetrics } from './telemetry/metrics.js';
import { startTelemetry } from './telemetry/otel.js';

const env = parseEnv(gameEnvSchema);
const logger = createLogger(env.LOG_LEVEL);
const telemetry = startTelemetry(env);
const metrics = createGameMetrics();

const verifier = await RoomTokenVerifier.fromFiles({
  issuer: env.JWT_ISSUER,
  publicKeyPath: env.JWT_ED25519_PUBLIC_KEY_PATH,
  previousPublicKeyPath: env.JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH,
});

const api = new HttpGameApi({
  baseUrl: env.API_INTERNAL_URL,
  serviceToken: env.GAME_SERVICE_TOKEN,
});

const heartbeat = new Heartbeat(api, {
  intervalMs: env.GAME_HEARTBEAT_SECONDS * 1000,
  logger,
  metrics,
});

const redis = redisOptionsFrom(env.REDIS_URL);
const presence = new RedisPresence(redis);
const driver = new RedisDriver(redis);

const { server, accepting } = await startGameServer(
  {
    api,
    verifier,
    metrics,
    logger,
    reconnectSeconds: env.COLYSEUS_RECONNECT_SECONDS,
    pollMs: env.GAME_STATE_POLL_SECONDS * 1000,
    allowedOrigins: env.CORS_ALLOWED_ORIGINS,
    presence,
    driver,
    ready: async () => {
      if (!heartbeat.healthy()) return false;
      // Any answer from Redis will do; `exists` on a key nobody writes is the cheapest.
      await presence.exists('jeiger:colyseus:ready-probe');
      return true;
    },
  },
  { port: env.PORT, host: '0.0.0.0' },
);

server.onShutdown(async () => {
  heartbeat.stop();
  await telemetry
    .shutdown()
    .catch((error: unknown) => logger.warn('telemetry did not flush', { error: messageOf(error) }));
  logger.info('colyseus stopped');
});

heartbeat.start();
logger.info('colyseus listening', { port: env.PORT });
await accepting;
logger.info('colyseus accepting matches');
