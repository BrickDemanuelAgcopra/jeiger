/**
 * The game server while its matchmaker cannot start — Redis down at boot
 * (P59, ADR-067; CLAUDE.md "boot never depends on a store being reachable").
 *
 * Found by running the image with no Redis: `Server.listen()` binds nothing
 * until the matchmaker is ready, so the liveness probe failed and the pod would
 * have restarted in a loop. `startGameServer` listens first; this proves it, and
 * that the body limit is already in force during the outage.
 *
 * Its own file, because the matchmaker is module state: this server must never
 * become ready, and the room suite's must.
 */

import type { AddressInfo } from 'node:net';

import { LocalDriver, LocalPresence } from '@colyseus/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createLogger } from '../../src/logger.js';
import {
  MAX_REQUEST_BODY_BYTES,
  startGameServer,
  type StartedGameServer,
} from '../../src/server.js';

/** A driver whose boot never finishes — the matchmaker waiting on Redis. */
class UnreachableDriver extends LocalDriver {
  boot(): Promise<void> {
    return new Promise<void>(() => undefined);
  }
}

let started: StartedGameServer;
let base: string;

beforeAll(async () => {
  started = await startGameServer(
    {
      api: {
        resolveSeat: async () => undefined,
        start: async () => undefined,
        state: async () => undefined,
        cosmetics: async () => undefined,
        heartbeat: async () => undefined,
      },
      verifier: { verify: async () => ({ userId: 'u', gameId: 'g' }) },
      metrics: {
        roomOpened: () => undefined,
        roomClosed: () => undefined,
        reconnect: () => undefined,
        forfeit: () => undefined,
        resolutionLatency: () => undefined,
        apiError: () => undefined,
        heartbeatFailed: () => undefined,
      },
      logger: createLogger('fatal'),
      reconnectSeconds: 300,
      pollMs: 60_000,
      allowedOrigins: [],
      presence: new LocalPresence(),
      driver: new UnreachableDriver(),
      ready: async () => true,
    },
    { port: 0, host: '127.0.0.1' },
  );
  base = `http://127.0.0.1:${String((started.http.address() as AddressInfo).port)}`;
});

afterAll(() => {
  started.http.closeAllConnections();
  started.http.close();
});

describe('booting while the matchmaker cannot start', () => {
  it('is live, and not ready', async () => {
    // Give serverless() every chance to get as far as it can.
    const outcome = await Promise.race([
      started.accepting.then(() => 'accepting' as const),
      new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 200)),
    ]);
    expect(outcome).toBe('waiting');

    expect((await fetch(`${base}/health/live`)).status).toBe(200);
    expect((await fetch(`${base}/health/ready`)).status).toBe(503);
  });

  it('already refuses an oversized body', async () => {
    const response = await fetch(`${base}/matchmake/joinOrCreate/rps`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1),
    });
    expect(response.status).toBe(413);
  });
});
