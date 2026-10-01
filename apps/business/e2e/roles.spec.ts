/**
 * TASK-093d's sweep: every Phase-4 section, as every business role, held to
 * the RBAC catalogue.
 *
 * Each Phase-4 spec (`ads`, `quotes`, `developer`, `reservations`, …) checks
 * the two or three roles its own story needs. None of them says anything about
 * a role it did not think of — an Analyst on Reservations, a Restaurant Host on
 * Money — and none would notice a new role added to the catalogue. This one
 * walks the whole grid, and derives every expectation rather than writing it:
 *
 * - **the roles** are `rolesInScope('business')`, so a ninth role is swept the
 *   day it is catalogued;
 * - **what each role holds** is `permissionsForRoles([role])`, and the first
 *   assertion is that `GET /me/businesses` answers exactly that list — the
 *   seeded `role_permissions` matrix and the catalogue agree, or nothing below
 *   means anything;
 * - **the sections** are the nav nodes whose task is a Phase-4 one, and **the
 *   pages** are each section's own tab catalogue (`ADS_TABS`, `QUOTES_TABS`,
 *   `DEVELOPER_TABS`, `RESERVATION_TABS`), so a tab added later is swept too;
 * - **drawn or refused** is `canHere` / each tab's own permission (or
 *   `anyOf`), the same functions the sidebar and the tab strips call.
 *
 * For each role it asserts, in a real browser: the sidebar draws exactly the
 * nodes the catalogue grants (the whole sidebar, not just Phase 4); every
 * Phase-4 page either draws its screen or answers `PermissionRequired` naming
 * the permission its routes ask; a tab strip on a drawn page links exactly the
 * tabs the role may open. And then the refusal that matters, at the API: one
 * read per section, `200` where the catalogue grants it and `403` where it
 * does not — because a hidden link is presentation and `RolesGuard` is the
 * check (the header of `src/lib/nav.ts`).
 *
 * Nothing is enabled for it: with the flags and plan cells a fresh database
 * ships, a page a role may open still draws its heading (and says what is not
 * available), which is exactly the line between "drawn" and "refused" that
 * this spec is about.
 */

import { expect, test, type Cookie, type Page } from '@playwright/test';
import {
  permissionsForRoles,
  rolesInScope,
  type PermissionKey,
  type RoleKey,
} from '@jeiger/contracts';

import { ADS_TABS } from '../src/lib/ads-nav';
import { DEVELOPER_TABS } from '../src/lib/developer-nav';
import { canHere, NAV_NODES, type NavNode, type NavTask } from '../src/lib/nav';
import { QUOTES_TABS } from '../src/lib/quotes-nav';
import { RESERVATION_TABS } from '../src/lib/reservation-nav';
import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  rememberAccessToken,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p93roles';

/**
 * TASK-093's module list — ads, RAQ, reservations, posts/portfolio, analytics,
 * money, gifts, developer — by the task that built each node.
 */
const PHASE_4_TASKS: ReadonlySet<NavTask> = new Set<NavTask>([
  'TASK-076',
  'TASK-077',
  'TASK-081b',
  'TASK-082b',
  'TASK-089b',
  'TASK-093a',
  'TASK-093b',
  'TASK-093c',
]);

const PHASE_4_NODES: readonly NavNode[] = NAV_NODES.filter((node) => PHASE_4_TASKS.has(node.task));

interface SweptPage {
  /** The path under `/b/:businessId/`. */
  readonly path: string;
  /** Drawn when the member holds any of these; refused pages name the first. */
  readonly anyOf: readonly PermissionKey[];
  /** The tab strip on this page, and the tabs of it a member may open. */
  readonly tabs?: {
    readonly testId: string;
    readonly paths: readonly { path: string; anyOf: readonly PermissionKey[] }[];
  };
}

function under(segment: string, tab: string): string {
  return tab.length === 0 ? segment : `${segment}/${tab}`;
}

/** A section with a tab catalogue sweeps every tab; the rest sweep their one page. */
function pagesOf(node: NavNode): readonly SweptPage[] {
  const own = node.permission === null ? [] : [node.permission];
  const strip = (
    testId: string,
    tabs: readonly { segment: string; anyOf: readonly PermissionKey[] }[],
  ): readonly SweptPage[] => {
    const paths = tabs.map((tab) => ({ path: under(node.segment, tab.segment), anyOf: tab.anyOf }));
    return paths.map((entry) => ({
      path: entry.path,
      anyOf: entry.anyOf,
      tabs: { testId, paths },
    }));
  };

  switch (node.segment) {
    case 'ads':
      return strip('ads-tabs', ADS_TABS);
    case 'quotes':
      return strip(
        'quotes-tabs',
        QUOTES_TABS.map((tab) => ({ segment: tab.segment, anyOf: [tab.permission] })),
      );
    case 'developer':
      return strip(
        'developer-tabs',
        DEVELOPER_TABS.map((tab) => ({ segment: tab.segment, anyOf: tab.anyOf.business })),
      );
    case 'reservations':
      // One permission for the whole book, so the section's own.
      return strip(
        'reservation-tabs',
        RESERVATION_TABS.map((tab) => ({ segment: tab.segment, anyOf: own })),
      );
    default:
      return [{ path: node.segment, anyOf: own }];
  }
}

/**
 * One read per section, as the API authorises it. Keyed by segment, and the
 * sweep refuses to run if a Phase-4 node has none — a section added later has
 * to say which of its routes proves the refusal.
 */
const API_READS: Readonly<Record<string, string>> = {
  gifts: 'gifts',
  analytics: 'analytics',
  ads: 'ads/campaigns',
  quotes: 'services/leads',
  developer: 'developer/applications',
  reservations: 'reservations/settings',
  posts: 'page/posts',
  portfolio: 'page/portfolio',
  money: 'settlements',
};

const ROLES: readonly RoleKey[] = rolesInScope('business').map((role) => role.key);

let businessId = '';
const accounts = new Map<RoleKey, Account>();
const cookies = new Map<RoleKey, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const category = await seedCategory(`${PREFIX}-cat-${unique}`);
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Corner ${unique}`,
    slug: `${PREFIX}-corner-${unique}`,
    categoryId: category.id,
  });

  for (const role of ROLES) {
    // Emails must be email-safe: `business.billing_only` → `p93rolesbillingonly`.
    // oxlint-disable-next-line no-await-in-loop -- one account per role, in order.
    const account = await seedAccount(
      `${PREFIX}${role.replace(/^business\./u, '').replace(/_/gu, '')}`,
    );
    // oxlint-disable-next-line no-await-in-loop -- the grant belongs to the account above.
    await grantBusinessRole({ userId: account.userId, businessId: business.id, role });
    accounts.set(role, account);
  }
  for (const role of ROLES) {
    // One sign-in per account: the auth bucket is twenty a minute (P83d).
    // oxlint-disable-next-line no-await-in-loop -- sequential, for the throttle.
    const session = await sessionCookies(browser, accounts.get(role) as Account);
    cookies.set(role, session);
    // The API calls below reuse this sign-in's token: one login per account.
    rememberAccessToken(accounts.get(role) as Account, session);
  }
  businessId = business.id;
});

test.afterAll(async () => {
  if (businessId === '') return;
  await cleanUp(PREFIX);
});

test.describe.configure({ mode: 'serial' });

test('the sweep covers TASK-093’s whole module list, each with an API read', () => {
  expect(PHASE_4_NODES.map((node) => node.segment).toSorted()).toEqual(
    Object.keys(API_READS).toSorted(),
  );
  for (const node of PHASE_4_NODES) {
    expect(node.built, node.segment).toBe(true);
    expect(node.permission, node.segment).not.toBeNull();
  }
  // Every business role grants something and denies something here, or the
  // grid would not be testing a split.
  expect(ROLES.length).toBeGreaterThanOrEqual(8);
});

async function h1(page: Page): Promise<string> {
  return (await page.getByRole('heading', { level: 1 }).first().textContent()) ?? '';
}

for (const role of ROLES) {
  test(`${role}: sidebar, every Phase-4 page and one API read per section follow the catalogue`, async ({
    page,
  }) => {
    test.setTimeout(420_000);
    test.skip(businessId === '', STACK_REQUIRED);
    const account = accounts.get(role) as Account;
    const held = permissionsForRoles([role]);
    await useSession(page, cookies.get(role) ?? []);
    /*
     * Each member browses from their own address, as real members do. Every
     * dashboard page makes several API reads, and they all leave this machine
     * from one address: eight roles walking ~26 pages each outrun the default
     * bucket (300 a minute per address) and the dashboard renders a throttled
     * membership read as "No such screen". The dashboard forwards the
     * browser's `X-Forwarded-For` and the API trusts one hop, so a
     * documentation-range address (RFC 5737) per role is a bucket per role.
     */
    await page.context().setExtraHTTPHeaders({
      'x-forwarded-for': `198.51.100.${ROLES.indexOf(role) + 10}`,
    });

    // 1. The seeded matrix is the catalogue's.
    const mine = await apiAs(account, '/me/businesses');
    expect(mine.status).toBe(200);
    const { items } = (await mine.json()) as {
      items: { id: string; permissions: string[] }[];
    };
    const here = items.find((item) => item.id === businessId);
    expect(here, 'the membership is listed').toBeDefined();
    expect([...(here?.permissions ?? [])].toSorted()).toEqual([...held].toSorted());

    // 2. The sidebar draws exactly what the catalogue grants.
    const root = `/b/${businessId}`;
    await page.goto(root);
    const sidebar = page.getByRole('navigation', { name: 'Dashboard sections' });
    await expect(sidebar).toBeVisible();
    const drawn = await sidebar
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
    const expected = NAV_NODES.filter((node) => canHere(held, node.permission)).map((node) =>
      node.segment.length === 0 ? root : `${root}/${node.segment}`,
    );
    expect(drawn.toSorted()).toEqual(expected.toSorted());

    // 3. Every Phase-4 page, drawn or refused.
    for (const node of PHASE_4_NODES) {
      for (const swept of pagesOf(node)) {
        const allowed = swept.anyOf.some((key) => held.includes(key));
        // oxlint-disable-next-line no-await-in-loop -- one tab, one page at a time.
        await page.goto(`${root}/${swept.path}`);
        const heading = page.getByRole('heading', { level: 1 }).first();
        // oxlint-disable-next-line no-await-in-loop -- the page must have rendered.
        await expect(heading).toBeVisible();
        // oxlint-disable-next-line no-await-in-loop -- read after it rendered.
        const title = await h1(page);
        if (allowed) {
          expect(title, `${role} opens /${swept.path}`).not.toContain('permission.');
          if (swept.path === 'money') {
            // No business sells tickets (q836): the page says so rather than
            // drawing a ticket half that could only ever be empty.
            // oxlint-disable-next-line no-await-in-loop -- this page, now.
            await expect(
              page.getByTestId('money-no-tickets').filter({ visible: true }),
            ).toBeVisible();
          }
          if (swept.tabs !== undefined) {
            const strip = page.getByTestId(swept.tabs.testId).filter({ visible: true });
            // oxlint-disable-next-line no-await-in-loop -- read the strip this page drew.
            const tabs = await strip
              .getByRole('link')
              .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
            const open = swept.tabs.paths
              .filter((tab) => tab.anyOf.some((key) => held.includes(key)))
              .map((tab) => `${root}/${tab.path}`);
            expect(tabs.toSorted(), `${role}'s tabs on /${swept.path}`).toEqual(open.toSorted());
          }
        } else {
          expect(title, `${role} is refused /${swept.path}`).toContain(swept.anyOf[0] ?? '#');
        }
      }
    }

    // 4. The API's own answer, one read per section.
    const reads = await Promise.all(
      PHASE_4_NODES.map(async (node) => ({
        node,
        status: (await apiAs(account, `/businesses/${businessId}/${API_READS[node.segment] ?? ''}`))
          .status,
      })),
    );
    for (const { node, status } of reads) {
      const allowed = canHere(held, node.permission);
      expect(status, `${role} → GET …/${API_READS[node.segment] ?? ''}`).toBe(allowed ? 200 : 403);
    }
  });
}
