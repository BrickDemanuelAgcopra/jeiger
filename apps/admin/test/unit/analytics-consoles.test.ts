import { describe, expect, it } from 'vitest';
import {
  ADMIN_ANALYTICS_DASHBOARDS,
  ANALYTICS_DASHBOARDS,
  ANALYTICS_SOURCES,
  analyticsMetricGroupOf,
} from '@jeiger/contracts';

import {
  ANALYTICS_CONSOLES,
  ANALYTICS_SECTION_LABELS,
  ANALYTICS_SOURCE_LABELS,
  MASONRY_CONSOLE,
  analyticsExportHref,
  drawnDashboards,
  isAdminDashboard,
  topListIsReadable,
} from '@/lib/analytics-consoles';
import { navNodeAt, navSectionOf } from '@/lib/nav';

/**
 * §40 ▸ Analytics (P89 · TASK-089c), held to the nav catalogue and the metric
 * catalogue in both directions: every §40 child is a console and every console
 * a child; every §40 dashboard is drawn exactly once; every "who led" list asks
 * `top` for something it will answer.
 */

describe('the Analytics consoles', () => {
  it('are exactly §40’s Analytics children, in its order, each built and a real route', () => {
    const section = navSectionOf('/analytics');
    expect(section?.built).toBe(true);
    expect(section?.permission).toBe('permission.analytics.view');
    expect(section?.children.map((child) => child.label)).toEqual(
      ANALYTICS_CONSOLES.map((entry) => entry.label),
    );
    for (const child of section?.children ?? []) expect(child.built).toBe(true);
    expect(navNodeAt('/analytics/events-rps')?.label).toBe('Events & RPS');
  });

  it('draw every §40 dashboard exactly once, masonry on Card Actions', () => {
    expect(drawnDashboards().toSorted()).toEqual([...ADMIN_ANALYTICS_DASHBOARDS].toSorted());
    expect(new Set(drawnDashboards()).size).toBe(drawnDashboards().length);
    expect(navNodeAt('/home-feed/card-actions-likes-wishlists-ratings-gifts')?.built).toBe(true);
  });

  it('narrow only the two dashboards the API reads for one subject', () => {
    const narrowed = ANALYTICS_CONSOLES.filter((entry) => 'subject' in entry).map(
      (entry) => entry.dashboard,
    );
    expect(narrowed.toSorted()).toEqual(['admin-business', 'admin-organizer']);
  });

  it('ask `top` only for a summed metric of the subject, drawn on the same dashboard', () => {
    for (const entry of [...ANALYTICS_CONSOLES, MASONRY_CONSOLE]) {
      for (const list of entry.top) {
        expect(topListIsReadable(list), `${entry.label}: ${list.metric}`).toBe(true);
        expect(ANALYTICS_DASHBOARDS[entry.dashboard].metrics as readonly string[]).toContain(
          list.metric,
        );
      }
    }
    // A level is refused by the route, and the reader says so.
    expect(topListIsReadable({ title: 'x', metric: 'group.members', subjectType: 'group' })).toBe(
      false,
    );
  });

  it('name every section of figures a §40 dashboard draws, and no other', () => {
    const sections = new Set(
      ADMIN_ANALYTICS_DASHBOARDS.flatMap((name) =>
        ANALYTICS_DASHBOARDS[name].metrics.map((metric) => analyticsMetricGroupOf(metric)),
      ),
    );
    expect(Object.keys(ANALYTICS_SECTION_LABELS).toSorted()).toEqual([...sections].toSorted());
  });

  it('name every source a coverage gap can name', () => {
    expect(Object.keys(ANALYTICS_SOURCE_LABELS).toSorted()).toEqual(
      [...ANALYTICS_SOURCES].toSorted(),
    );
  });

  it('export through a closed dashboard list', () => {
    const href = new URL(
      analyticsExportHref('revenue', { from: '2026-08-26', to: '2026-09-24' }),
      'https://admin.jeiger.app',
    );
    expect(href.pathname).toBe('/api/analytics/export');
    expect(Object.fromEntries(href.searchParams)).toEqual({
      dashboard: 'revenue',
      from: '2026-08-26',
      to: '2026-09-24',
    });
    expect(isAdminDashboard('revenue')).toBe(true);
    expect(isAdminDashboard('business')).toBe(false);
    expect(isAdminDashboard('../users')).toBe(false);
  });
});
