/**
 * OpenTelemetry bootstrap for `api-core` (PDD §17).
 *
 * Loaded with `node --import ./dist/telemetry/otel.js` — *before* `main.js` —
 * because instrumentation has to patch `http` and `express` before anything
 * imports them. That is also why this is the one file in `apps/api` that reads
 * the environment directly instead of through `EnvService`: the DI container
 * does not exist yet. It is still schema-checked, against the same
 * `@jeiger/config` field definitions the rest of the app validates with, so a
 * typo in `OTEL_EXPORTER_OTLP_ENDPOINT` fails here rather than silently
 * exporting nowhere.
 *
 * Traces *and metrics* go to the local OTLP collector
 * (`infra/local/otel/collector.yaml`), never straight to Jaeger, so the local
 * topology matches staging and prod where the collector is also where sampling
 * and PII redaction live. The metric pipeline arrived with P09, which needs
 * "delivery success by provider" (`NOT-1`); P40 adds the Prometheus exporter
 * behind the collector and the dashboards that read it.
 *
 * `@nestjs/observe` — named in the original task prompt — is not used: it is
 * Nest's hosted APM, it speaks its own wire contract to observe.nestjs.com and
 * cannot feed an OTLP collector. See `docs/adr/ADR-010.md`.
 */

import { register } from 'node:module';

import { serviceEnv, parseEnv } from '@jeiger/config';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_NAME,
} from '@opentelemetry/semantic-conventions';
import { z } from 'zod';

import { SENSITIVE_QUERY_PARAMS } from '../logging/redaction.js';

/**
 * Packages the ESM loader hook must not rewrite.
 *
 * `import-in-the-middle` re-exports every binding of a module it wraps, which
 * turns a *circular* ESM package into an access before initialisation.
 * `@getbrevo/brevo` 6.0.3 is exactly that shape — `errors/index.mjs` and
 * `errors/BrevoTimeoutError.mjs` import each other, and under the hook the
 * subclass evaluates before its base class exists:
 *
 * ```
 * ReferenceError: Cannot access 'BrevoError' before initialization
 * ```
 *
 * That crashed `api-core` and `notification-worker` at boot — both run with
 * `--import ./dist/telemetry/otel.js`, in the Dockerfile as well as in
 * `pnpm start` — while `node dist/main.js` without the preload started fine.
 * Found in P10 while verifying against `infra/local`; the package arrived with
 * P09.
 *
 * A RegExp rather than the bare specifier, because it is the package's *inner*
 * modules that must be skipped and those resolve to file URLs. The cost is that
 * outbound HTTP from the Brevo SDK is not auto-instrumented; the adapter's own
 * spans and the `notification.delivery` counters are unaffected, and losing a
 * span for the secondary email provider is a great deal better than a service
 * that will not start.
 */
const HOOK_EXCLUSIONS = [
  /[\\/]@getbrevo[\\/]brevo[\\/]/u,
  /*
   * `temporal-polyfill` 1.0.5 is the same shape, and it cost the v0.2.0
   * release (P57). Its `chunks/options.js` and its siblings import each
   * other, so under the hook an array literal at module scope reaches a
   * binding the cycle has not initialised yet:
   *
   * ```
   * ReferenceError: Cannot access 'roundHalfFloor' before initialization
   * ```
   *
   * `api-core`, `api-worker` and `indexer` all crash-looped on it in staging
   * while every local check passed. `node dist/main.js` without the preload
   * starts fine, and so does importing the package on its own inside the very
   * same image - it needs the hook *and* the application module graph
   * together, which is why nothing short of running the image found it.
   *
   * It arrived with P49 (`rrule-temporal` expands an RRULE in the event IANA
   * zone) and nothing instruments it - it is arithmetic, not I/O - so the
   * exclusion costs no span at all.
   */
  /[\\/]temporal-polyfill[\\/]/u,
];

/**
 * Instrumentation patches CommonJS through `require`; an ESM application never
 * calls it. This loader hook (`import-in-the-middle`, re-exported by
 * `@opentelemetry/instrumentation`) is what makes `import express from 'express'`
 * patchable, so without it an ESM service produces no spans at all.
 *
 * `data` is forwarded to the hook's `initialize`, which is IITM's — see
 * `HOOK_EXCLUSIONS` above for what is skipped and why.
 */
register('@opentelemetry/instrumentation/hook.mjs', import.meta.url, {
  data: { exclude: HOOK_EXCLUSIONS },
});

/** Only the telemetry slice of the service environment — reusing its definitions. */
const telemetryEnvSchema = z.object({
  NODE_ENV: serviceEnv.NODE_ENV,
  OTEL_EXPORTER_OTLP_ENDPOINT: serviceEnv.OTEL_EXPORTER_OTLP_ENDPOINT,
  OTEL_SERVICE_NAME: serviceEnv.OTEL_SERVICE_NAME,
});

/**
 * Health probes fire every few seconds forever. Tracing them buries real
 * traffic in the backend and costs money in staging and prod, so they are
 * dropped at the source rather than sampled away later.
 */
/** How often metrics are pushed to the collector. See the reader below. */
const METRIC_EXPORT_INTERVAL_MS = 30_000;

const isHealthProbe = (url: string | undefined): boolean =>
  url !== undefined && url.startsWith('/api/v1/health');

function start(): void {
  const env = parseEnv(telemetryEnvSchema);
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/u, '');

  const sdk = new NodeSDK({
    resource: defaultResource().merge(
      resourceFromAttributes({
        [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME,
        [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: env.NODE_ENV,
      }),
    ),
    traceExporter: new OTLPTraceExporter({
      url: `${endpoint}/v1/traces`,
    }),
    // Metrics as well as traces since P09: `NOT-1` asks for delivery success by
    // provider, and `@opentelemetry/api`'s meter is a no-op until a provider is
    // registered here. `infra/local/otel/collector.yaml` already has a metrics
    // pipeline, so the counters are visible locally the moment they are emitted.
    //
    // 30s rather than the SDK's 60s default: a delivery counter that lags a
    // minute is a counter nobody watches during an incident, and the volume is
    // a handful of series.
    metricReader: new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: `${endpoint}/v1/metrics` }),
      exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS,
    }),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => isHealthProbe(request.url),
        // `url.query` on every server span. The instrumentation's default list
        // is cloud-storage signatures only, so `/i/:eventId?t=…` (P46) — and any
        // other secret the log redaction already masks — reached Tempo in clear
        // (PRD §12 q210's "wherever a URL is recorded"). Replaces the default,
        // so the signature names are kept alongside.
        redactedQueryParamsServer: [
          ...SENSITIVE_QUERY_PARAMS,
          'sig',
          'Signature',
          'X-Amz-Signature',
          'X-Amz-Credential',
          'X-Amz-Security-Token',
          'X-Goog-Signature',
          'AWSAccessKeyId',
        ],
      }),
      new ExpressInstrumentation(),
      // Stamps trace_id/span_id onto every pino line, which is what makes a log
      // line clickable from a span (PDD §17).
      new PinoInstrumentation(),
    ],
  });

  sdk.start();

  const shutdown = (): void => {
    void sdk.shutdown().catch(() => {
      // Losing the last batch of spans must never turn into a non-zero exit.
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

try {
  start();
} catch (error) {
  // In production, telemetry is part of the contract: an api-core that cannot
  // be traced is not observable enough to run, so refuse to start. Locally,
  // a developer without a collector should still get an API.
  if (process.env['NODE_ENV'] === 'production') throw error;
  process.stderr.write(
    `[otel] tracing disabled — ${error instanceof Error ? error.message : String(error)}\n`,
  );
}
