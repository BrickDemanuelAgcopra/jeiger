/**
 * `can()` — the one question the UI asks about what an operator may do.
 *
 * ## This is P31's third acceptance criterion, as a unit test
 *
 * "Read-only Auditor sees read-only UI" is true here because every screen asks
 * for a *permission* and `rbac.ts` derives that role as every internal
 * permission whose `mutating` flag is false. The assertion below walks the
 * catalogue rather than listing what the role may not do — which is the point:
 * a mutating permission added next year is outside the grant with nobody
 * revisiting this app.
 *
 * The companion assertion is the negative one: the role does hold the *read*
 * half. "No mutations" would otherwise be satisfied by granting nothing at all,
 * and a console that showed an auditor nothing would be as wrong as one that
 * let them write.
 */

import { describe, expect, it } from 'vitest';
import { MUTATING_PERMISSIONS, PERMISSIONS, permissionsForRoles } from '@jeiger/contracts';

import { can, isInternal, operatorLabel, type AdminSession } from '../../src/lib/operator';

const USER = '11111111-1111-4111-8111-111111111111';
const OPERATOR = '22222222-2222-4222-8222-222222222222';

function session(overrides: Partial<AdminSession> = {}): AdminSession {
  return {
    userId: USER,
    roles: [],
    permissions: [],
    internal: false,
    impersonatedBy: null,
    ...overrides,
  };
}

/** A session holding exactly what the catalogue says a role grants. */
function asRole(role: string): AdminSession {
  return session({
    roles: [role],
    permissions: [...permissionsForRoles([role])],
    internal: true,
  });
}

describe('can', () => {
  it('is false with no session at all', () => {
    expect(can(undefined, 'permission.config.read')).toBe(false);
  });

  it('is true for a permission the session holds, and false otherwise', () => {
    const admin = asRole('super_admin');
    expect(can(admin, 'permission.config.edit')).toBe(true);
    expect(can(session(), 'permission.config.edit')).toBe(false);
  });

  it('gives a Read-only Auditor no mutating internal permission', () => {
    const auditor = asRole('readonly_auditor');

    const mutatingInternal = PERMISSIONS.filter(
      (entry) => entry.mutating && entry.scopes.includes('internal'),
    );
    expect(mutatingInternal.length).toBeGreaterThan(0);

    for (const permission of mutatingInternal) {
      expect(can(auditor, permission.key), `${permission.key} must not be offered`).toBe(false);
    }
  });

  it('does give the Read-only Auditor the reads the console renders from', () => {
    const auditor = asRole('readonly_auditor');

    // If these were false, "no mutations" would be satisfied by a console that
    // showed nothing — which is not read-only, it is empty.
    expect(can(auditor, 'permission.config.read')).toBe(true);
    expect(can(auditor, 'permission.audit.read')).toBe(true);
    expect(can(auditor, 'permission.flag.read')).toBe(true);
  });

  it('covers the four editors this task builds, for the two roles that matter', () => {
    const admin = asRole('super_admin');
    const auditor = asRole('readonly_auditor');

    for (const permission of [
      'permission.flag.edit',
      'permission.config.edit',
      'permission.role.assign',
      'permission.user.suspend',
    ] as const) {
      expect(can(admin, permission), `Super Admin needs ${permission}`).toBe(true);
      expect(can(auditor, permission), `the auditor must not get ${permission}`).toBe(false);
    }
  });

  it('holds nothing at all during an impersonation, whatever the grants say', () => {
    // An impersonated session reaches no gated route, so drawing a control
    // would be offering a button whose every press answers 403.
    const impersonating = { ...asRole('super_admin'), impersonatedBy: OPERATOR };

    for (const permission of MUTATING_PERMISSIONS) {
      expect(can(impersonating, permission)).toBe(false);
    }
    expect(can(impersonating, 'permission.config.read')).toBe(false);
  });
});

describe('isInternal', () => {
  it('is the gate, and it fails closed', () => {
    expect(isInternal(undefined)).toBe(false);
    expect(isInternal(session())).toBe(false);
    expect(isInternal(session({ internal: true }))).toBe(true);
  });

  it('reads the field the API computed rather than recomputing it', () => {
    // "Is this person staff" is `roleDefinition(key)?.scope === 'internal'`, and
    // a client that recomputed it would need the whole role catalogue — and
    // would disagree with the API the moment the two versions differed.
    expect(isInternal(session({ roles: ['super_admin'], internal: false }))).toBe(false);
  });
});

describe('operatorLabel', () => {
  it('is a short, stable handle rather than a name', () => {
    // A staff account need not have a display name, and this is enough to tell
    // two signed-in operators apart in a screenshot.
    expect(operatorLabel(session())).toBe('11111111');
  });
});
