/**
 * A failing readiness probe keeps Terminus's envelope — minus the reasons.
 *
 * Two rules pull in opposite directions here and both have to hold:
 *
 *  - an operator debugging a rolling deploy needs to see *which* store is down,
 *    so the generic `ErrorEnvelope` (which would say only `service_unavailable`)
 *    is not enough;
 *  - `/health/ready` is `@Public()`, so an indicator's failure message — the
 *    driver's, containing things like `connect ECONNREFUSED 10.0.3.14:5432` —
 *    must not be published to anyone who can reach the ingress.
 *
 * The answer is the shape without the messages, and this is where that is
 * asserted.
 */

import {
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
  type ArgumentsHost,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import {
  AllExceptionsFilter,
  healthCheckPayload,
} from '../src/common/filters/all-exceptions.filter.js';

/** What Terminus throws when an indicator reports down. */
const terminusFailure = () =>
  new ServiceUnavailableException({
    status: 'error',
    info: { redis: { status: 'up' } },
    error: {
      postgres: { status: 'down', message: 'connect ECONNREFUSED 10.0.3.14:5432' },
    },
    details: {
      redis: { status: 'up', responseTime: 3 },
      postgres: { status: 'down', message: 'connect ECONNREFUSED 10.0.3.14:5432' },
    },
  });

function hostFor(request: Record<string, unknown> = {}) {
  const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const host = {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
  return { host, response };
}

describe('healthCheckPayload', () => {
  it('recognises the Terminus envelope', () => {
    expect(healthCheckPayload(terminusFailure())).toMatchObject({ status: 'error' });
  });

  it('keeps every indicator and its status', () => {
    const payload = healthCheckPayload(terminusFailure());

    expect(payload?.details).toEqual({
      redis: { status: 'up' },
      postgres: { status: 'down' },
    });
    expect(payload?.error).toEqual({ postgres: { status: 'down' } });
    expect(payload?.info).toEqual({ redis: { status: 'up' } });
  });

  it('strips the failure message and everything else an indicator returned', () => {
    // The reason a store is down is the driver talking, and drivers name hosts
    // and ports. It belongs in the log, not in a public response.
    expect(JSON.stringify(healthCheckPayload(terminusFailure()))).not.toContain('ECONNREFUSED');
    expect(JSON.stringify(healthCheckPayload(terminusFailure()))).not.toContain('10.0.3.14');
    expect(JSON.stringify(healthCheckPayload(terminusFailure()))).not.toContain('responseTime');
  });

  it('defaults an indicator with no readable status to down', () => {
    const exception = new ServiceUnavailableException({
      status: 'error',
      info: {},
      error: { odd: 'not an object' },
      details: { odd: 'not an object' },
    });

    expect(healthCheckPayload(exception)?.details).toEqual({ odd: { status: 'down' } });
  });

  it.each([
    ['a non-exception', new Error('boom')],
    ['a 503 with a string payload', new ServiceUnavailableException('the usual 503')],
    ['a 503 whose payload is not a health result', new ServiceUnavailableException({ a: 1 })],
    ['a 503 missing the indicator maps', new ServiceUnavailableException({ status: 'error' })],
    ['a non-503 exception', new HttpException({ status: 'error' }, HttpStatus.BAD_GATEWAY)],
  ])('does not claim %s', (_label, exception) => {
    // Anything that is not a health result must fall through to the ordinary
    // error mapping, or a 503 from somewhere else would answer in a shape no
    // client parses.
    expect(healthCheckPayload(exception)).toBeUndefined();
  });
});

describe('AllExceptionsFilter with a health result', () => {
  it('answers 503 with the health envelope rather than an ErrorEnvelope', () => {
    const { host, response } = hostFor({ id: 'req-1', url: '/api/v1/health/ready' });

    new AllExceptionsFilter().catch(terminusFailure(), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    const body = response.json.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(Object.keys(body).toSorted()).toEqual(['details', 'error', 'info', 'status']);
    expect(body).not.toHaveProperty('code');
  });

  it('still answers every other 503 with the ErrorEnvelope', () => {
    const { host, response } = hostFor({ id: 'req-2', url: '/api/v1/anything' });

    new AllExceptionsFilter().catch(new ServiceUnavailableException('upstream is down'), host);

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'service_unavailable', requestId: 'req-2' }),
    );
  });

  it('tolerates a request with no id', () => {
    const { host, response } = hostFor({});

    new AllExceptionsFilter().catch(terminusFailure(), host);

    expect(response.json).toHaveBeenCalledOnce();
  });
});
