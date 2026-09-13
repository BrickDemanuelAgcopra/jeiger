/**
 * The metric registry, and the one translation in it that can be silently wrong.
 *
 * `prometheusName` is the join between the code and every dashboard panel and
 * alert rule in `infra/observability`. If it is wrong, nothing fails: the
 * instrument still records, the collector still exports, and the panel draws an
 * empty graph that reads as "the system is quiet". So the translation is asserted
 * against the OTel-to-Prometheus rules directly, and the sweep in
 * `test/infra/observability.test.ts` uses the same function the dashboards were
 * written against.
 */

import { describe, expect, it } from 'vitest';

import {
  allPrometheusNames,
  METER_NAMES,
  METRICS,
  prometheusName,
  type MetricDeclaration,
} from '../../src/telemetry/metrics.constants.js';

const declarations = Object.entries(METRICS);

describe('metric declarations', () => {
  it.each(declarations)('%s is namespaced under jeiger.', (_id, metric) => {
    expect(metric.name.startsWith('jeiger.')).toBe(true);
  });

  it('declares no name twice', () => {
    const names = declarations.map(([, metric]) => metric.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(declarations)('%s records at least one attribute', (_id, metric) => {
    // An instrument with no attributes is a single series, which for every
    // signal PDD §17 names is a number nobody can act on: "requests" without
    // `module`, "denials" without `reason`.
    expect(metric.attributes.length).toBeGreaterThan(0);
  });

  it.each(declarations)('%s uses snake_case attribute keys', (_id, metric) => {
    // Prometheus label names cannot contain a dot or a dash, and the collector
    // does not rewrite attribute keys — only metric names. A `statusClass`
    // attribute would arrive as an invalid label and be dropped.
    for (const attribute of metric.attributes) {
      expect(attribute).toMatch(/^[a-z][a-z\d_]*$/u);
    }
  });

  it('names one meter per emitting area, all namespaced', () => {
    for (const name of Object.values(METER_NAMES)) {
      expect(name.startsWith('jeiger.')).toBe(true);
    }
  });
});

describe('prometheusName', () => {
  it('replaces dots and appends _total to a counter', () => {
    expect(prometheusName(METRICS.httpRequests)).toBe('jeiger_http_server_requests_total');
  });

  it('appends nothing but the name to a plain gauge', () => {
    expect(prometheusName(METRICS.queueWaiting)).toBe('jeiger_queue_waiting');
  });

  it('spells out a unit, and puts it before the suffix', () => {
    expect(prometheusName(METRICS.queueOldestWaitingAge)).toBe(
      'jeiger_queue_oldest_waiting_age_seconds',
    );
    expect(prometheusName(METRICS.notificationProviderDuration, 'count')).toBe(
      'jeiger_notification_provider_duration_milliseconds_count',
    );
  });

  it('expands a histogram into its three series', () => {
    const names = (['bucket', 'sum', 'count'] as const).map((suffix) =>
      prometheusName(METRICS.notificationProviderDuration, suffix),
    );
    expect(names).toEqual([
      'jeiger_notification_provider_duration_milliseconds_bucket',
      'jeiger_notification_provider_duration_milliseconds_sum',
      'jeiger_notification_provider_duration_milliseconds_count',
    ]);
  });

  it('refuses a unit it has no Prometheus spelling for', () => {
    // The failure has to be loud. A pass-through would produce a series name
    // nobody predicted, which is a dashboard that draws nothing and says why to
    // no one.
    const invented: MetricDeclaration = {
      name: 'jeiger.invented',
      kind: 'gauge',
      unit: 'furlongs',
      attributes: ['queue'],
    };
    expect(() => prometheusName(invented)).toThrow(/furlongs/u);
  });

  it('produces a valid Prometheus metric name for every declaration', () => {
    for (const name of allPrometheusNames()) {
      expect(name).toMatch(/^[a-z][a-z\d_]*$/u);
    }
  });

  it('expands to one name per counter and gauge and three per histogram', () => {
    const histograms = declarations.filter(([, m]) => m.kind === 'histogram').length;
    expect(allPrometheusNames()).toHaveLength(declarations.length + 2 * histograms);
  });
});
