/**
 * The organizer console's navigation (P51 · `GRP-3`).
 *
 * The same rule `nav.test.ts` holds for listings: nothing names a role. Each
 * section is drawn on a permission resolved at the group, so what a role sees
 * follows from the catalogue — an Event Host sees the overview and nothing
 * else, and only the Primary Organizer sees Organizers and Manage — without a
 * single role name in `lib/group-nav.ts`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS, permissionsForGrants, type RoleGrant } from '@jeiger/contracts';

import {
  GROUP_NAV,
  groupConsolePath,
  statusExplanationKey,
  visibleGroupNodes,
} from '@/lib/group-nav';

const GROUP = '44444444-2222-4333-8444-666666666666';

function sectionsFor(role: string): readonly string[] {
  const grant: RoleGrant = { role, scopeId: GROUP };
  return visibleGroupNodes(permissionsForGrants([grant])).map((node) => node.segment);
}

describe('the catalogue', () => {
  it('names only real permissions', () => {
    const known = new Set(PERMISSIONS.map((entry) => entry.key));
    const unknown = GROUP_NAV.flatMap((node) => node.anyOf.filter((key) => !known.has(key)));
    expect(unknown).toEqual([]);
  });

  it('names no role anywhere in the file', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../src/lib/group-nav.ts'), 'utf8');
    // Comments may describe roles; code may not branch on one.
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '');
    expect(code).not.toMatch(
      /group\.(primary_organizer|co_organizer|assistant_organizer|event_organizer|event_host)/u,
    );
  });
});

describe('what each role is drawn, from the catalogue alone', () => {
  it('gives the Primary Organizer every section', () => {
    expect(sectionsFor('group.primary_organizer')).toEqual(GROUP_NAV.map((node) => node.segment));
  });

  it('keeps roles and the manage page from a Co-Organizer', () => {
    const sections = sectionsFor('group.co_organizer');
    expect(sections).toContain('members');
    expect(sections).toContain('discussions');
    expect(sections).not.toContain('organizers');
    expect(sections).not.toContain('manage');
  });

  it('draws an Event Host the overview and nothing else', () => {
    expect(sectionsFor('group.event_host')).toEqual(['']);
  });
});

describe('broadcasts (P88d)', () => {
  it('draws the section for exactly the roles that hold permission.group.broadcast', () => {
    // Derived from the shipped catalogue, so q693's holders are never listed
    // here: whoever the catalogue grants the key is drawn the composer.
    const roles = [
      'group.primary_organizer',
      'group.co_organizer',
      'group.assistant_organizer',
      'group.event_organizer',
      'group.event_host',
      'network.admin',
    ];
    for (const role of roles) {
      const holds = permissionsForGrants([{ role, scopeId: GROUP }]).includes(
        'permission.group.broadcast',
      );
      expect(sectionsFor(role).includes('broadcasts'), role).toBe(holds);
    }
    expect(sectionsFor('group.co_organizer')).toContain('broadcasts');
    expect(sectionsFor('group.event_host')).not.toContain('broadcasts');
  });
});

describe('paths and copy keys', () => {
  it('builds console paths with the id encoded', () => {
    expect(groupConsolePath(GROUP)).toBe(`/g/${GROUP}`);
    expect(groupConsolePath(GROUP, 'members')).toBe(`/g/${GROUP}/members`);
    expect(groupConsolePath(GROUP, '/members')).toBe(`/g/${GROUP}/members`);
  });

  it('has a status explanation for every group status', () => {
    const catalogue = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../messages/en.json'), 'utf8'),
    ) as { groups: { statusExplained: Record<string, string> } };
    for (const status of ['pending', 'approved', 'rejected', 'closed', 'suspended', 'deleted']) {
      const [, , key] = statusExplanationKey(status).split('.');
      expect(catalogue.groups.statusExplained[key ?? '']).toBeTruthy();
    }
  });
});
