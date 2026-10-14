/**
 * The throttler's limit holds across api-core instances (TASK-109a2, ASVS
 * 2.2.1).
 *
 * Two Nest applications stand in for two pods: each its own process-level
 * state and its own Redis connection, both on the suite's Redis. A route
 * allowing three a minute is called twice on each. With the package's
 * in-memory storage that is four 200s — the limit multiplied by the replica
 * count, which is what production had; with `ThrottlingModule`'s Redis storage
 * the fourth call, on either app, is a 429 with a `Retry-After`.
 */

import { randomUUID } from 'node:crypto';

import { Controller, Get, Global, type INestApplication, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { REDIS_TOKENS } from '../../src/infra/redis/redis.constants.js';
import { THROTTLE_KEY_PREFIX } from '../../src/security/redis-throttler.storage.js';
import { ThrottlingModule } from '../../src/security/throttling.module.js';

const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6379';

/** A fresh path per run, so a rerun inside the window is not already blocked. */
const PATH = `probe-${randomUUID().slice(0, 8)}`;

@Controller(PATH)
class ProbeController {
  @Get()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  read(): { ok: true } {
    return { ok: true };
  }
}

async function podOn(redis: Redis): Promise<INestApplication> {
  @Global()
  @Module({
    providers: [{ provide: REDIS_TOKENS.cache, useValue: redis }],
    exports: [REDIS_TOKENS.cache],
  })
  class RedisCacheModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [RedisCacheModule, ThrottlingModule],
    controllers: [ProbeController],
    providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  await app.init();
  return app;
}

describe('the throttle limit across pods', () => {
  const connections: Redis[] = [];
  let podA: INestApplication;
  let podB: INestApplication;

  beforeAll(async () => {
    connections.push(new Redis(REDIS_URL), new Redis(REDIS_URL));
    podA = await podOn(connections[0]!);
    podB = await podOn(connections[1]!);
  }, 60_000);

  afterAll(async () => {
    await podA?.close();
    await podB?.close();
    for (const connection of connections) connection.disconnect();
  });

  it('counts both pods against one limit', async () => {
    const statuses: number[] = [];
    for (const pod of [podA, podB, podA]) {
      // oxlint-disable-next-line no-await-in-loop -- the order is the test.
      statuses.push((await request(pod.getHttpServer()).get(`/${PATH}`)).status);
    }
    expect(statuses).toEqual([200, 200, 200]);

    const fourth = await request(podB.getHttpServer()).get(`/${PATH}`);
    expect(fourth.status).toBe(429);
    expect(Number(fourth.headers['retry-after'])).toBeGreaterThan(0);

    // And the other pod is refused too while the block lives.
    expect((await request(podA.getHttpServer()).get(`/${PATH}`)).status).toBe(429);
  });

  it('keeps its counters under its own prefix, each with an expiry', async () => {
    const keys = await connections[0]!.keys(`${THROTTLE_KEY_PREFIX}:*`);
    expect(keys.length).toBeGreaterThanOrEqual(2);
    for (const key of keys) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of keys.
      expect(await connections[0]!.pttl(key), key).toBeGreaterThan(0);
    }
  });
});
