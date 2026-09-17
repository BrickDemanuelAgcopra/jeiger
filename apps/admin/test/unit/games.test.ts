/**
 * The Games console's catalogue properties (`RPS-7`; P64 · TASK-064) — the
 * `community.test.ts` shape.
 *
 * What is asserted is what the API enforces, read from the shipped RBAC
 * catalogue: the nav node names the permission `/admin/games/*` asks, that
 * key is non-mutating (so the Read-only Auditor holds it by derivation), the
 * one write names a mutating key, and the preset table §40's "Results &
 * Forfeits" reads from matches the API's own filter list.
 */

import { ADMIN_RPS_RESULT_FILTERS, PERMISSIONS, ROLES } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { NAV_SECTIONS, navNodeAt } from '@/lib/nav';
import { RESULT_SCREENS, resultFilterOf } from '@/lib/server/games';

describe('the permission the Games console is drawn with', () => {
  it('is permission.games.read on the section and every child', () => {
    const section = NAV_SECTIONS.find((node) => node.label === 'Games');
    expect(section?.permission).toBe('permission.games.read');
    for (const child of section?.children ?? []) {
      expect(child.permission, `${child.label} asks for the wrong permission`).toBe(
        'permission.games.read',
      );
    }
  });

  it('is built, with all five §40 children', () => {
    const section = NAV_SECTIONS.find((node) => node.label === 'Games');
    expect(section?.built).toBe(true);
    expect(section?.children.map((child) => child.path)).toEqual([
      '/games/rps-rooms',
      '/games/rules',
      '/games/results-forfeits',
      '/games/leaderboards',
      '/games/cheat-reports',
    ]);
    expect(navNodeAt('/games/leaderboards')?.built).toBe(true);
  });

  it('is non-mutating, so the Read-only Auditor holds it by derivation', () => {
    const read = PERMISSIONS.find((entry) => entry.key === 'permission.games.read');
    expect(read?.mutating).toBe(false);
    expect(read?.scopes).toContain('internal');
    const manage = PERMISSIONS.find((entry) => entry.key === 'permission.games.manage');
    expect(manage?.mutating).toBe(true);
  });

  it('is held explicitly by the roles whose consoles read it', () => {
    const holders = ROLES.filter((role) => role.permissions.includes('permission.games.read')).map(
      (role) => role.key,
    );
    expect(holders).toEqual(
      expect.arrayContaining(['community_manager', 'analytics', 'trust_safety']),
    );
    // The Super Admin holds every permission explicitly; nobody else but the
    // Community Manager may rebuild — not Trust & Safety, not Analytics.
    const managers = ROLES.filter((role) =>
      role.permissions.includes('permission.games.manage'),
    ).map((role) => role.key);
    expect(managers.toSorted()).toEqual(['community_manager', 'super_admin']);
  });
});

describe('the Results & Forfeits presets', () => {
  it('has one label per API filter and nothing the API does not take', () => {
    expect(Object.keys(RESULT_SCREENS).toSorted()).toEqual(
      [...ADMIN_RPS_RESULT_FILTERS].toSorted(),
    );
  });

  it('falls back to "all" for a filter the API does not know', () => {
    expect(resultFilterOf('forfeits')).toBe('forfeits');
    expect(resultFilterOf('everything')).toBe('all');
    expect(resultFilterOf(undefined)).toBe('all');
  });
});
