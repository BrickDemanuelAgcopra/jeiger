/**
 * The Pro Network console, end to end (P100f · TASK-100f, `NET-1`; feature map
 * §27 row 2 "Network dashboard").
 *
 * > found a network, its profile (logo/header upload), groups (invite, remove;
 * > the group console's invitations to accept/decline and leave), admins,
 * > local organizers — with the capabilities granted and revoked; axe.
 *
 * ## The capability, revoked and granted
 *
 * `POST /networks` carries `@Requires('network.create')`: the `pro_networks`
 * flag (seeded off) and a plan cell no seed grants. The spec founds with the
 * flag off, then with the flag on and no cell, then with both — and reads the
 * sentence the form gives at each step, which is the pipeline's step and never
 * a plan's name. Both are put back as they were found.
 *
 * ## Two owners, two browsers
 *
 * Joining is consented to by both owners (q907): the founder invites from the
 * network console, and the other group's Primary Organizer answers from their
 * own group console, in a context of their own. The administrator's approval
 * goes through `POST /admin/networks/:id/decision` as an Enterprise Account
 * Manager — the §40 console is TASK-100g's, and that is the route it will post
 * to. Every outcome is asserted on the stored row, not only on the screen.
 */

import { AxeBuilder } from '@axe-core/playwright';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Cookie,
  type Page,
} from '@playwright/test';

import { collectCspViolations, describeViolations } from './support/csp';
import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpGroups,
  cleanUpNetworks,
  databaseIsLocal,
  networkGroupStatuses,
  networkRow,
  ONE_PIXEL_PNG,
  organizerPlanCell,
  seedOrganizer,
  seedStaff,
  setFlagState,
  setOrganizerPlanCell,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p100fnet';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NETWORK_NAME = `${PREFIX} Hikers ${UNIQUE}`;
const NETWORK_SLUG = `p100f-hikers-${UNIQUE}`;

interface Fixtures {
  readonly founder: Account;
  readonly other: Account;
  readonly manager: Account;
  readonly reviewer: Account;
  /** The founder's own group: an invitation from its Primary Organizer joins at once. */
  readonly groupA: { readonly id: string; readonly slug: string; readonly name: string };
  /** Another organizer's group, which has to answer. */
  readonly groupB: { readonly id: string; readonly slug: string; readonly name: string };
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;
let founderCookies: readonly Cookie[] = [];
let otherCookies: readonly Cookie[] = [];
let previousFlag = 'disabled';
let previousCell: unknown = null;
let networkId: string | undefined;

test.describe.configure({ mode: 'serial' });

/** Create and approve a group as its organizer, through the routes the consoles use. */
async function approvedGroup(
  owner: Account,
  reviewer: Account,
  label: string,
): Promise<Fixtures['groupA']> {
  const slug = `p100f-${label}-${UNIQUE}`;
  const name = `${PREFIX} ${label} ${UNIQUE}`;
  const created = await apiAs(owner, '/groups', {
    method: 'POST',
    body: { name, slug, membershipPolicy: 'open', photoRequired: false },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const group = (await created.json()) as { id: string; status: string };
  if (group.status === 'pending') {
    const decided = await apiAs(reviewer, `/admin/groups/${group.id}/decision`, {
      method: 'POST',
      body: { decision: 'approve', note: 'P100f acceptance run' },
    });
    expect(decided.status, await decided.clone().text()).toBeLessThan(300);
  }
  return { id: group.id, slug, name };
}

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
  const other = await seedOrganizer(`${PREFIX}other`);
  const reviewer = await seedStaff(`${PREFIX}rev`, 'community_manager');
  fixtures = {
    founder,
    other,
    reviewer,
    manager: await seedStaff(`${PREFIX}ent`, 'enterprise_account_manager'),
    groupA: await approvedGroup(founder, reviewer, 'a'),
    groupB: await approvedGroup(other, reviewer, 'b'),
  };

  previousCell = await organizerPlanCell('network.create');
  previousFlag = await setFlagState('pro_networks', 'disabled');
  await setOrganizerPlanCell('network.create', null, [founder.userId]);

  // One sign-in each for the whole file: the auth bucket is twenty a minute.
  founderCookies = await sessionCookies(browser, founder);
  otherCookies = await sessionCookies(browser, other);
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await setFlagState('pro_networks', previousFlag === 'enabled' ? 'enabled' : 'disabled');
  await setOrganizerPlanCell('network.create', previousCell, [
    fixtures.founder.userId,
    fixtures.other.userId,
  ]);
  await cleanUpNetworks(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);
});

async function asFounder(page: Page): Promise<void> {
  await useSession(page, founderCookies);
}

/** The other organizer, in a browser of their own. */
async function otherPage(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await context.addCookies([...otherCookies]);
  return { context, page: await context.newPage() };
}

/** React resets a form once its action settles — a refusal included — so fill every time. */
async function fillFounding(page: Page, slug?: string): Promise<void> {
  const form = page.getByTestId('network-create-form');
  await expect(async () => {
    await form.getByLabel(/^name$/iu).fill(NETWORK_NAME);
    await expect(form.getByLabel(/^name$/iu)).toHaveValue(NETWORK_NAME);
  }).toPass({ timeout: 30_000 });
  if (slug !== undefined) await form.getByLabel(/^address$/iu).fill(slug);
}

function membershipRow(page: Page, groupName: string): ReturnType<Page['getByTestId']> {
  return page.getByTestId('network-membership').filter({ hasText: groupName });
}

/* ------------------------------------------------------------------ found */

test('founding is refused at the flag, then at the plan, and lands pending once granted', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(180_000);
  await asFounder(page);

  await page.goto('/');
  await page.getByRole('link', { name: /found a pro network/iu }).click();
  await page.waitForURL('**/networks/new');

  // The flag off: the pipeline's first step.
  await fillFounding(page);
  await page.getByRole('button', { name: /found the network/iu }).click();
  await expect(page.getByText('Pro Networks are not available yet.')).toBeVisible({
    timeout: 30_000,
  });

  // The flag on, no plan cell: the plan step, worded without a plan's name.
  await setFlagState('pro_networks', 'enabled');
  await fillFounding(page);
  await page.getByRole('button', { name: /found the network/iu }).click();
  await expect(page.getByText(/does not include founding a Pro Network/iu)).toBeVisible({
    timeout: 30_000,
  });
  expect(await networkRow(NETWORK_SLUG)).toBeUndefined();

  // Granted.
  await setOrganizerPlanCell('network.create', true, [fixtures.founder.userId]);
  await fillFounding(page, NETWORK_SLUG);
  await page.getByRole('button', { name: /found the network/iu }).click();
  await page.waitForURL(/\/n\/[0-9a-f-]{36}$/u, { timeout: 60_000 });

  const stored = await networkRow(NETWORK_SLUG);
  expect(stored?.status).toBe('pending');
  networkId = stored?.id;
  await expect(page.getByTestId('network-status')).toContainText(/pending approval/iu);
  await expect(page.getByTestId('network-status')).toContainText(/only its admins can see it/iu);
});

/* ---------------------------------------------------------------- profile */

test('the profile saves, and a photo uploaded here becomes the logo', async ({ page }) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (networkId === undefined) return;
  test.setTimeout(180_000);
  await asFounder(page);

  await page.goto(`/n/${networkId}/profile`);
  const profile = page.getByTestId('network-profile-form');
  const description = `Trail groups across the region ${UNIQUE}`;
  await expect(async () => {
    await profile.getByLabel(/^description$/iu).fill(description);
    await expect(profile.getByLabel(/^description$/iu)).toHaveValue(description);
  }).toPass({ timeout: 30_000 });
  await profile.getByRole('button', { name: /^save$/iu }).click();
  await expect(profile.getByText(/^saved\.$/iu)).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await networkRow(NETWORK_SLUG))?.description).toBe(description);

  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: ONE_PIXEL_PNG,
  });
  const images = page.getByTestId('network-images-form');
  await expect
    .poll(async () => images.getByLabel(/^logo$/iu).count(), { timeout: 60_000 })
    .toBeGreaterThan(0);
  await images.getByLabel(/^logo$/iu).selectOption({ index: 1 });
  await images.getByRole('button', { name: /save logo and header/iu }).click();
  await expect(images.getByText(/logo and header saved/iu)).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => (await networkRow(NETWORK_SLUG))?.logoMediaId)
    .toMatch(/^[0-9a-f-]{36}$/u);
});

/* ------------------------------------------------------ approval and groups */

test('approved, it gathers groups: its own at once, another only when that owner says yes', async ({
  page,
  browser,
}) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (fixtures === undefined || networkId === undefined) return;
  test.setTimeout(240_000);

  const decided = await apiAs(fixtures.manager, `/admin/networks/${networkId}/decision`, {
    method: 'POST',
    body: { decision: 'approve', note: 'P100f acceptance run' },
  });
  expect(decided.status, await decided.clone().text()).toBeLessThan(300);

  await asFounder(page);
  await page.goto(`/n/${networkId}`);
  await expect(page.getByTestId('network-status')).toContainText(/approved/iu);

  // The founder's own group, named by the address of its page: joins at once.
  await page.goto(`/n/${networkId}/groups`);
  await page.getByLabel(/^group$/iu).fill(`https://jeiger.com/groups/${fixtures.groupA.slug}`);
  await page.getByRole('button', { name: /send invitation/iu }).click();
  await expect(membershipRow(page, fixtures.groupA.name)).toContainText(/member/iu, {
    timeout: 30_000,
  });

  // Another organizer's group, by id: waits on them.
  await page.getByLabel(/^group$/iu).fill(fixtures.groupB.id);
  await page.getByRole('button', { name: /send invitation/iu }).click();
  await expect(membershipRow(page, fixtures.groupB.name)).toContainText(/invited/iu, {
    timeout: 30_000,
  });

  // They decline in their own console…
  const other = await otherPage(browser);
  try {
    await other.page.goto(`/g/${fixtures.groupB.id}/manage`);
    const panel = other.page.getByTestId('group-network-panel');
    await expect(panel).toContainText(/not in a pro network/iu);
    await panel.getByRole('button', { name: `Decline ${NETWORK_NAME}` }).click();
    await expect(panel).toContainText(/no network is waiting/iu, { timeout: 30_000 });
  } finally {
    await other.context.close();
  }
  await page.reload();
  await expect(membershipRow(page, fixtures.groupB.name)).toContainText(/declined/iu);

  // …and accept a second invitation.
  await page.getByLabel(/^group$/iu).fill(fixtures.groupB.id);
  await page.getByRole('button', { name: /send invitation/iu }).click();
  await expect(
    membershipRow(page, fixtures.groupB.name).filter({ hasText: /invited/iu }),
  ).toHaveCount(1, { timeout: 30_000 });

  const again = await otherPage(browser);
  try {
    await again.page.goto(`/g/${fixtures.groupB.id}/manage`);
    const panel = again.page.getByTestId('group-network-panel');
    await panel.getByRole('button', { name: `Join ${NETWORK_NAME}` }).click();
    await expect(again.page.getByTestId('group-network-current')).toContainText(NETWORK_NAME, {
      timeout: 30_000,
    });
  } finally {
    await again.context.close();
  }

  expect(await networkGroupStatuses(networkId)).toEqual([
    { groupId: fixtures.groupA.id, status: 'active' },
    { groupId: fixtures.groupB.id, status: 'declined' },
    { groupId: fixtures.groupB.id, status: 'active' },
  ]);

  // B's Primary Organizer is now one of the network's local organizers.
  await page.goto(`/n/${networkId}/organizers`);
  const organizers = page.getByTestId('network-organizers');
  await expect(
    organizers.getByRole('row').filter({ hasText: fixtures.other.userId }),
  ).toContainText(fixtures.groupB.name);
});

/* ------------------------------------------------------------------ admins */

test('an admin is added from the suggestions and taken back, never the last one', async ({
  page,
}) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (fixtures === undefined || networkId === undefined) return;
  test.setTimeout(120_000);
  await asFounder(page);

  await page.goto(`/n/${networkId}/admins`);
  const roster = page.getByTestId('network-admin');
  await expect(roster).toHaveCount(1);
  await expect(roster).toContainText(/only admin/iu);

  await page.getByLabel(/account id/iu).fill(fixtures.other.userId);
  await page.getByRole('button', { name: /^add admin$/iu }).click();
  await expect(roster).toHaveCount(2, { timeout: 30_000 });

  const listed = await apiAs(fixtures.founder, `/networks/${networkId}/admins`);
  expect(((await listed.json()) as { userId: string }[]).map((entry) => entry.userId)).toContain(
    fixtures.other.userId,
  );

  await page.getByRole('button', { name: `Remove ${fixtures.other.userId} as admin` }).click();
  await expect(roster).toHaveCount(1, { timeout: 30_000 });
  await expect(roster).toContainText(fixtures.founder.userId);
});

/* ------------------------------------------------------------------- leave */

test('the group’s Primary Organizer takes it out of the network', async ({ page, browser }) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (fixtures === undefined || networkId === undefined) return;
  test.setTimeout(120_000);

  const other = await otherPage(browser);
  try {
    await other.page.goto(`/g/${fixtures.groupB.id}/manage`);
    const panel = other.page.getByTestId('group-network-panel');
    await panel.getByRole('button', { name: /^leave the network$/iu }).click();
    await expect(panel.getByRole('alert')).toBeVisible({ timeout: 30_000 });
    await panel.getByLabel(/take this group out of its network/iu).check();
    await panel.getByRole('button', { name: /^leave the network$/iu }).click();
    await expect(panel).toContainText(/not in a pro network/iu, { timeout: 30_000 });
  } finally {
    await other.context.close();
  }

  expect((await networkGroupStatuses(networkId)).at(-1)).toEqual({
    groupId: fixtures.groupB.id,
    status: 'left',
  });
  await asFounder(page);
  await page.goto(`/n/${networkId}/groups`);
  await expect(membershipRow(page, fixtures.groupB.name).filter({ hasText: /left/iu })).toHaveCount(
    1,
  );
});

/* -------------------------------------------------------------------- axe */

const SECTIONS = ['', '/profile', '/groups', '/admins', '/organizers', '/manage'] as const;

/*
 * One test per screen, each with the default budget (TASK-163, as `a11y.spec.ts`,
 * which says why), and WebKit runs axe in the page itself (`setLegacyMode`).
 */
test.describe('every network console screen, and the group’s network panel, has no axe or CSP violations', () => {
  const screens: readonly (readonly [
    string,
    (f: NonNullable<typeof fixtures>, id: string) => string,
  ])[] = [
    ['/', () => '/'],
    ['/networks/new', () => '/networks/new'],
    ...SECTIONS.map(
      (suffix) =>
        [
          `/n/:id${suffix}`,
          (_f: NonNullable<typeof fixtures>, id: string) => `/n/${id}${suffix}`,
        ] as const,
    ),
    ['/g/:groupA/manage', (f) => `/g/${f.groupA.id}/manage`],
  ];
  for (const [screen, routeOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
      if (fixtures === undefined || networkId === undefined) return;
      const route = routeOf(fixtures, networkId);
      const violations = await collectCspViolations(page);
      await asFounder(page);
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

/* ------------------------------------------------------------------- close */

test('closing needs the confirmation, then lets every group go', async ({ page }) => {
  test.skip(fixtures === undefined || networkId === undefined, skipReason ?? 'no network');
  if (fixtures === undefined || networkId === undefined) return;
  test.setTimeout(120_000);
  await asFounder(page);

  await page.goto(`/n/${networkId}/manage`);
  await page.getByRole('button', { name: /^close the network$/iu }).click();
  await expect(page.getByText(/tick the box to confirm/iu)).toBeVisible({ timeout: 30_000 });
  expect((await networkRow(NETWORK_SLUG))?.status).toBe('approved');

  await page.getByLabel(/cannot be undone/iu).check();
  await page.getByRole('button', { name: /^close the network$/iu }).click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: 60_000 });

  expect((await networkRow(NETWORK_SLUG))?.status).toBe('closed');
  expect((await networkGroupStatuses(networkId)).filter((row) => row.status === 'active')).toEqual(
    [],
  );
});
