/**
 * Metrics export for `colyseus` (PDD §17).
 *
 * `apps/api` preloads a whole `NodeSDK` with `--import` because it needs HTTP
 * and Express auto-instrumentation patched in before anything imports them.
 * This process has no such dependency — its signal is the handful of
 * instruments in `metrics.ts` — so it registers a meter provider explicitly,
 * first thing in `main.ts`, before any instrument is created. (The OpenTelemetry
 * metrics API has no proxy provider: an instrument created earlier would stay a
 * no-op forever.)
 *
 * Same collector endpoint, same 30-second export interval, same resource
 * attributes as the API, so the dashboards query both alike.
 */

import { metrics } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_NAME,
} from '@opentelemetry/semantic-conventions';

const METRIC_EXPORT_INTERVAL_MS = 30_000;

export function startTelemetry(env: {
  readonly NODE_ENV: string;
  readonly OTEL_EXPORTER_OTLP_ENDPOINT: string;
  readonly OTEL_SERVICE_NAME: string;
}): { shutdown(): Promise<void> } {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/u, '');
  const provider = new MeterProvider({
    resource: defaultResource().merge(
      resourceFromAttributes({
        [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME,
        [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: env.NODE_ENV,
      }),
    ),
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: `${endpoint}/v1/metrics` }),
        exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS,
      }),
    ],
  });
  metrics.setGlobalMeterProvider(provider);
  return { shutdown: () => provider.shutdown() };
}
