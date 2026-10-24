/**
 * **Saved segments and campaigns, from the organizer console** (P100k ·
 * TASK-100k over P100e; `NET-1`'s "member segmentation & campaigns",
 * `NOT-1`; feature map §27 row 3, §32; ADR-140).
 *
 * With `broadcast_segments` **off**, a group's Segments section lists what is
 * saved and draws no builder, and its composer offers no saved segment. Switched
 * **on**, the organizer builds a segment with the live count (cross-checked
 * against the API's own count of the same rules), meets a refusal beside the
 * unfinished rule, saves it (stored rules asserted), opens and re-rules it,
 * and sends a campaign to it — stored as a `segment` broadcast with the rules
 * frozen. A Pro Network's builder adds "in these groups", lists its group, and
 * its composer offers members and segments, never picked people. Switched off
 * again, the segments stay listed, cannot be changed, and are deleted (the
 * confirmation required first). axe and CSP on every new screen.
 *
 * The fan-out is a queued job and is not walked here (P100e's integration
 * suite resolves frozen rules page by page); only the stored campaign is.
 * Every flag is put back as found.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Locator, type Page } from '@playwright/test';

import { collectCspViolations, describeViolations } from './support/csp';
import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpBroadcasts,
  cleanUpGroups,
  cleanUpNetworks,
  cleanUpSegments,
  databaseIsLocal,
  networkRow,
  seedAccount,
  seedOrganizer,
  seedStaff,
  organizerPlanCell,
  segmentCampaignRows,
  segmentRowsFor,
  setFlagState,
  setOrganizerPlanCell,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p100kseg';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NETWORK_SLUG = `p100k-net-${UNIQUE}`;
const FLAGS = ['pro_networks', 'organizer_broadcasts', 'broadcast_segments'] as const;

interface Fixtures {
  readonly founder: Account;
  readonly groupId: string;
  readonly groupName: string;
  readonly networkId: string;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;
let founderCookies: readonly Cookie[] = [];
const previousFlags = new Map<string, string>();
/** `network.create` on the organizer plan as this suite found it, to put back. */
let previousNetworkCell: unknown;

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
  const members = [await seedAccount(`${PREFIX}ana`), await seedAccount(`${PREFIX}ben`)];
  const reviewer = await seedStaff(`${PREFIX}rev`, 'community_manager');
  const manager = await seedStaff(`${PREFIX}ent`, 'enterprise_account_manager');

  const flags = await Promise.all(FLAGS.map(async (key) => setFlagState(key, 'disabled')));
  FLAGS.forEach((key, index) => previousFlags.set(key, flags[index] ?? 'disabled'));
  await setFlagState('pro_networks', 'enabled');
  await setFlagState('organizer_broadcasts', 'enabled');
  // `entitlements` ships empty, so founding the network is refused `plan` on a
  // fresh database (CI, TASK-108g) — network-sections grants the same cell.
  previousNetworkCell = await organizerPlanCell('network.create');
  await setOrganizerPlanCell('network.create', true, [founder.userId]);

  const groupName = `${PREFIX} Canal Walkers ${UNIQUE}`;
  const created = await apiAs(founder, '/groups', {
    method: 'POST',
    body: {
      name: groupName,
      slug: `p100k-group-${UNIQUE}`,
      membershipPolicy: 'open',
      photoRequired: false,
    },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const group = (await created.json()) as { id: string; status: string };
  if (group.status === 'pending') {
    const decided = await apiAs(reviewer, `/admin/groups/${group.id}/decision`, {
      method: 'POST',
      body: { decision: 'approve', note: 'P100k acceptance run' },
    });
    expect(decided.status, await decided.clone().text()).toBeLessThan(300);
  }
  const joins = await Promise.all(
    members.map(async (member) =>
      apiAs(member, `/groups/${group.id}/members`, { method: 'POST', body: {} }),
    ),
  );
  for (const joined of joins) expect(joined.status).toBe(201);

  const founded = await apiAs(founder, '/networks', {
    method: 'POST',
    body: { name: `${PREFIX} Runners ${UNIQUE}`, slug: NETWORK_SLUG },
  });
  expect(founded.status, await founded.clone().text()).toBe(201);
  const networkId = (await networkRow(NETWORK_SLUG))?.id;
  expect(networkId).toBeDefined();
  const approved = await apiAs(manager, `/admin/networks/${networkId ?? ''}/decision`, {
    method: 'POST',
    body: { decision: 'approve', note: 'P100k acceptance run' },
  });
  expect(approved.status, await approved.clone().text()).toBeLessThan(300);
  const invited = await apiAs(founder, `/networks/${networkId ?? ''}/groups`, {
    method: 'POST',
    body: { groupId: group.id },
  });
  expect(invited.status, await invited.clone().text()).toBeLessThan(300);

  fixtures = { founder, groupId: group.id, groupName, networkId: networkId ?? '' };
  founderCookies = await sessionCookies(browser, founder);
});

test.afterAll(async () => {
  if (fixtures !== undefined) {
    const subjects = [fixtures.groupId, fixtures.networkId];
    await cleanUpBroadcasts(subjects);
    await cleanUpSegments(subjects);
  }
  await Promise.all(
    [...previousFlags].map(async ([key, state]) =>
      setFlagState(key, state === 'enabled' ? 'enabled' : 'disabled'),
    ),
  );
  await setOrganizerPlanCell('network.create', previousNetworkCell ?? null, []);
  await cleanUpNetworks(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);
});

async function asFounder(page: Page): Promise<void> {
  await useSession(page, founderCookies);
}

/** Fill a box until it holds the value — a hydrating page can drop the first keystrokes. */
async function fillTill(
  page: Page,
  testId: string,
  value: string,
  within?: Locator,
): Promise<void> {
  const box = (within ?? page).getByTestId(testId);
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass({ timeout: 30_000 });
}

/* ------------------------------------------------------------ switched off */

test('with saved segments off, a group lists them, draws no builder, and its composer offers none', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  await asFounder(page);

  await page.goto(`/g/${fixtures.groupId}`);
  await expect(
    page.getByRole('navigation').getByRole('link', { name: /^segments$/iu }),
  ).toBeVisible();

  await page.goto(`/g/${fixtures.groupId}/segments`);
  await expect(page.getByTestId('segments-off')).toBeVisible();
  await expect(page.getByTestId('segment-builder')).toHaveCount(0);
  await expect(page.getByText(/no segments are saved here yet/iu)).toBeVisible();

  await page.goto(`/g/${fixtures.groupId}/broadcasts`);
  await expect(page.getByTestId('group-broadcast-composer')).toBeVisible();
  await expect(page.getByTestId('broadcast-audience-segment')).toHaveCount(0);
});

/* ---------------------------------------------------------- a group's */

test('switched on, a group’s segment is built with a live count, refused beside its rule, then saved', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  test.setTimeout(120_000);
  await setFlagState('broadcast_segments', 'enabled');
  await asFounder(page);

  await page.goto(`/g/${fixtures.groupId}/segments`);
  const builder = page.getByTestId('segment-builder');
  await expect(builder).toBeVisible({ timeout: 30_000 });
  // A group's builder has no "in these groups" rule; a network's does.
  await expect(builder.getByTestId('segment-rule-group')).toHaveCount(0);
  await expect(builder.getByTestId('segment-count')).toContainText(/tick a rule/iu);

  await fillTill(page, 'segment-name', 'New this month');
  await builder.getByTestId('segment-use-joined_within').check();
  await fillTill(page, 'segment-joined-days', '30');

  // The live count is the API's answer to the same rules.
  const expected = await apiAs(fixtures.founder, '/broadcast-segments/count', {
    method: 'POST',
    body: {
      subjectType: 'group',
      subjectId: fixtures.groupId,
      rules: [{ kind: 'joined_within', days: 30 }],
    },
  });
  expect(expected.status, await expected.clone().text()).toBe(200);
  const { count, population } = (await expected.json()) as { count: number; population: number };
  expect(count).toBeGreaterThanOrEqual(2);
  await expect(builder.getByTestId('segment-count')).toHaveAttribute('data-count', String(count), {
    timeout: 30_000,
  });
  await expect(builder.getByTestId('segment-count')).toContainText(`of ${String(population)} now`);

  // Topics are drawn from the interests catalogue, with the public-only caveat.
  await builder.getByTestId('segment-use-topics').check();
  await expect(builder.getByTestId('segment-interests')).toContainText(/shows publicly/iu);
  await builder.getByTestId('segment-use-topics').uncheck();

  // An unfinished rule is refused beside that rule, and nothing is stored.
  await builder.getByTestId('segment-use-attended').check();
  await builder.getByTestId('segment-attended-days').fill('');
  // Filled again now the page has hydrated: WebKit can hydrate after the first fill and clear it.
  await fillTill(page, 'segment-name', 'New this month');
  await builder.getByTestId('segment-save').click();
  await expect(builder.getByTestId('segment-rule-attended').getByRole('alert')).toHaveText(
    /give a number of days/iu,
    { timeout: 30_000 },
  );
  expect(await segmentRowsFor(fixtures.groupId)).toEqual([]);

  await builder.getByTestId('segment-use-attended').uncheck();
  await fillTill(page, 'segment-name', 'New this month');
  await builder.getByTestId('segment-save').click();
  await expect(page.getByTestId('segment-done')).toContainText(/saved/iu, { timeout: 30_000 });
  await expect(page.getByTestId('segment-row')).toHaveCount(1);
  await expect(page.getByTestId('segment-row')).toContainText('Joined in the last 30 days');
  const rows = await segmentRowsFor(fixtures.groupId);
  expect(rows.map(({ name, rules }) => ({ name, rules }))).toEqual([
    { name: 'New this month', rules: [{ kind: 'joined_within', days: 30 }] },
  ]);
});

test('a saved segment opens with its count, and is renamed and re-ruled', async ({ page }) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  test.setTimeout(120_000);
  await asFounder(page);

  await page.goto(`/g/${fixtures.groupId}/segments`);
  await page.getByRole('link', { name: 'New this month' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New this month' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('segment-saved-count')).toContainText(/matches \d+ members? of/iu);

  // Next keeps the list's route mounted, hidden, after a client navigation: its builder too.
  const builder = page.getByTestId('segment-builder').filter({ visible: true });
  await expect(builder.getByTestId('segment-use-joined_within')).toBeChecked();
  await fillTill(page, 'segment-name', 'New this fortnight', builder);
  await fillTill(page, 'segment-joined-days', '14', builder);
  await builder.getByTestId('segment-save').click();
  await expect(page.getByTestId('segment-done')).toContainText(/saved/iu, { timeout: 30_000 });
  const rows = await segmentRowsFor(fixtures.groupId);
  expect(rows.map(({ name, rules }) => ({ name, rules }))).toEqual([
    { name: 'New this fortnight', rules: [{ kind: 'joined_within', days: 14 }] },
  ]);
});

test('a campaign is a broadcast to the segment, stored with its rules frozen', async ({ page }) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  test.setTimeout(120_000);
  await asFounder(page);
  const [segment] = await segmentRowsFor(fixtures.groupId);
  expect(segment).toBeDefined();

  await page.goto(`/g/${fixtures.groupId}/broadcasts`);
  const composer = page.getByTestId('group-broadcast-composer');
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await composer.getByTestId('broadcast-audience-segment').check();
  await expect(composer.getByTestId('broadcast-send')).toBeDisabled();
  await composer.getByTestId('broadcast-segment').selectOption({ label: 'New this fortnight' });
  await expect(composer.getByTestId('broadcast-count-segment')).toHaveText(
    /^\d+ (person|people)$/u,
    {
      timeout: 30_000,
    },
  );

  const title = `Welcome, newcomers ${UNIQUE}`;
  await expect(async () => {
    await composer.getByTestId('broadcast-title').fill(title);
    await composer.getByTestId('broadcast-body').fill('A walk for everybody new this fortnight.');
    await expect(composer.getByTestId('broadcast-title')).toHaveValue(title);
  }).toPass({ timeout: 30_000 });
  await composer.getByTestId('broadcast-send').click();
  await expect(page.getByTestId('broadcast-sent')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('broadcast-campaign').filter({ hasText: title })).toContainText(
    /a saved segment/iu,
  );

  expect(await segmentCampaignRows(fixtures.groupId)).toEqual([
    { segmentId: segment?.id, rules: [{ kind: 'joined_within', days: 14 }] },
  ]);
});

/* -------------------------------------------------------- a network's */

test('a network’s builder picks some of its groups, and its composer offers members and segments only', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  test.setTimeout(150_000);
  await asFounder(page);

  await page.goto(`/n/${fixtures.networkId}/segments`);
  const builder = page.getByTestId('segment-builder');
  await expect(builder).toBeVisible({ timeout: 30_000 });
  // A ticked rule drawing its boxes proves the page has hydrated; the name is filled after it.
  await builder.getByTestId('segment-use-group').check();
  await builder.getByTestId('segment-groups').getByLabel(fixtures.groupName).check();
  await fillTill(page, 'segment-name', 'Canal walkers');
  await expect(builder.getByTestId('segment-count')).toHaveAttribute('data-count', /^\d+$/u, {
    timeout: 30_000,
  });
  await builder.getByTestId('segment-save').click();
  await expect(page.getByTestId('segment-done')).toContainText(/saved/iu, { timeout: 30_000 });
  await expect(page.getByTestId('segment-row')).toContainText(`Active in ${fixtures.groupName}`);
  const [segment] = await segmentRowsFor(fixtures.networkId);
  expect(segment?.rules).toEqual([{ kind: 'group', groupIds: [fixtures.groupId] }]);

  await page.goto(`/n/${fixtures.networkId}/broadcasts`);
  const composer = page.getByTestId('network-broadcast-composer');
  await expect(composer).toBeVisible({ timeout: 30_000 });
  await expect(composer.getByTestId('broadcast-audience-custom')).toHaveCount(0);
  await composer.getByTestId('broadcast-audience-segment').check();
  await composer.getByTestId('broadcast-segment').selectOption({ label: 'Canal walkers' });
  await expect(composer.getByTestId('broadcast-count-segment')).toHaveText(
    /^\d+ (person|people)$/u,
    {
      timeout: 30_000,
    },
  );
  const title = `Canal night ${UNIQUE}`;
  await expect(async () => {
    await composer.getByTestId('broadcast-title').fill(title);
    await composer.getByTestId('broadcast-body').fill('Every canal walker, one evening.');
    await expect(composer.getByTestId('broadcast-title')).toHaveValue(title);
  }).toPass({ timeout: 30_000 });
  await composer.getByTestId('broadcast-send').click();
  await expect(page.getByTestId('broadcast-sent')).toBeVisible({ timeout: 60_000 });
  expect(await segmentCampaignRows(fixtures.networkId)).toEqual([
    { segmentId: segment?.id, rules: [{ kind: 'group', groupIds: [fixtures.groupId] }] },
  ]);
});

/* ------------------------------------------------------------- a11y, CSP */

/** The first segment the owner holds, read where the screen needs one. */
async function firstSegment(ownerId: string): Promise<string> {
  return (await segmentRowsFor(ownerId))[0]?.id ?? '';
}

/*
 * One test per screen, each with the default budget (TASK-163, as `a11y.spec.ts`,
 * which says why), and WebKit runs axe in the page itself (`setLegacyMode`).
 */
test.describe('every segment screen passes axe and draws nothing CSP refuses', () => {
  type Ready = NonNullable<typeof fixtures>;
  const screens: readonly (readonly [string, (f: Ready) => Promise<string>])[] = [
    ['/g/:id/segments', async (f) => `/g/${f.groupId}/segments`],
    [
      '/g/:id/segments/:segment',
      async (f) => `/g/${f.groupId}/segments/${await firstSegment(f.groupId)}`,
    ],
    ['/n/:id/segments', async (f) => `/n/${f.networkId}/segments`],
    [
      '/n/:id/segments/:segment',
      async (f) => `/n/${f.networkId}/segments/${await firstSegment(f.networkId)}`,
    ],
    ['/g/:id/broadcasts', async (f) => `/g/${f.groupId}/broadcasts`],
  ];
  for (const [screen, routeOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
      if (fixtures === undefined) return;
      const route = await routeOf(fixtures);
      const violations = await collectCspViolations(page);
      await asFounder(page);
      await page.goto(route, { waitUntil: 'networkidle' });
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      if (route.endsWith('/broadcasts')) {
        // The segment picker drawn, with its count.
        await page.getByTestId('broadcast-audience-segment').check();
      }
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

/* ---------------------------------------------------------- off again */

test('switched off again, segments stay listed, cannot be changed, and are deleted with a confirmation', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  test.setTimeout(120_000);
  await setFlagState('broadcast_segments', 'disabled');
  await asFounder(page);
  const [segment] = await segmentRowsFor(fixtures.groupId);

  await page.goto(`/g/${fixtures.groupId}/segments`);
  await expect(page.getByTestId('segments-off')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('segment-row')).toHaveCount(1);

  await page.goto(`/g/${fixtures.groupId}/segments/${segment?.id ?? ''}`);
  await expect(page.getByTestId('segments-off')).toContainText(/cannot be changed or counted/iu);
  await expect(page.getByTestId('segment-builder')).toHaveCount(0);
  await expect(page.getByTestId('segment-saved-count')).toHaveCount(0);

  await page.getByTestId('segment-delete').click();
  await expect(page.getByText(/tick the box to confirm/iu)).toBeVisible({ timeout: 30_000 });
  expect(await segmentRowsFor(fixtures.groupId)).toHaveLength(1);

  await page.getByTestId('segment-delete-confirm').click();
  await page.getByTestId('segment-delete').click();
  await expect(page.getByTestId('segment-done')).toContainText(/deleted/iu, { timeout: 30_000 });
  expect(await segmentRowsFor(fixtures.groupId)).toEqual([]);
  // The campaign keeps its frozen rules; its segment is gone.
  expect(await segmentCampaignRows(fixtures.groupId)).toEqual([
    { segmentId: null, rules: [{ kind: 'joined_within', days: 14 }] },
  ]);

  await page.goto(`/g/${fixtures.groupId}/broadcasts`);
  await expect(page.getByTestId('group-broadcast-composer')).toBeVisible();
  await expect(page.getByTestId('broadcast-audience-segment')).toHaveCount(0);
});
