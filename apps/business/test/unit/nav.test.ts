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
import {
  PERMISSIONS,
  ROLES,
  permissionsForGrants,
  type Decision,
  type RoleGrant,
} from '@jeiger/contracts';

import {
  BUILT_NODES,
  BUILT_TASKS,
  NAV_NODES,
  SECTION_CATEGORY_KEYS,
  THIS_TASK,
  canHere,
  nodeForSegment,
  refusedOf,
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

  it('leaves exactly three nodes ungated, and each for a stated reason', () => {
    /*
     * The overview (the listing's own state), Settings (a personal preference
     * and a scoped export) and Questions.
     *
     * Questions is ungated because **its routes are** (P83d): answering a
     * question about a business carries no `@Requires()` and no
     * `@RequiresPermission()` — any account may answer from the listing's own
     * page, and what marks the shop's answer as the shop's is the role label
     * derived when it is read. A permission here would tell a Customer Service
     * staffer they may not do something they demonstrably may, which is the
     * failure P55 recorded and which nothing else catches.
     *
     * Everything else answers to a permission.
     */
    expect(
      NAV_NODES.filter((node) => node.permission === null).map((node) => node.segment),
    ).toEqual(['', 'qa', 'settings']);
  });

  it('has built every Phase-4 node, and a node planned later names the task that builds it', () => {
    /*
     * P93c built the Developer portal, the last node the catalogue had
     * planned, so nothing renders the "planned" page today. The rule it held
     * still stands for the next node somebody lists ahead of its screens: it
     * must name a task other than the one that built this shell.
     */
    expect(NAV_NODES.filter((node) => !node.built).map((node) => node.segment)).toEqual([]);
    for (const node of NAV_NODES) {
      expect(node.built, node.segment).toBe(BUILT_TASKS.includes(node.task));
    }
    for (const node of NAV_NODES.filter((entry) => !entry.built)) {
      expect(node.task).not.toBe(THIS_TASK);
    }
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
   * only gated section it can reach is Billing. The three ungated nodes come
   * along because they are ungated for everyone — including Questions, whose
   * routes ask no permission at all (P83d), so a Billing Only account can
   * answer a question about the listing exactly as a passer-by can.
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
    // The three ungated nodes aside, nothing else gated.
    const UNGATED = new Set(['', 'settings', 'qa']);
    expect(visible.filter((segment) => !UNGATED.has(segment))).toEqual([
      'billing',
      'money',
      'certified',
      // TASK-106p · applying to the affiliate program and its earnings ask billing (q1114).
      'affiliate',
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

  it('draws somebody with no grant only the ungated nodes', () => {
    expect(visibleNodes([]).map((node) => node.segment)).toEqual(['', 'qa', 'settings']);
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

/**
 * TASK-242 (`TAX-4`, PRD §12 q1349): a section for a capability the listing's
 * categories are not eligible for is left out — a pickleball club is drawn no
 * restaurant screens and a florist no court screens.
 */
const keyOf = (segment: string): string | undefined => nodeForSegment(segment)?.categoryKey;

describe('sections that follow the category', () => {
  const owner = (refused: Parameters<typeof visibleNodes>[1] = []): readonly string[] =>
    visibleNodes(permissionsOf('business.owner'), refused).map((node) => node.segment);

  it('draws every section when nothing is refused (the flag off)', () => {
    expect(owner()).toEqual(visibleNodes(permissionsOf('business.owner')).map((n) => n.segment));
    expect(owner()).toEqual(
      expect.arrayContaining(['reservations', 'menus', 'venue', 'bookings', 'quotes']),
    );
  });

  it('leaves out the restaurant suite for a listing refused reservations', () => {
    const segments = owner(['reservations']);
    expect(segments).not.toContain('reservations');
    expect(segments).not.toContain('menus');
    expect(segments).toEqual(expect.arrayContaining(['venue', 'bookings', 'listing', 'hours']));
  });

  it('leaves out Venue and Bookings for a listing refused venue.book', () => {
    const segments = owner(['venue.book']);
    expect(segments).not.toContain('venue');
    expect(segments).not.toContain('bookings');
    expect(segments).toEqual(expect.arrayContaining(['reservations', 'menus']));
  });

  it('maps each category-scoped section to its TAX-4 key, each key asked once', () => {
    expect(keyOf('reservations')).toBe('reservations');
    expect(keyOf('menus')).toBe('reservations');
    expect(keyOf('receptionist')).toBe('receptionist');
    expect(keyOf('portfolio')).toBe('portfolio');
    expect(keyOf('quotes')).toBe('raq');
    expect(keyOf('venue')).toBe('venue.book');
    expect(keyOf('bookings')).toBe('venue.book');
    expect(keyOf('listing')).toBeUndefined();
    expect([...SECTION_CATEGORY_KEYS].toSorted()).toEqual([
      'portfolio',
      'raq',
      'receptionist',
      'reservations',
      'venue.book',
    ]);
  });
});

describe('which refusals leave a section out (q1349 revision)', () => {
  const ALLOWED: Decision = { allowed: true };
  const deny = (reason: 'flag' | 'mode' | 'plan' | 'geo'): Decision => ({ allowed: false, reason });

  it('leaves out a section refused by its flag as well as by the category', () => {
    // Prod on 2026-11-23: a pickleball club, `restaurant` off, `venue.book` allowed.
    expect(
      refusedOf({
        reservations: deny('flag'),
        raq: deny('flag'),
        receptionist: deny('flag'),
        portfolio: deny('mode'),
        'venue.book': ALLOWED,
      }).toSorted(),
    ).toEqual(['portfolio', 'raq', 'receptionist', 'reservations']);
  });

  it('keeps a section refused by plan or geo', () => {
    expect(
      refusedOf({
        reservations: deny('plan'),
        raq: deny('geo'),
        receptionist: ALLOWED,
        portfolio: ALLOWED,
        'venue.book': deny('mode'),
      }),
    ).toEqual(['venue.book']);
  });

  it('leaves nothing out when every key reads as the unreachable answer', () => {
    const unreachable = deny('flag');
    expect(
      refusedOf({
        reservations: unreachable,
        raq: unreachable,
        receptionist: unreachable,
        portfolio: unreachable,
        'venue.book': unreachable,
      }),
    ).toEqual([]);
    expect(refusedOf({})).toEqual([]);
  });
});
