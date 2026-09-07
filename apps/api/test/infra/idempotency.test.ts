/**
 * `Idempotency-Key` handling.
 *
 * The failure this protects against is a client whose connection dropped after
 * the server charged a card: it cannot tell success from failure, so it
 * retries. The tests below are the four outcomes that retry can have — replay,
 * conflict-on-different-request, conflict-while-in-flight, and a clean rerun
 * after a failure — plus the fingerprint rules that decide between them.
 */

import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { IdempotencyConflictException } from '../../src/common/exceptions/idempotency-conflict.exception.js';
import { ValidationFailedException } from '../../src/common/exceptions/validation-failed.exception.js';
import { REQUIRES_IDEMPOTENCY_KEY } from '../../src/infra/idempotency/idempotency.decorator.js';
import {
  IDEMPOTENCY_HEADER,
  IDEMPOTENT_REPLAY_HEADER,
  IdempotencyInterceptor,
} from '../../src/infra/idempotency/idempotency.interceptor.js';
import {
  IDEMPOTENCY_TTL_SECONDS,
  idempotencyRedisKey,
  requestFingerprint,
  stableStringify,
} from '../../src/infra/idempotency/idempotency.record.js';
import type { RedisKeyValue } from '../../src/infra/redis/redis.types.js';

/** A `SET NX EX` / `GET` / `DEL` store, which is all the interceptor uses. */
class FakeKeyValue implements RedisKeyValue {
  readonly store = new Map<string, string>();
  readonly ttls = new Map<string, number>();

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.store.get(key) ?? null);
  }

  set(
    key: string,
    value: string,
    _secondsToken: 'EX',
    seconds: number,
    nx?: 'NX',
  ): Promise<'OK' | null> {
    if (nx === 'NX' && this.store.has(key)) return Promise.resolve(null);
    this.store.set(key, value);
    this.ttls.set(key, seconds);
    return Promise.resolve('OK');
  }

  del(key: string): Promise<number> {
    return Promise.resolve(this.store.delete(key) ? 1 : 0);
  }
}

interface Options {
  method?: string;
  url?: string;
  body?: unknown;
  key?: string;
  required?: boolean;
  user?: { sub: string };
  statusCode?: number;
}

/**
 * Stand-ins for the handler and controller `Reflector` would read metadata
 * from. The reflector is faked, so only their identity matters.
 */
function stubHandler(): void {}

class StubController {
  handle(): void {}
}

function contextFor(options: Options = {}) {
  const headers: Record<string, string> = {};
  if (options.key !== undefined) headers[IDEMPOTENCY_HEADER] = options.key;

  const response = {
    statusCode: options.statusCode ?? 201,
    status: vi.fn(function status(this: unknown, code: number) {
      response.statusCode = code;
      return response;
    }),
    setHeader: vi.fn(),
  };

  const request = {
    method: options.method ?? 'POST',
    originalUrl: options.url ?? '/api/v1/payments',
    headers,
    body: options.body ?? { amount: 1_000 },
    ...(options.user ? { user: options.user } : {}),
  };

  const context = {
    getType: () => 'http',
    getHandler: () => stubHandler,
    getClass: () => StubController,
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ExecutionContext;

  return { context, request, response };
}

function handlerReturning(value: unknown): CallHandler {
  return { handle: vi.fn().mockReturnValue(of(value)) };
}

function handlerThrowing(error: Error): CallHandler {
  return { handle: vi.fn().mockReturnValue(throwError(() => error)) };
}

function interceptorWith(redis: RedisKeyValue, required = false): IdempotencyInterceptor {
  const reflector = { getAllAndOverride: () => required } as unknown as Reflector;
  return new IdempotencyInterceptor(redis, reflector);
}

describe('stableStringify', () => {
  it('is insensitive to key order, so a reordered client payload is still the same request', () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
  });

  it('is sensitive to values, nesting and array order', () => {
    expect(stableStringify({ a: 1 })).not.toBe(stableStringify({ a: 2 }));
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
    expect(stableStringify({ a: { b: 1 } })).toBe(stableStringify({ a: { b: 1 } }));
  });

  it('handles the primitives a JSON body can contain', () => {
    expect(stableStringify(null)).toBe('null');
    expect(stableStringify(undefined)).toBe('null');
    expect(stableStringify('x')).toBe('"x"');
  });
});

describe('requestFingerprint', () => {
  it('changes with the method, the path or the body', () => {
    const base = requestFingerprint('POST', '/api/v1/payments', { amount: 100 });

    expect(requestFingerprint('PUT', '/api/v1/payments', { amount: 100 })).not.toBe(base);
    expect(requestFingerprint('POST', '/api/v1/refunds', { amount: 100 })).not.toBe(base);
    expect(requestFingerprint('POST', '/api/v1/payments', { amount: 200 })).not.toBe(base);
  });

  it('is stable for the same request', () => {
    expect(requestFingerprint('post', '/x', { a: 1, b: 2 })).toBe(
      requestFingerprint('POST', '/x', { b: 2, a: 1 }),
    );
  });
});

describe('idempotencyRedisKey', () => {
  it('scopes the key to the caller, so two clients cannot collide', () => {
    expect(idempotencyRedisKey('user-1', 'retry-1')).not.toBe(
      idempotencyRedisKey('user-2', 'retry-1'),
    );
  });
});

describe('IdempotencyInterceptor', () => {
  it('ignores a GET, key or no key', async () => {
    const redis = new FakeKeyValue();
    const { context } = contextFor({ method: 'GET', key: 'retry-0001' });

    await firstValueFrom(interceptorWith(redis).intercept(context, handlerReturning({ ok: true })));

    expect(redis.store.size).toBe(0);
  });

  it('lets a mutating request through untouched when it carries no key', async () => {
    const redis = new FakeKeyValue();
    const { context } = contextFor({});

    await expect(
      firstValueFrom(interceptorWith(redis).intercept(context, handlerReturning({ ok: true }))),
    ).resolves.toEqual({ ok: true });
    expect(redis.store.size).toBe(0);
  });

  it('rejects a missing key on an endpoint that requires one', () => {
    // CLAUDE.md: idempotency keys are required on payment and invitation endpoints.
    const { context } = contextFor({});

    expect(() =>
      interceptorWith(new FakeKeyValue(), true).intercept(context, handlerReturning({})),
    ).toThrow(ValidationFailedException);
  });

  it('rejects a key that is too short or has an unusable shape', () => {
    for (const key of ['short', 'has spaces in it', '../../etc/passwd']) {
      const { context } = contextFor({ key });

      expect(() =>
        interceptorWith(new FakeKeyValue()).intercept(context, handlerReturning({})),
      ).toThrow(ValidationFailedException);
    }
  });

  it('runs the handler and stores the response with a 24-hour TTL', async () => {
    const redis = new FakeKeyValue();
    const { context } = contextFor({ key: 'retry-0001' });

    await firstValueFrom(
      interceptorWith(redis).intercept(context, handlerReturning({ paymentId: 'p1' })),
    );

    const redisKey = idempotencyRedisKey('anon', 'retry-0001');
    expect(redis.ttls.get(redisKey)).toBe(IDEMPOTENCY_TTL_SECONDS);
    expect(JSON.parse(redis.store.get(redisKey) ?? '{}')).toMatchObject({
      state: 'completed',
      status: 201,
    });
  });

  it('replays the stored response without running the handler again', async () => {
    const redis = new FakeKeyValue();
    const interceptor = interceptorWith(redis);

    const first = contextFor({ key: 'retry-0001' });
    await firstValueFrom(
      interceptor.intercept(first.context, handlerReturning({ paymentId: 'p1' })),
    );

    const second = contextFor({ key: 'retry-0001' });
    const handler = handlerReturning({ paymentId: 'p2' });
    const body = await firstValueFrom(interceptor.intercept(second.context, handler));

    expect(body).toEqual({ paymentId: 'p1' });
    expect(handler.handle).not.toHaveBeenCalled();
    expect(second.response.setHeader).toHaveBeenCalledWith(IDEMPOTENT_REPLAY_HEADER, 'true');
    expect(second.response.status).toHaveBeenCalledWith(201);
  });

  it('rejects the same key used for a different request', async () => {
    // Answering with the first response would silently discard the second.
    const redis = new FakeKeyValue();
    const interceptor = interceptorWith(redis);

    const first = contextFor({ key: 'retry-0001', body: { amount: 100 } });
    await firstValueFrom(interceptor.intercept(first.context, handlerReturning({ ok: true })));

    const second = contextFor({ key: 'retry-0001', body: { amount: 999_999 } });

    await expect(
      firstValueFrom(interceptor.intercept(second.context, handlerReturning({ ok: true }))),
    ).rejects.toThrow(IdempotencyConflictException);
  });

  it('rejects a retry that arrives while the first attempt is still running', async () => {
    const redis = new FakeKeyValue();
    const interceptor = interceptorWith(redis);
    const { context } = contextFor({ key: 'retry-0001' });

    // Reserve without ever completing, which is the state of a request that is
    // still in flight.
    await redis.set(
      idempotencyRedisKey('anon', 'retry-0001'),
      JSON.stringify({
        state: 'in_progress',
        fingerprint: requestFingerprint('POST', '/api/v1/payments', { amount: 1_000 }),
      }),
      'EX',
      IDEMPOTENCY_TTL_SECONDS,
      'NX',
    );

    await expect(
      firstValueFrom(interceptor.intercept(context, handlerReturning({}))),
    ).rejects.toThrow(/still in progress/u);
  });

  it('releases the key when the handler fails, so a retry is not stuck for a day', async () => {
    const redis = new FakeKeyValue();
    const interceptor = interceptorWith(redis);
    const { context } = contextFor({ key: 'retry-0001' });

    await expect(
      firstValueFrom(interceptor.intercept(context, handlerThrowing(new Error('gateway down')))),
    ).rejects.toThrow('gateway down');

    // A cached 500 would make a transient fault permanent for 24 hours.
    expect(redis.store.size).toBe(0);
  });

  it('lets the retry after a failure run for real', async () => {
    const redis = new FakeKeyValue();
    const interceptor = interceptorWith(redis);

    await expect(
      firstValueFrom(
        interceptor.intercept(
          contextFor({ key: 'retry-0001' }).context,
          handlerThrowing(new Error('gateway down')),
        ),
      ),
    ).rejects.toThrow();

    const handler = handlerReturning({ paymentId: 'p1' });
    await expect(
      firstValueFrom(interceptor.intercept(contextFor({ key: 'retry-0001' }).context, handler)),
    ).resolves.toEqual({ paymentId: 'p1' });
    expect(handler.handle).toHaveBeenCalledOnce();
  });

  it('scopes the record to the authenticated caller', async () => {
    const redis = new FakeKeyValue();
    const interceptor = interceptorWith(redis);

    await firstValueFrom(
      interceptor.intercept(
        contextFor({ key: 'retry-0001', user: { sub: 'user-1' } }).context,
        handlerReturning({ ok: 1 }),
      ),
    );
    // The same key from a different user is a different request, not a replay.
    const handler = handlerReturning({ ok: 2 });
    await expect(
      firstValueFrom(
        interceptor.intercept(
          contextFor({ key: 'retry-0001', user: { sub: 'user-2' } }).context,
          handler,
        ),
      ),
    ).resolves.toEqual({ ok: 2 });
    expect(handler.handle).toHaveBeenCalledOnce();
  });

  it('runs the handler when a stored record is unreadable rather than failing the request', async () => {
    const redis = new FakeKeyValue();
    const interceptor = interceptorWith(redis);
    redis.store.set(idempotencyRedisKey('anon', 'retry-0001'), 'not json');

    const handler = handlerReturning({ ok: true });

    await expect(
      firstValueFrom(interceptor.intercept(contextFor({ key: 'retry-0001' }).context, handler)),
    ).resolves.toEqual({ ok: true });
    expect(handler.handle).toHaveBeenCalledOnce();
  });
});

describe('@RequiresIdempotencyKey', () => {
  it('uses a namespaced metadata key', () => {
    expect(REQUIRES_IDEMPOTENCY_KEY).toBe('jeiger:requires-idempotency-key');
  });
});
