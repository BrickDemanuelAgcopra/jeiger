/**
 * The per-request half of PDD §17: the module label and the hashed user id.
 *
 * Two things are worth asserting and they are not the obvious one. Not "the
 * counter was incremented" — that is a line of code observing itself — but:
 *
 *  · **the module label comes from Nest's container**, so a controller that
 *    moves between modules is relabelled with nobody editing a list. The test
 *    builds a real `ModulesContainer`-shaped graph and checks the resolution,
 *    including the case that produced `UNKNOWN_MODULE`.
 *  · **a failure is counted as a failure.** On the error path the response has
 *    not been written, so the naive `response.statusCode` reads 200 and every
 *    5xx would be filed under `2xx` — a dashboard that is wrong in exactly the
 *    direction nobody checks.
 *
 * And the span attribute, which is the thing P40 actually fixed:
 * `setTraceUserHash` had existed since P04 with **no call site**, so no trace
 * had ever carried a user. The test asserts the attribute is set, and that the
 * raw id is nowhere on the span.
 */

import { NotFoundException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import type { ModulesContainer } from '@nestjs/core';
import { trace, type Span } from '@opentelemetry/api';
import { firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildModuleIndex,
  moduleLabelOf,
  statusClassOf,
  HttpMetrics,
  UNKNOWN_MODULE,
} from '../../src/telemetry/http-metrics.js';
import { METRICS } from '../../src/telemetry/metrics.constants.js';
import {
  RequestTelemetryInterceptor,
  statusOfError,
} from '../../src/telemetry/request-telemetry.interceptor.js';
import { hashUserId } from '../../src/telemetry/span-attributes.js';
import { FakeMeter } from '../support/fake-meter.js';

/*
 * Stand-ins for real controllers. The index maps a *class*, so what these
 * declare is irrelevant — only their identity is. A no-op method apiece keeps
 * `no-extraneous-class` satisfied without pretending they do something.
 */
class SearchController {
  search(): void {}
}
class MeCanController {
  can(): void {}
}
/** Declared by no module in the fixture: the `UNKNOWN_MODULE` case. */
class OrphanController {
  handle(): void {}
}

/** A `ModulesContainer`-shaped graph: two modules, one controller each. */
function container(): ModulesContainer {
  const modules = new Map<string, unknown>([
    [
      'SearchModule',
      {
        metatype: { name: 'SearchModule' },
        controllers: new Map([['SearchController', { metatype: SearchController }]]),
      },
    ],
    [
      'EntitlementModule',
      {
        metatype: { name: 'EntitlementModule' },
        controllers: new Map([['MeCanController', { metatype: MeCanController }]]),
      },
    ],
  ]);
  return modules as unknown as ModulesContainer;
}

/** A span stub that records what was set on it. */
function stubActiveSpan(): { attributes: Record<string, unknown>; restore: () => void } {
  const attributes: Record<string, unknown> = {};
  const span = {
    setAttribute: (key: string, value: unknown) => {
      attributes[key] = value;
      return span;
    },
  } as unknown as Span;

  const spy = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span);
  return { attributes, restore: () => spy.mockRestore() };
}

interface HarnessOptions {
  readonly controller?: unknown;
  readonly url?: string;
  readonly userId?: string;
  readonly statusCode?: number;
}

function harness(options: HarnessOptions = {}): {
  interceptor: RequestTelemetryInterceptor;
  meter: FakeMeter;
  context: ExecutionContext;
} {
  const meter = new FakeMeter();
  const interceptor = new RequestTelemetryInterceptor(new HttpMetrics(meter as never), container());

  const request = {
    method: 'GET',
    originalUrl: options.url ?? '/api/v1/search',
    url: options.url ?? '/api/v1/search',
    ...(options.userId === undefined ? {} : { user: { id: options.userId } }),
  };
  const response = { statusCode: options.statusCode ?? 200 };

  const context = {
    getType: () => 'http',
    getClass: () => options.controller ?? SearchController,
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ExecutionContext;

  return { interceptor, meter, context };
}

const handlerOf = (value: unknown): CallHandler => ({ handle: () => of(value) });
const failingHandlerOf = (error: unknown): CallHandler => ({
  handle: () => throwError(() => error),
});

describe('moduleLabelOf', () => {
  it('strips the Module suffix', () => {
    expect(moduleLabelOf('IdentityModule')).toBe('identity');
    expect(moduleLabelOf('EntitlementModule')).toBe('entitlement');
  });

  it('kebab-cases a multi-word module', () => {
    expect(moduleLabelOf('DataRightsModule')).toBe('data-rights');
    expect(moduleLabelOf('AiModule')).toBe('ai');
  });

  it('does not produce an empty label', () => {
    expect(moduleLabelOf('Module')).toBe(UNKNOWN_MODULE);
    expect(moduleLabelOf('')).toBe(UNKNOWN_MODULE);
  });
});

describe('statusClassOf', () => {
  it.each([
    [200, '2xx'],
    [204, '2xx'],
    [301, '3xx'],
    [400, '4xx'],
    [403, '4xx'],
    [499, '4xx'],
    [500, '5xx'],
    [503, '5xx'],
  ])('%i is %s', (status, expected) => {
    expect(statusClassOf(status)).toBe(expected);
  });
});

describe('statusOfError', () => {
  it('reads the status off an HttpException', () => {
    expect(statusOfError(new NotFoundException())).toBe(404);
  });

  it('treats anything else as a 500', () => {
    // The point of the default: a `TypeError` escaping a service is exactly the
    // failure an error-rate panel exists to show, and it carries no status.
    expect(statusOfError(new TypeError('undefined is not a function'))).toBe(500);
    expect(statusOfError('a string')).toBe(500);
  });
});

describe('buildModuleIndex', () => {
  it('maps every controller to the module that declares it', () => {
    const index = buildModuleIndex(container());
    expect(index.get(SearchController)).toBe('search');
    expect(index.get(MeCanController)).toBe('entitlement');
  });

  it('knows nothing about a controller no module declares', () => {
    expect(buildModuleIndex(container()).get(OrphanController)).toBeUndefined();
  });
});

describe('RequestTelemetryInterceptor', () => {
  let span: ReturnType<typeof stubActiveSpan>;

  beforeEach(() => {
    span = stubActiveSpan();
  });
  afterEach(() => {
    span.restore();
  });

  it('counts a successful request against the module that served it', async () => {
    const { interceptor, meter, context } = harness({ statusCode: 201 });

    await firstValueFrom(interceptor.intercept(context, handlerOf('ok')));

    expect(meter.added).toEqual([
      {
        name: METRICS.httpRequests.name,
        value: 1,
        attributes: { module: 'search', method: 'GET', status_class: '2xx' },
      },
    ]);
  });

  it('counts a thrown HttpException under its own status, not the unwritten 200', async () => {
    const { interceptor, meter, context } = harness();

    await expect(
      firstValueFrom(interceptor.intercept(context, failingHandlerOf(new NotFoundException()))),
    ).rejects.toThrow(NotFoundException);

    expect(meter.added[0]?.attributes).toMatchObject({ status_class: '4xx' });
  });

  it('counts an unexpected throw as a 5xx', async () => {
    const { interceptor, meter, context } = harness();

    await expect(
      firstValueFrom(interceptor.intercept(context, failingHandlerOf(new Error('boom')))),
    ).rejects.toThrow('boom');

    expect(meter.added[0]?.attributes).toMatchObject({ status_class: '5xx' });
  });

  it('labels a controller no module claims rather than dropping the request', async () => {
    const { interceptor, meter, context } = harness({ controller: OrphanController });

    await firstValueFrom(interceptor.intercept(context, handlerOf('ok')));

    expect(meter.added[0]?.attributes).toMatchObject({ module: UNKNOWN_MODULE });
  });

  it('counts nothing for a health probe', async () => {
    const { interceptor, meter, context } = harness({ url: '/api/v1/health/ready' });

    await firstValueFrom(interceptor.intercept(context, handlerOf('ok')));

    expect(meter.added).toEqual([]);
  });

  it('puts the hashed user id on the span, and never the raw one', async () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    const { interceptor, context } = harness({ userId });

    await firstValueFrom(interceptor.intercept(context, handlerOf('ok')));

    expect(span.attributes['jeiger.user_hash']).toBe(hashUserId(userId));
    expect(Object.values(span.attributes)).not.toContain(userId);
  });

  it('sets no user attribute on a public route', async () => {
    const { interceptor, context } = harness();

    await firstValueFrom(interceptor.intercept(context, handlerOf('ok')));

    expect(span.attributes).toEqual({});
  });

  it('leaves a non-HTTP context alone', async () => {
    const { interceptor, meter } = harness();
    const wsContext = { getType: () => 'ws' } as unknown as ExecutionContext;

    await firstValueFrom(interceptor.intercept(wsContext, handlerOf('ok')));

    expect(meter.added).toEqual([]);
    expect(span.attributes).toEqual({});
  });
});
