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
 * Traces go to the local OTLP collector (`infra/local/otel/collector.yaml`),
 * never straight to Jaeger, so the local topology matches staging and prod
 * where the collector is also where sampling and PII redaction live.
 *
 * `@nestjs/observe` — named in the original task prompt — is not used: it is
 * Nest's hosted APM, it speaks its own wire contract to observe.nestjs.com and
 * cannot feed an OTLP collector. See `docs/adr/ADR-010.md`.
 */

import { register } from 'node:module';

import { serviceEnv, parseEnv } from '@jeiger/config';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_NAME,
} from '@opentelemetry/semantic-conventions';
import { z } from 'zod';

/**
 * Instrumentation patches CommonJS through `require`; an ESM application never
 * calls it. This loader hook (`import-in-the-middle`, re-exported by
 * `@opentelemetry/instrumentation`) is what makes `import express from 'express'`
 * patchable, so without it an ESM service produces no spans at all.
 */
register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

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
const isHealthProbe = (url: string | undefined): boolean =>
  url !== undefined && url.startsWith('/api/v1/health');

function start(): void {
  const env = parseEnv(telemetryEnvSchema);

  const sdk = new NodeSDK({
    resource: defaultResource().merge(
      resourceFromAttributes({
        [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME,
        [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: env.NODE_ENV,
      }),
    ),
    traceExporter: new OTLPTraceExporter({
      url: `${env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/u, '')}/v1/traces`,
    }),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) => isHealthProbe(request.url),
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
