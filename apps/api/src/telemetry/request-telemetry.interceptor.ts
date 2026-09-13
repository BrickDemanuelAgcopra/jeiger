/**
 * What every request contributes to PDD §17, in one place.
 *
 * Two jobs, and they are the same job seen from the metrics side and the trace
 * side:
 *
 *  1. **One count per request, labelled by module** — `HttpMetrics`, PDD §17's
 *     "RPS per module".
 *  2. **The hashed user id on the span** — PDD §17's "Traces propagate …
 *     `userId` (hashed) as span attributes".
 *
 * ## Why (2) is here and not at a call site
 *
 * `telemetry/span-attributes.ts` has offered `setTraceUserHash` since P04 and
 * **nothing called it**, so no trace has ever carried a user. That is the
 * predictable fate of a helper whose call site is "everywhere": there is no one
 * feature that owns it. The interceptor is the one thing that runs inside the
 * request's trace context on every route and can see `request.user`, so it is
 * where "which user was this" belongs.
 *
 * The other two attributes are deliberately *not* set here, because this class
 * cannot know them. `jeiger.event_id` is set where an event is handled (P43 ·
 * `EVT-*`, P46 · `CS-4`) and `jeiger.game_id` where a game is (P58/P59 ·
 * `RPS-*`); PDD §17's example journey — invitation → game → settlement — is
 * three prompts away. `infra/observability/docs/OBSERVABILITY.md` records that,
 * so the first prompt to create an `events` row knows where the call goes.
 *
 * ## Why an interceptor and not middleware
 *
 * Middleware would see more requests — it runs before the guards, so it would
 * also catch a 401 or a 429. But it cannot know the module: only the
 * `ExecutionContext` names the controller class, and the module label is the
 * whole point of (1). The requests an interceptor misses are covered for the
 * signals that need them: `http.server.request.duration`, from the HTTP layer,
 * is what the SLO and the error-rate panel are built on. `metrics.constants.ts`
 * has that argument in full.
 */

import { Injectable, type CallHandler, type ExecutionContext } from '@nestjs/common';
import type { NestInterceptor } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import type { Request, Response } from 'express';
import { tap, type Observable } from 'rxjs';

import type { RequestWithPrincipal } from '../modules/identity/current-user.decorator.js';
import {
  buildModuleIndex,
  isHealthProbe,
  statusClassOf,
  HttpMetrics,
  UNKNOWN_MODULE,
} from './http-metrics.js';
import { hashUserId, setTraceUserHash } from './span-attributes.js';

@Injectable()
export class RequestTelemetryInterceptor implements NestInterceptor {
  /**
   * Controller class → module label, built on first use.
   *
   * Lazily rather than in the constructor: the container is still being
   * assembled while providers are instantiated, so a map built at construction
   * time would be missing whichever modules had not been initialised yet.
   */
  private moduleByController: Map<unknown, string> | undefined;

  constructor(
    private readonly metrics: HttpMetrics,
    private readonly modules: ModulesContainer,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    // WebSocket and RPC contexts have no status code and no route; the two
    // gateways in `ws/` are observed through their own signals.
    if (context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest<Request & RequestWithPrincipal>();

    /*
     * Health probes are skipped, for the reason `otel.ts` and `LoggingModule`
     * skip them: they fire every few seconds forever, and a `health` module at
     * ten times the traffic of everything else makes the per-module panel
     * useless. `originalUrl` rather than `url`, because Express rewrites `url`
     * inside a mounted router and the global prefix is one.
     */
    if (isHealthProbe(request.originalUrl ?? request.url)) return next.handle();

    /*
     * Set before `next.handle()`, not after: the server span is active *now*,
     * and by the time the `tap` runs the handler may have returned from a
     * different async context. A request with no principal — a `@Public()`
     * route — simply gets no attribute, which is the honest answer.
     */
    const userId = request.user?.id;
    if (userId !== undefined) setTraceUserHash(hashUserId(userId));

    const response = context.switchToHttp().getResponse<Response>();
    const label = this.moduleFor(context.getClass());
    const method = request.method;

    const record = (status: number): void => {
      this.metrics.record({ module: label, method, status_class: statusClassOf(status) });
    };

    return next.handle().pipe(
      tap({
        // `response.statusCode` rather than a fixed 200: a handler that set 201
        // or 204, or called `response.status()` itself, is common and the count
        // has to agree with what the client saw.
        next: () => record(response.statusCode),
        /*
         * On the error path the response has not been written yet — the
         * exception filter does that after this observable has already errored —
         * so `response.statusCode` is still 200 here and would file every
         * failure under `2xx`. The status the client will receive is the one on
         * the exception, and a throw with no status is a 500 by definition.
         */
        error: (error: unknown) => record(statusOfError(error)),
      }),
    );
  }

  private moduleFor(controller: unknown): string {
    this.moduleByController ??= buildModuleIndex(this.modules);
    return this.moduleByController.get(controller) ?? UNKNOWN_MODULE;
  }
}

/** The status an exception will be answered with. */
export function statusOfError(error: unknown): number {
  if (typeof error === 'object' && error !== null && 'getStatus' in error) {
    const getStatus = (error as { getStatus: unknown }).getStatus;
    if (typeof getStatus === 'function') {
      const status = (getStatus as () => unknown).call(error);
      if (typeof status === 'number') return status;
    }
  }
  return 500;
}
