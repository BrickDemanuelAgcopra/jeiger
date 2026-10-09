import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_DASHBOARDS,
  ANALYTICS_SOURCES,
  TRAFFIC_SOURCES,
  analyticsMetricGroupOf,
  type AnalyticsMetricSeries,
} from '@jeiger/contracts';

import {
  CONSOLE_DASHBOARDS,
  analyticsExportHref,
  consoleMetricKeys,
  consoleRatioKeys,
  hourPoints,
  isExportSubject,
  seriesPoints,
} from '@/lib/analytics-view';
import { NAV_NODES } from '@/lib/nav';

/**
 * The analytics screens (P89 · TASK-089b), held to the contracts catalogue in
 * both directions: every metric, ratio, section, source and traffic source the
 * two console dashboards can draw has a sentence in each catalogue, and the
 * catalogue names nothing either dashboard cannot draw (P85e) — a key the
 * console never renders is a translation nobody will notice has gone stale.
 */

const messagesDir = resolve(import.meta.dirname, '../../messages');

function analyticsMessages(locale: string): Record<string, unknown> {
  const all = JSON.parse(readFileSync(resolve(messagesDir, `${locale}.json`), 'utf8')) as Record<
    string,
    unknown
  >;
  return all.analytics as Record<string, unknown>;
}

function leafKeys(node: unknown, prefix = ''): string[] {
  if (typeof node !== 'object' || node === null) return [prefix];
  return Object.entries(node).flatMap(([key, value]) =>
    leafKeys(value, prefix === '' ? key : `${prefix}.${key}`),
  );
}

describe.each(['en', 'es'])('the %s analytics messages', (locale) => {
  const messages = analyticsMessages(locale);

  it('name every console metric, and no other', () => {
    expect(leafKeys(messages.metrics).toSorted()).toEqual(consoleMetricKeys().toSorted());
  });

  it('name every console ratio, and no other', () => {
    const ratios = leafKeys(messages.ratios).filter((key) => key !== 'title' && key !== 'null');
    expect(ratios.toSorted()).toEqual(consoleRatioKeys().toSorted());
  });

  it('name every section a console metric falls under, and no other', () => {
    const sections = [...new Set(consoleMetricKeys().map(analyticsMetricGroupOf))];
    expect(Object.keys(messages.sections as object).toSorted()).toEqual(sections.toSorted());
  });

  it('name every source a coverage gap can name', () => {
    expect(Object.keys(messages.sources as object).toSorted()).toEqual(
      [...ANALYTICS_SOURCES].toSorted(),
    );
  });

  it('name every traffic source a breakdown can show', () => {
    const values = (messages.breakdowns as { values: { source: object } }).values.source;
    expect(Object.keys(values).toSorted()).toEqual([...TRAFFIC_SOURCES].toSorted());
  });

  it('name every dimension a console breakdown slices by', () => {
    const dimensions = Object.keys((messages.breakdowns as { dimensions: object }).dimensions);
    for (const name of CONSOLE_DASHBOARDS) {
      for (const breakdown of ANALYTICS_DASHBOARDS[name].breakdowns) {
        expect(dimensions).toContain(breakdown.dimension);
      }
    }
  });
});

describe('chart points', () => {
  const series: AnalyticsMetricSeries = {
    metric: 'ads.spend',
    label: 'Ad spend',
    unit: 'minor',
    aggregate: 'sum',
    currency: 'USD',
    total: 1500,
    series: [
      { date: '2026-09-01', value: 1500 },
      { date: '2026-09-02', value: null },
    ],
  };

  it('labels a UTC day as that day in every zone, and keeps an unmeasured day null', () => {
    expect(seriesPoints(series, 'en-US')).toEqual([
      { key: '2026-09-01', label: 'Sep 1', value: 1500, display: '$15.00' },
      { key: '2026-09-02', label: 'Sep 2', value: null, display: null },
    ]);
  });

  it('draws twenty-four UTC hours', () => {
    const points = hourPoints(
      Array.from({ length: 24 }, (_, hour) => hour),
      'en',
    );
    expect(points).toHaveLength(24);
    expect(points[0]?.label).toBe('00:00');
    expect(points[23]).toMatchObject({ label: '23:00', value: 23, display: '23' });
  });
});

describe('the export link', () => {
  it('names a closed subject and the range the page drew', () => {
    const href = analyticsExportHref('group', '8a3c1f0e-4b7d-4c2a-9e1f-0a1b2c3d4e5f', {
      from: '2026-08-26',
      to: '2026-09-24',
    });
    const url = new URL(href, 'https://business.jeiger.com');
    expect(url.pathname).toBe('/api/analytics/export');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      subject: 'group',
      id: '8a3c1f0e-4b7d-4c2a-9e1f-0a1b2c3d4e5f',
      from: '2026-08-26',
      to: '2026-09-24',
    });
    expect(isExportSubject('business')).toBe(true);
    expect(isExportSubject('platform')).toBe(false);
  });
});

describe('the Analytics node', () => {
  it('is built, and asks what its route asks', () => {
    const node = NAV_NODES.find((entry) => entry.segment === 'analytics');
    expect(node).toMatchObject({ built: true, permission: 'permission.business.analytics' });
  });
});
