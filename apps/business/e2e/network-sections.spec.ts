/**
 * The Pro Network console's broadcasts, sponsors, analytics and developer
 * sections, end to end (P100i · TASK-100i, `NET-1`, `NOT-1`, `ANA-1`, `MON-2`;
 * feature map §27 row 2, §25 row 5, §32, §36).
 *
 * > Playwright per section; axe.
 *
 * Each section is walked with what gates it **revoked, then granted** — the
 * screen reads the sentence the pipeline's step gives, never a plan's name —
 * and every outcome is asserted on the stored row:
 *
 * - **broadcasts**: a pending network has nobody to address; approved, with
 *   `organizer_broadcasts` off, a sentence; on, the network's members once
 *   each, a send stored as a `network` broadcast, and the member CSV;
 * - **sponsors**: `can('sponsors')` refused, then granted — a sponsor added
 *   with a photo uploaded to the network's own gallery lands `pending`, then
 *   is removed;
 * - **analytics**: the network dashboard, and its CSV behind `analytics.pro`;
 * - **developer**: `api.access` on the **founder's** plan refused, then an
 *   application and a key — offered no `leads:read` — on a network owner, and
 *   a Network Admin choosing to pay.
 *
 * The network is founded and approved through the API (P100f's spec walks
 * those screens). Every flag and plan cell is put back as it was found.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { collectCspViolations, describeViolations } from './support/csp';
import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  broadcastRowsFor,
  cleanUp,
  cleanUpGroups,
  cleanUpNetworks,
  cleanUpNetworkSections,
  databaseIsLocal,
  networkApiRows,
  networkRow,
  networkSponsorRows,
  ONE_PIXEL_PNG,
  organizerPlanCell,
  putApiTierOnSale,
  seedAccount,
  seedOrganizer,
  seedStaff,
  setFlagState,
  setOrganizerPlanCell,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p100inet';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NETWORK_NAME = `${PREFIX} Runners ${UNIQUE}`;
const NETWORK_SLUG = `p100i-runners-${UNIQUE}`;

/** The cells this spec writes on the organizer plan, as it found them. */
const CELLS = ['network.create', 'sponsors', 'analytics.pro', 'api.access'] as const;
// `sponsors` too: it ships off like every flag, and the sponsor test passed only
// on a database where an earlier run had left it on (TASK-108g).
const FLAGS = ['pro_networks', 'organizer_broadcasts', 'sponsors'] as const;

interface Fixtures {
  readonly founder: Account;
  readonly member: Account;
  readonly manager: Account;
  readonly groupId: string;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;
let founderCookies: readonly Cookie[] = [];
let networkId: string | undefined;
const previousCells = new Map<string, unknown>();
const previousFlags = new Map<string, string>();

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }

  await cleanUpNetworks(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);

  const founder = await seedOrganizer(`${PREFIX}founder`);
  const member = await seedAccount(`${PREFIX}member`);
  const reviewer = await seedStaff(`${PREFIX}rev`, 'community_manager');
  const manager = await seedStaff(`${PREFIX}ent`, 'enterprise_account_manager');

  // Every cell's and flag's old value is the one to put back.
  const cells = await Promise.all(CELLS.map(async (key) => organizerPlanCell(key)));
  CELLS.forEach((key, index) => previousCells.set(key, cells[index]));
  const flags = await Promise.all(FLAGS.map(async (key) => setFlagState(key, 'disabled')));
  FLAGS.forEach((key, index) => previousFlags.set(key, flags[index] ?? 'disabled'));
  await setFlagState('pro_networks', 'enabled');
  await setFlagState('sponsors', 'enabled');
  await Promise.all(
    (['sponsors', 'analytics.pro', 'api.access'] as const).map(async (key) =>
      setOrganizerPlanCell(key, null, [founder.userId]),
    ),
  );
  await setOrganizerPlanCell('network.create', true, [founder.userId]);

  // The founder's own group, approved, with one other member to address.
  const created = await apiAs(founder, '/groups', {
    method: 'POST',
    body: {
      name: `${PREFIX} group ${UNIQUE}`,
      slug: `p100i-group-${UNIQUE}`,
      membershipPolicy: 'open',
      photoRequired: false,
    },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const group = (await created.json()) as { id: string; status: string };
  if (group.status === 'pending') {
    const decided = await apiAs(reviewer, `/admin/groups/${group.id}/decision`, {
      method: 'POST',
      body: { decision: 'approve', note: 'P100i acceptance run' },
    });
    expect(decided.status, await decided.clone().text()).toBeLessThan(300);
  }
  const joined = await apiAs(member, `/groups/${group.id}/members`, { method: 'POST', body: {} });
  expect(joined.status, await joined.clone().text()).toBe(201);

  // Founded through the route the console's form posts to (P100f walks the form).
  const founded = await apiAs(founder, '/networks', {
    method: 'POST',
    body: { name: NETWORK_NAME, slug: NETWORK_SLUG },
  });
  expect(founded.status, await founded.clone().text()).toBe(201);
  networkId = (await networkRow(NETWORK_SLUG))?.id;

  fixtures = { founder, member, manager, groupId: group.id };
  founderCookies = await sessionCookies(browser, founder);
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  const founderId = fixtures.founder.userId;
  await Promise.all([
    ...[...previousFlags].map(async ([key, state]) =>
      setFlagState(key, state === 'enabled' ? 'enabled' : 'disabled'),
    ),
    ...[...previousCells].map(async ([key, value]) =>
      setOrganizerPlanCell(key, value, [founderId]),
    ),
  ]);
  await cleanUpNetworkSections(PREFIX, networkId === undefined ? [] : [networkId]);
  await cleanUpNetworks(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);
});

async function asFounder(page: Page): Promise<void> {
  await useSession(page, founderCookies);
}

/* ------------------------------------------------------------ while pending */

test('a pending network draws the four sections, and neither broadcasts nor starts an API application', async ({
  page,
}) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (networkId === undefined) return;
  test.setTimeout(120_000);
  await asFounder(page);

  await page.goto(`/n/${networkId}`);
  const nav = page.getByRole('navigation', { name: /network sections/iu });
  await Promise.all(
    [/^broadcasts$/iu, /^sponsors$/iu, /^analytics$/iu, /^developer$/iu].map(async (name) =>
      expect(nav.getByRole('link', { name })).toBeVisible(),
    ),
  );

  await page.goto(`/n/${networkId}/broadcasts`);
  await expect(page.getByTestId('broadcasts-not-approved')).toBeVisible();

  await page.goto(`/n/${networkId}/developer`);
  await expect(page.getByTestId('application-start-refused')).toHaveAttribute(
    'data-refusal',
    'access:plan',
  );
  await expect(page.getByTestId('application-start-refused')).toContainText(
    /approved the network and while its founder’s plan includes it/iu,
  );
  // A network has no Webhooks tab.
  await expect(page.getByTestId('developer-tab-webhooks')).toHaveCount(0);
  await expect(page.getByTestId('developer-tab-billing')).toBeVisible();
});

/* ------------------------------------------------------------- broadcasts */

test('approved, it broadcasts to its groups’ members once the switch is on, and exports them', async ({
  page,
}) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (fixtures === undefined || networkId === undefined) return;
  test.setTimeout(180_000);

  const decided = await apiAs(fixtures.manager, `/admin/networks/${networkId}/decision`, {
    method: 'POST',
    body: { decision: 'approve', note: 'P100i acceptance run' },
  });
  expect(decided.status, await decided.clone().text()).toBeLessThan(300);
  const invited = await apiAs(fixtures.founder, `/networks/${networkId}/groups`, {
    method: 'POST',
    body: { groupId: fixtures.groupId },
  });
  expect(invited.status, await invited.clone().text()).toBeLessThan(300);

  await asFounder(page);
  await page.goto(`/n/${networkId}/broadcasts`);
  await expect(page.getByTestId('broadcasts-off')).toBeVisible();
  await expect(page.getByTestId('broadcast-export-members')).toHaveCount(0);

  await setFlagState('organizer_broadcasts', 'enabled');
  await page.reload();
  const composer = page.getByTestId('network-broadcast-composer');
  await expect(composer).toBeVisible({ timeout: 30_000 });
  // One audience: everybody in the groups, once each — no picked segment.
  await expect(composer.getByTestId('broadcast-audience-custom')).toHaveCount(0);
  await expect(composer.getByTestId('broadcast-count-members')).toHaveText(
    /^\d+ (person|people)$/u,
  );

  const title = `Season opener ${UNIQUE}`;
  await expect(async () => {
    await composer.getByTestId('broadcast-title').fill(title);
    await composer.getByTestId('broadcast-body').fill('Every group, one evening.');
    await expect(composer.getByTestId('broadcast-title')).toHaveValue(title);
  }).toPass({ timeout: 30_000 });
  await composer.getByTestId('broadcast-send').click();
  await expect(page.getByTestId('broadcast-sent')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('broadcast-campaigns')).toContainText(title);

  const rows = await broadcastRowsFor(networkId);
  expect(rows.map((row) => row.audience)).toEqual(['members']);

  const href = await page.getByTestId('broadcast-export-members').getAttribute('href');
  expect(href).toBe(`/api/broadcasts/export?networkId=${networkId}`);
  const download = await page.request.get(href ?? '');
  expect(download.status()).toBe(200);
  expect(download.headers()['content-disposition']).toBe(
    `attachment; filename="network-${networkId}-members.csv"`,
  );
  expect(await download.text()).toContain(fixtures.member.userId);
});

/* --------------------------------------------------------------- sponsors */

test('a sponsor is refused at the plan, then added from the network’s own photo and removed', async ({
  page,
}) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (fixtures === undefined || networkId === undefined) return;
  test.setTimeout(180_000);
  await asFounder(page);

  await page.goto(`/n/${networkId}/sponsors`);
  await expect(page.getByTestId('network-sponsors-refused')).toContainText(
    /does not include adding or changing sponsors/iu,
  );

  await setOrganizerPlanCell('sponsors', true, [fixtures.founder.userId]);
  await page.reload();
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: ONE_PIXEL_PNG,
  });
  const name = `Riverside Coffee ${UNIQUE}`;
  await expect
    .poll(async () => page.getByLabel(/^logo$/iu).count(), { timeout: 60_000 })
    .toBeGreaterThan(0);
  await expect(async () => {
    await page.getByLabel(/^name$/iu).fill(name);
    await expect(page.getByLabel(/^name$/iu)).toHaveValue(name);
  }).toPass({ timeout: 30_000 });
  await page.getByLabel(/^logo$/iu).selectOption({ index: 1 });
  await page.getByRole('button', { name: /^add sponsor$/iu }).click();
  await expect(page.getByText(/sent for approval/iu)).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => networkSponsorRows(networkId ?? ''))
    .toEqual([{ name, status: 'pending' }]);

  const row = page.getByTestId('network-sponsors').getByRole('listitem').filter({ hasText: name });
  await expect(row).toContainText(/waiting for approval/iu);
  await row.getByRole('button', { name: /^remove$/iu }).click();
  await expect
    .poll(async () => (await networkSponsorRows(networkId ?? '')).map((entry) => entry.status), {
      timeout: 30_000,
    })
    .not.toContain('pending');
});

/* -------------------------------------------------------------- analytics */

test('the network dashboard draws, and its CSV waits on analytics.pro', async ({ page }) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (fixtures === undefined || networkId === undefined) return;
  test.setTimeout(120_000);
  await asFounder(page);

  await page.goto(`/n/${networkId}/analytics`);
  await expect(page.getByRole('heading', { level: 1, name: /network analytics/iu })).toBeVisible();
  await expect(page.getByTestId('analytics-export-upgrade')).toBeVisible();
  await expect(page.getByTestId('analytics-export')).toHaveCount(0);

  await setOrganizerPlanCell('analytics.pro', true, [fixtures.founder.userId]);
  await page.reload();
  const link = page.getByTestId('analytics-export');
  await expect(link).toBeVisible({ timeout: 30_000 });
  const href = await link.getAttribute('href');
  expect(href).toMatch(
    new RegExp(`^/api/analytics/export\\?subject=network&id=${networkId}&`, 'u'),
  );
  const download = await page.request.get(href ?? '');
  expect(download.status(), await download.text()).toBe(200);
  expect(download.headers()['content-disposition']).toMatch(
    new RegExp(`filename="network-${networkId}-analytics-`, 'u'),
  );
});

/* -------------------------------------------------------------- developer */

test('on the founder’s plan, an application and a key without leads; an admin chooses to pay', async ({
  page,
}) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (fixtures === undefined || networkId === undefined) return;
  test.setTimeout(180_000);
  await putApiTierOnSale(PREFIX);
  await asFounder(page);

  await page.goto(`/n/${networkId}/developer`);
  await expect(page.getByTestId('application-start-refused')).toHaveAttribute(
    'data-refusal',
    'access:plan',
  );

  await setOrganizerPlanCell('api.access', { limit: 5, period: 'monthly' }, [
    fixtures.founder.userId,
  ]);
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId('application-create')).toBeVisible();
  }).toPass({ timeout: 90_000 });

  const appName = `Trail feed ${UNIQUE}`;
  const create = page.getByTestId('application-create');
  await expect(async () => {
    await create.getByTestId('application-name').fill(appName);
    await expect(create.getByTestId('application-name')).toHaveValue(appName);
  }).toPass({ timeout: 30_000 });
  await create.getByTestId('application-plan').selectOption({ label: `${PREFIX} Starter` });
  await create.getByTestId('application-save').click();
  await page.waitForURL(new RegExp(`/n/${networkId}/developer/[0-9a-f-]{36}\\?done=`, 'u'), {
    timeout: 60_000,
  });

  // The tier sells leads; a network is never offered them.
  const key = page.getByTestId('key-create');
  await expect(key.getByTestId('key-create-scope-places:read')).toBeVisible();
  await expect(key.getByTestId('key-create-scope-events:read')).toBeVisible();
  await expect(key.getByTestId('key-create-scope-leads:read')).toHaveCount(0);
  await expect(async () => {
    await key.getByTestId('key-create-name').fill('Website');
    await expect(key.getByTestId('key-create-name')).toHaveValue('Website');
  }).toPass({ timeout: 30_000 });
  // Every offered scope is ticked by default: the tier's, less leads.
  await expect(key.getByTestId('key-create-scope-places:read')).toBeChecked();
  await key.getByTestId('key-create-submit').click();
  await expect(page.getByTestId('key-secret-value')).toBeVisible({ timeout: 30_000 });

  const stored = await networkApiRows(networkId);
  expect(stored.map(({ name, businessId }) => ({ name, businessId }))).toEqual([
    { name: appName, businessId: null },
  ]);
  expect([...(stored[0]?.scopes ?? [])].toSorted()).toEqual(['events:read', 'places:read']);

  await page.getByTestId('developer-tab-billing').filter({ visible: true }).click();
  await page.waitForURL(`**/n/${networkId}/developer/billing`);
  await expect(page.getByTestId('api-payer-who').filter({ visible: true })).toContainText(
    /nobody yet/iu,
  );
  await page.getByTestId('api-become-payer').filter({ visible: true }).click();
  await expect(page.getByTestId('developer-done').filter({ visible: true })).toHaveAttribute(
    'data-outcome',
    'billing',
    {
      timeout: 30_000,
    },
  );
  await expect(page.getByTestId('api-payer-who').filter({ visible: true })).toHaveText(/^you$/iu);
});

/* -------------------------------------------------------------------- axe */

/*
 * One test per screen, each with the default budget (TASK-163, as `a11y.spec.ts`,
 * which says why), and WebKit runs axe in the page itself (`setLegacyMode`). The
 * application's page is read from the list, so its test finds it first; with no
 * application there is nothing to sweep, as before.
 */
test.describe('every new network section has no axe or CSP violations', () => {
  const screens: readonly (readonly [
    string,
    (page: Page, id: string) => Promise<string | undefined>,
  ])[] = [
    ['/n/:id/broadcasts', async (_page, id) => `/n/${id}/broadcasts`],
    ['/n/:id/sponsors', async (_page, id) => `/n/${id}/sponsors`],
    ['/n/:id/analytics', async (_page, id) => `/n/${id}/analytics`],
    ['/n/:id/developer', async (_page, id) => `/n/${id}/developer`],
    ['/n/:id/developer/plans', async (_page, id) => `/n/${id}/developer/plans`],
    ['/n/:id/developer/billing', async (_page, id) => `/n/${id}/developer/billing`],
    ['the first API application', networkApplicationPath],
  ];
  for (const [screen, routeOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
      if (networkId === undefined) return;
      await asFounder(page);
      const route = await routeOf(page, networkId);
      if (route === undefined) return;
      const violations = await collectCspViolations(page);
      await page.goto(route, { waitUntil: 'networkidle' });
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      const { violations: axe } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(
        axe.map(
          (violation) => `${violation.id}: ${violation.nodes.map((node) => node.html).join(' | ')}`,
        ),
        route,
      ).toEqual([]);
      expect(violations, describeViolations(route, violations)).toEqual([]);
    });
  }
});

/** The first application's own page, read from the list the founder sees. */
async function networkApplicationPath(page: Page, id: string): Promise<string | undefined> {
  await page.goto(`/n/${id}/developer`);
  const link = page.locator('[data-testid^="application-link-"]').first();
  return (await link.count()) === 0 ? undefined : ((await link.getAttribute('href')) ?? undefined);
}
