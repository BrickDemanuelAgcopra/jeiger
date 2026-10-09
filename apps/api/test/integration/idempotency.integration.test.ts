/**
 * `Idempotency-Key` end to end: a real HTTP request, a real Redis record.
 *
 * The unit suite drives the interceptor directly with a fake store. What only
 * this can show is that the whole stack cooperates — the interceptor is
 * registered globally, `SET NX` on a real server loses the race it is supposed
 * to lose, the replay carries the original status and body back through the
 * serializer, and a conflict comes out as the `idempotency_conflict` envelope
 * rather than a generic 409.
 */

import { ErrorEnvelopeSchema } from '@jeiger/contracts';
import { Body, Controller, Module, Post, type INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../../src/app.module.js';
import { createApp } from '../../src/bootstrap.js';
import { Public } from '../../src/common/decorators/public.decorator.js';
import { RequiresIdempotencyKey } from '../../src/infra/idempotency/idempotency.decorator.js';
import { IDEMPOTENT_REPLAY_HEADER } from '../../src/infra/idempotency/idempotency.interceptor.js';

import { applyFullSchema } from './support/full-schema.js';

/**
 * A stand-in for the payment endpoints of P26.
 *
 * Every call returns a *different* id, so a replay returning the first one is
 * unambiguous evidence the handler did not run again.
 */
@Controller({ path: 'probe-charge', version: '1' })
class ChargeController {
  @Public()
  @Post()
  @RequiresIdempotencyKey()
  charge(@Body() body: Record<string, unknown>): { chargeId: string; amount: unknown } {
    return { chargeId: randomUUID(), amount: body['amount'] };
  }
}

@Module({ imports: [AppModule], controllers: [ChargeController] })
class ChargeAppModule {}

describe('idempotent replay', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];

  beforeAll(async () => {
    // Every request but the probes reads `feature_flags` since TASK-107a.
    await applyFullSchema();
    app = await createApp(ChargeAppModule);
    server = app.getHttpServer() as Parameters<typeof request>[0];
  }, 300_000);

  afterAll(async () => {
    await app.close();
  });

  it('returns the cached response instead of charging twice', async () => {
    const key = `charge-${randomUUID()}`;

    const first = await request(server)
      .post('/api/v1/probe-charge')
      .set('Idempotency-Key', key)
      .send({ amount: 2_500 });
    const second = await request(server)
      .post('/api/v1/probe-charge')
      .set('Idempotency-Key', key)
      .send({ amount: 2_500 });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers[IDEMPOTENT_REPLAY_HEADER.toLowerCase()]).toBe('true');
    expect(first.headers[IDEMPOTENT_REPLAY_HEADER.toLowerCase()]).toBeUndefined();
  });

  it('rejects the same key used for a different amount', async () => {
    const key = `charge-${randomUUID()}`;

    await request(server)
      .post('/api/v1/probe-charge')
      .set('Idempotency-Key', key)
      .send({ amount: 2_500 });

    const conflicting = await request(server)
      .post('/api/v1/probe-charge')
      .set('Idempotency-Key', key)
      .send({ amount: 999_999 });

    expect(conflicting.status).toBe(409);
    // Distinct from a plain `conflict`: this one means "generate a new key",
    // not "look at the current state and decide".
    expect(ErrorEnvelopeSchema.parse(conflicting.body).code).toBe('idempotency_conflict');
  });

  it('runs a different key as a new request', async () => {
    const body = { amount: 2_500 };

    const first = await request(server)
      .post('/api/v1/probe-charge')
      .set('Idempotency-Key', `charge-${randomUUID()}`)
      .send(body);
    const second = await request(server)
      .post('/api/v1/probe-charge')
      .set('Idempotency-Key', `charge-${randomUUID()}`)
      .send(body);

    expect(second.body.chargeId).not.toBe(first.body.chargeId);
  });

  it('requires the header on an endpoint marked @RequiresIdempotencyKey', async () => {
    const response = await request(server).post('/api/v1/probe-charge').send({ amount: 2_500 });

    expect(response.status).toBe(400);
    const envelope = ErrorEnvelopeSchema.parse(response.body);
    expect(envelope.code).toBe('validation_failed');
    expect(envelope.fieldErrors).toContainEqual(
      expect.objectContaining({ path: 'idempotency-key' }),
    );
  });

  it('rejects a key too short to be a real client-generated token', async () => {
    const response = await request(server)
      .post('/api/v1/probe-charge')
      .set('Idempotency-Key', 'abc')
      .send({ amount: 2_500 });

    expect(response.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(response.body).code).toBe('validation_failed');
  });

  it('charges once however three retries interleave', async () => {
    // The invariant is **one charge**, not one 201.
    //
    // An in-flight loser cannot be answered — the outcome is genuinely not
    // known yet, and guessing either way is worse than telling the client to
    // retry — so it gets 409. But a retry that arrives after the first request
    // has *finished* is replayed the stored response, status and all, which is
    // a second 201 carrying the same `chargeId` and is exactly right.
    //
    // `Promise.all` does not make three requests simultaneous; it makes them
    // concurrent. Asserting "exactly one 201" therefore asserted the machine's
    // scheduling, and on a loaded one it failed — correct behaviour reported as
    // a defect, which is the worse of the two ways a gate can be wrong.
    const key = `charge-${randomUUID()}`;
    const send = () =>
      request(server)
        .post('/api/v1/probe-charge')
        .set('Idempotency-Key', key)
        .send({ amount: 2_500 });

    const responses = await Promise.all([send(), send(), send()]);
    const created = responses.filter((response) => response.status === 201);

    expect(created.length).toBeGreaterThanOrEqual(1);
    // Every success is the same charge: one was performed, the rest replayed.
    const chargeIds = new Set(created.map((response) => response.body.chargeId as string));
    expect(chargeIds.size).toBe(1);

    for (const response of responses.filter((candidate) => candidate.status !== 201)) {
      expect([409]).toContain(response.status);
      expect(ErrorEnvelopeSchema.parse(response.body).code).toBe('idempotency_conflict');
    }
  });
});
