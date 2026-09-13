/**
 * The application half of PDD §17 (P40 · TASK-040).
 *
 * `telemetry/otel.ts` is the *process* half — it runs before the container
 * exists, registers the SDK and exports to the collector. This module is what
 * the container needs: the one instrument that has to know about Nest
 * (`HttpMetrics`, whose `module` label is read from `ModulesContainer`) and the
 * interceptor that records it.
 *
 * `@Global()`, and with a single purpose: so a module that wants the counter
 * does not import anything, exactly as `NotificationModule` and `ConfigModule`
 * are global. Nothing in the codebase injects `HttpMetrics` today — the
 * interceptor is the only consumer — but the alternative to exporting it is a
 * later prompt adding a second counter of its own.
 *
 * **It is imported by every deployable, including the three without an HTTP
 * server.** An interceptor on a process that serves no requests costs nothing,
 * and the alternative is four composition roots that disagree about whether
 * telemetry is optional. What the workers additionally turn on is the queue
 * exporter, which is `QueueModule`'s option rather than this module's — a worker
 * reports queue depth because it is the process that drains the queue, not
 * because it is the process that has telemetry.
 */

import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { HttpMetrics } from './http-metrics.js';
import { RequestTelemetryInterceptor } from './request-telemetry.interceptor.js';

@Global()
@Module({
  providers: [
    HttpMetrics,
    /*
     * `APP_INTERCEPTOR` rather than `app.useGlobalInterceptors()` in
     * `bootstrap.ts`, because this one has dependencies — `HttpMetrics` and
     * `ModulesContainer` — and so has to come from the container. The same
     * reason `app.module.ts` gives for registering the four global guards there.
     *
     * Order relative to `ClassSerializerInterceptor` (registered in
     * `bootstrap.ts`) does not matter: this one reads the response status and
     * never touches the payload.
     */
    { provide: APP_INTERCEPTOR, useClass: RequestTelemetryInterceptor },
  ],
  exports: [HttpMetrics],
})
export class TelemetryModule {}
