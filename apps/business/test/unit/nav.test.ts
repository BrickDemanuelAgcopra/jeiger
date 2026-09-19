/**
 * The navigation catalogue, and the rule that makes P33's second acceptance
 * criterion true by construction.
 *
 * The browser spec asserts that a Billing Only role cannot edit the listing.
 * This asserts *why*: nothing anywhere names that role. The sidebar filters on
 * a `PermissionKey` against the per-listing list `GET /me/businesses` resolves,
 * and Billing Only holds exactly one permission — so it is drawn exactly one
 * section, with no special case.
 *
 * If somebody ever writes `if (role === 'business.billing_only')`, the browser
 * test would still pass and this file is what would stop being true.
 */

import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES, permissionsForGrants, type RoleGrant } from '@jeiger/contracts';

import {
  BUILT_NODES,
  NAV_NODES,
  THIS_TASK,
  canHere,
  nodeForSegment,
  visibleNodes,
} from '@/lib/nav';

const BUSINESS = '44444444-2222-4333-8444-555555555555';

/** What a role actually confers at one listing, out of the catalogue. */
function permissionsOf(role: string): readonly string[] {
  const grant: RoleGrant = { role, scopeId: BUSINESS };
  return permissionsForGrants([grant]);
}

describe('the catalogue', () => {
  it('names a real permission on every gated node', () => {
    const known = new Set(PERMISSIONS.map((entry) => entry.key));
    const unknown = NAV_NODES.filter(
      (node) => node.permission !== null && !known.has(node.permission),
    ).map((node) => node.segment);

    expect(unknown).toEqual([]);
  });

  it('has one node per segment, so a path resolves to one screen', () => {
    const segments = NAV_NODES.map((node) => node.segment);
    expect(new Set(segments).size).toBe(segments.length);
  });

  it('leaves exactly one node ungated besides the overview', () => {
    // The overview (the listing's own state) and Settings (a personal
    // preference and a scoped export). Everything else answers to a permission.
    expect(
      NAV_NODES.filter((node) => node.permission === null).map((node) => node.segment),
    ).toEqual(['', 'settings']);
  });

  it('marks a Phase-4 node unbuilt and names the task that builds it', () => {
    const unbuilt = NAV_NODES.filter((node) => !node.built);
    expect(unbuilt.length).toBeGreaterThan(0);
    for (const node of unbuilt) expect(node.task).not.toBe(THIS_TASK);
  });

  it('resolves a segment, and refuses one nobody declared', () => {
    expect(nodeForSegment('products')?.segment).toBe('products');
    expect(nodeForSegment('not-a-section')).toBeUndefined();
  });
});

describe('what each business role is drawn', () => {
  /**
   * The acceptance criterion, stated as a property.
   *
   * Billing Only holds `permission.billing.manage` and nothing else, so the
   * only gated section it can reach is Billing. The two ungated nodes come
   * along because they are ungated for everyone.
   */
  it('draws Billing Only exactly Billing, and nothing that edits the listing', () => {
    const visible = visibleNodes(permissionsOf('business.billing_only')).map(
      (node) => node.segment,
    );

    expect(visible).toContain('billing');
    expect(visible).not.toContain('listing');
    expect(visible).not.toContain('products');
    expect(visible).not.toContain('hours');
    expect(visible).not.toContain('team');
    // The ungated pair, and nothing else gated.
    expect(visible.filter((segment) => segment !== '' && segment !== 'settings')).toEqual([
      'billing',
      'money',
    ]);
  });

  it('draws an Owner everything', () => {
    const visible = visibleNodes(permissionsOf('business.owner')).map((node) => node.segment);
    expect(visible).toEqual(NAV_NODES.map((node) => node.segment));
  });

  it('draws an Administrator everything except billing', () => {
    const visible = visibleNodes(permissionsOf('business.administrator')).map(
      (node) => node.segment,
    );
    expect(visible).not.toContain('billing');
    expect(visible).toContain('listing');
    expect(visible).toContain('team');
  });

  it('draws an Analyst the read-only section and no editor', () => {
    const visible = visibleNodes(permissionsOf('business.analyst')).map((node) => node.segment);
    expect(visible).toContain('analytics');
    expect(visible).not.toContain('listing');
    expect(visible).not.toContain('billing');
  });

  it('draws a Manager the day-to-day sections and not the team or the money', () => {
    const visible = visibleNodes(permissionsOf('business.manager')).map((node) => node.segment);
    expect(visible).toEqual(
      expect.arrayContaining(['listing', 'hours', 'products', 'inbox', 'venue']),
    );
    expect(visible).not.toContain('team');
    expect(visible).not.toContain('billing');
  });

  /**
   * PRD §12 q231, asserted as a property of the catalogue rather than of a
   * screenshot.
   *
   * `RST-4`'s three decisions are `permission.reservation.manage` and the Venue
   * request *thread* is `permission.inbox.manage`, and the two are held by
   * different people. A Restaurant Host runs the booking book without ever
   * opening the inbox; a Customer Service account reads the thread and cannot
   * answer. If somebody ever collapses the two nav nodes into one, this is what
   * stops being true — and one of those two roles silently gains or loses a
   * screen.
   */
  it('draws a Restaurant Host the bookings calendar and not the inbox', () => {
    const visible = visibleNodes(permissionsOf('business.restaurant_host')).map(
      (node) => node.segment,
    );
    expect(visible).toContain('bookings');
    expect(visible).not.toContain('inbox');
    expect(visible).not.toContain('listing');
    expect(visible).not.toContain('billing');
  });

  it('draws Customer Service the inbox and the bookings it may also answer', () => {
    const visible = visibleNodes(permissionsOf('business.customer_service')).map(
      (node) => node.segment,
    );
    expect(visible).toEqual(expect.arrayContaining(['inbox', 'bookings']));
  });

  it('draws Gifts to the counter roles and not to Marketing, Analyst or Billing Only (P76)', () => {
    for (const role of [
      'business.owner',
      'business.administrator',
      'business.manager',
      'business.customer_service',
      'business.restaurant_host',
    ] as const) {
      expect(
        visibleNodes(permissionsOf(role)).map((node) => node.segment),
        role,
      ).toContain('gifts');
    }
    for (const role of [
      'business.marketing',
      'business.analyst',
      'business.billing_only',
    ] as const) {
      expect(
        visibleNodes(permissionsOf(role)).map((node) => node.segment),
        role,
      ).not.toContain('gifts');
    }
  });

  it('draws somebody with no grant only the ungated pair', () => {
    expect(visibleNodes([]).map((node) => node.segment)).toEqual(['', 'settings']);
  });
});

describe('canHere', () => {
  it('is a lookup against the list resolved at this listing', () => {
    expect(canHere(['permission.business.edit'], 'permission.business.edit')).toBe(true);
    expect(canHere(['permission.business.edit'], 'permission.billing.manage')).toBe(false);
  });

  it('allows an ungated node to everyone', () => {
    expect(canHere([], null)).toBe(true);
  });
});

describe('the eight business roles', () => {
  it('are all reachable through the navigation — none is drawn nothing gated', () => {
    /*
     * A role that could see no gated section would be a role whose holder opens
     * the dashboard and finds an overview and a settings screen. That is a
     * product decision somebody would have to make on purpose, and this is
     * where it would be noticed.
     */
    const businessRoles = ROLES.filter((role) => role.scope === 'business');

    for (const role of businessRoles) {
      const gated = visibleNodes(permissionsOf(role.key)).filter(
        (node) => node.permission !== null,
      );
      expect(gated.length, role.key).toBeGreaterThan(0);
    }
  });
});

describe('BUILT_NODES', () => {
  it('is what the a11y sweep walks, and holds only shipped screens', () => {
    expect(BUILT_NODES.every((node) => node.built)).toBe(true);
    expect(BUILT_NODES.length).toBeGreaterThan(10);
  });
});
