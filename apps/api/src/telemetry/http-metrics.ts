/**
 * PDD §17's "RPS per module": the counter, and the two pieces of knowledge it
 * needs — which module owns a controller, and what class a status belongs to.
 *
 * The interceptor that calls it is `request-telemetry.interceptor.ts`, which
 * also carries the span attribute half of PDD §17. Split because these are the
 * testable parts: `moduleLabelOf` and `buildModuleIndex` are pure functions over
 * Nest's container, and a test should not have to build an HTTP pipeline to
 * assert on them.
 *
 * ## Why a module label needs code at all
 *
 * `@opentelemetry/instrumentation-http` already reports every request with a
 * route and a status, and the API dashboard's latency and error-rate panels are
 * built on it (see `metrics.constants.ts`). What it cannot report is the *module*
 * a request belongs to, and PDD §17 asks for exactly that — because "the API is
 * slow" is not an actionable sentence and "`search` is slow" is.
 *
 * A module cannot be derived from a path in PromQL. `/api/v1/me/can` belongs to
 * `entitlement`, `/api/v1/me/impersonation` to `identity` and
 * `/api/v1/me/profile` to `profile`; a regex over the first path segment would
 * file all three under `me`. Nest, on the other hand, knows precisely: the
 * container is a graph of modules each owning a set of controllers. So the label
 * is read from {@link ModulesContainer} rather than guessed from a URL, and a
 * module added by a later prompt is labelled correctly with no change here.
 *
 * ## What this deliberately does NOT measure
 *
 * Latency. PDD §17 asks for p50/p95 for the API, not per module, and
 * `http.server.request.duration` already answers it at the HTTP layer for every
 * response — including the ones an interceptor never sees. Adding a second
 * latency histogram here would be two answers to one question, and the two
 * would disagree for exactly the requests that matter (a 401 from a guard costs
 * real time and never reaches a handler).
 *
 * For the same reason this counter is **not** the SLO's denominator. The note on
 * `HTTP_SERVER_DURATION_METRIC` in `metrics.constants.ts` has the argument.
 */

import { Injectable, Optional } from '@nestjs/common';
import type { ModulesContainer } from '@nestjs/core';
import { metrics, type Counter, type Meter } from '@opentelemetry/api';

import { METER_NAMES, METRICS } from './metrics.constants.js';

/** What the counter records. Every value is drawn from a closed set. */
export interface HttpRequestAttributes {
  readonly module: string;
  readonly method: string;
  /** `2xx` … `5xx`, never the status itself — see {@link statusClassOf}. */
  readonly status_class: string;
}

/**
 * The label for a request whose controller belongs to no module the container
 * knows, which in practice means a handler reached through something other than
 * routing. Recorded rather than dropped: a rising `unknown` is a sign the
 * resolution below has stopped working, and silently attributing it to a real
 * module would hide that.
 */
export const UNKNOWN_MODULE = 'unknown';

/**
 * Status *class*, not status.
 *
 * A status code is 60-odd values and multiplies every other label; the question
 * a dashboard asks is "how many of these failed", and the answer needs four
 * buckets. The exact code is on the span and in the log line, which is where a
 * single request is investigated.
 */
export function statusClassOf(status: number): string {
  if (status >= 500) return '5xx';
  if (status >= 400) return '4xx';
  if (status >= 300) return '3xx';
  return '2xx';
}

/**
 * `IdentityModule` → `identity`, `DataRightsModule` → `data-rights`.
 *
 * The PDD §4 module names are lower-case single words, and the class names are
 * those words plus `Module`, so this is almost the identity function — but
 * making it total means a future two-word module gets a sensible label instead
 * of `dataRights`.
 */
export function moduleLabelOf(className: string): string {
  const base = className.replace(/Module$/u, '');
  if (base === '') return UNKNOWN_MODULE;
  return base
    .replaceAll(/([a-z\d])([A-Z])/gu, '$1-$2')
    .replaceAll(/([A-Z]+)([A-Z][a-z])/gu, '$1-$2')
    .toLowerCase();
}

@Injectable()
export class HttpMetrics {
  private readonly requests: Counter;

  /**
   * @param meter injected by the tests. Defaults to the global API meter, which
   * is a no-op until `telemetry/otel.ts` registers a provider — the same
   * arrangement `NotificationMetrics` uses, and `@Optional()` is what makes the
   * default reachable through Nest's container (a `Meter` is an interface with
   * no injection token, so without it the container would refuse to build this).
   */
  constructor(@Optional() meter: Meter = metrics.getMeter(METER_NAMES.http)) {
    this.requests = meter.createCounter(METRICS.httpRequests.name, {
      description:
        'Requests that reached a controller, by the PDD §4 module that owns it. ' +
        'PDD §17 "RPS per module". Not the SLO denominator — see metrics.constants.ts.',
    });
  }

  record(attributes: HttpRequestAttributes): void {
    this.requests.add(1, { ...attributes });
  }
}

/** Liveness and readiness. The same prefix `otel.ts` and `LoggingModule` skip. */
export function isHealthProbe(url: string | undefined): boolean {
  return url !== undefined && url.startsWith('/api/v1/health');
}

/**
 * Nest's own answer to "which module owns this controller", as a lookup.
 *
 * `ModulesContainer` is a `Map<string, Module>` and every `Module` carries its
 * controllers, so this is a transcription rather than a search — and because it
 * reads the container, a controller moved between modules is relabelled without
 * anybody editing a list.
 */
export function buildModuleIndex(modules: ModulesContainer): Map<unknown, string> {
  const index = new Map<unknown, string>();

  for (const module of modules.values()) {
    const label = moduleLabelOf(module.metatype?.name ?? '');
    for (const wrapper of module.controllers.values()) {
      if (wrapper.metatype != null) index.set(wrapper.metatype, label);
    }
  }
  return index;
}
