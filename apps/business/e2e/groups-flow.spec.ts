/**
 * P51's acceptance criterion, end to end, across both apps:
 *
 * > create group → pending → admin approves → member joins with answers →
 * > posts discussion.
 *
 * ## Two apps, one story
 *
 * The organizer half runs in this app (the dashboard, `baseURL`); the member
 * half runs in `apps/web` at `WEB_E2E_BASE_URL`, in its own browser context
 * with its own cookies — two people on two sites, which is what the criterion
 * describes. The spec skips with instructions when the consumer app is not
 * serving, the same posture every spec here takes towards the API.
 *
 * ## What goes through a browser, and what does not
 *
 * **Creating the group, its membership question, the approval-queue decision
 * on the member's request, joining with an answer, and posting the discussion**
 * all go through the forms this task built. **The reviewer's approval** goes
 * through `POST /admin/groups/:id/decision` as a Community Manager: the Super
 * Admin groups console is TASK-055's, and the route is the one that console
 * will post to. Two assertions are unauthenticated reads, because "a visitor
 * cannot see a pending group" and "the discussion is on the public board" are
 * claims about strangers.
 *
 * ## The fixtures that are not cheating
 *
 * `seedOrganizer` makes the account an organizer and comps it a Starter
 * organizer plan granting `groups.max` — on a fresh database nobody may create
 * a group at all (PRD §12 q219), and the reason is recorded there.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Cookie, type Page } from '@playwright/test';

import { collectCspViolations, describeViolations } from './support/csp';
import { sessionCookies, signIn, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  apiPublic,
  cleanUp,
  cleanUpGroups,
  databaseIsLocal,
  groupIdBySlug,
  seedAccount,
  seedOrganizer,
  seedStaff,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p51grp';
const WEB_BASE_URL = process.env['WEB_E2E_BASE_URL'] ?? 'http://localhost:3000';

const QUESTION = 'What pace do you usually run?';
const ANSWER = 'About six minutes a kilometre';

interface Fixtures {
  readonly organizer: Account;
  readonly member: Account;
  readonly reviewer: Account;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

async function webIsUp(): Promise<boolean> {
  try {
    const response = await fetch(`${WEB_BASE_URL}/api/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  if (!(await webIsUp())) {
    skipReason =
      `This spec also drives apps/web. Serve it at ${WEB_BASE_URL} first:\n` +
      '  pnpm --filter @jeiger/web build && node apps/web/scripts/serve-standalone.mjs 3000\n' +
      'or set WEB_E2E_BASE_URL.';
    return;
  }

  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);

  fixtures = {
    organizer: await seedOrganizer(`${PREFIX}org`),
    member: await seedAccount(`${PREFIX}mem`),
    reviewer: await seedStaff(`${PREFIX}rev`, 'community_manager'),
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);
});

/** Sign in to the consumer app in a context of its own. */
async function memberPage(browser: Browser, member: Account): Promise<Page> {
  const context = await browser.newContext({ baseURL: WEB_BASE_URL });
  const page = await context.newPage();
  await page.goto('/login');

  const form = page.locator('form').filter({
    has: page.getByRole('button', { name: /^sign in$/iu }),
  });
  await form.getByLabel(/email/iu).fill(member.email);
  await form.getByLabel(/password/iu).fill(member.password);
  await form.getByRole('button', { name: /^sign in$/iu }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 60_000 });
  return page;
}

test('create group → pending → admin approves → member joins with answers → posts discussion', async ({
  page,
  browser,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  if (fixtures === undefined) return;
  test.setTimeout(240_000);

  const { organizer, member, reviewer } = fixtures;
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const name = `${PREFIX} Riverside Runners ${unique}`;
  const slug = `p51-runners-${unique}`;

  /* -------------------------------------------------- create, in the dashboard */

  await signIn(page, organizer);
  await page.goto('/groups/new');
  await page.getByLabel('Group name').fill(name);
  await page.getByLabel('Custom URL').fill(slug);
  await page.getByLabel('Description').fill('Easy Sunday runs along the river.');
  await page.getByLabel('Who can join').selectOption('approval');
  await page.getByRole('button', { name: 'Create group' }).click();

  await page.waitForURL(/\/g\/[0-9a-f-]{36}$/u, { timeout: 60_000 });
  const groupId = await groupIdBySlug(slug);
  expect(groupId, 'the group row exists').toBeDefined();
  expect(page.url()).toContain(`/g/${groupId}`);

  /* ------------------------------------------------------------------- pending */

  await expect(page.getByTestId('group-status')).toContainText('Pending approval');
  // A visitor cannot see a group nobody has approved — the same 404 as no group.
  expect((await apiPublic(`/groups/${slug}`)).status).toBe(404);

  // The question a joiner will answer, set while the group waits for review.
  await page.goto(`/g/${groupId}/settings`);
  await page.getByLabel('Question 1').fill(QUESTION);
  await page.getByRole('checkbox', { name: 'An answer is required' }).first().check();
  await page.getByRole('button', { name: 'Save questions' }).click();
  await expect(page.getByText('Questions saved.')).toBeVisible({ timeout: 30_000 });

  /* ------------------------------------------------------------ admin approves */

  const decision = await apiAs(reviewer, `/admin/groups/${groupId}/decision`, {
    method: 'POST',
    body: { decision: 'approve', note: 'P51 acceptance run' },
  });
  expect(decision.status, await decision.clone().text()).toBeLessThan(300);

  await page.goto(`/g/${groupId}`);
  await expect(page.getByTestId('group-status')).toContainText('Approved');
  expect((await apiPublic(`/groups/${slug}`)).status).toBe(200);

  /* ------------------------------------------ member joins with answers (web) */

  const web = await memberPage(browser, member);
  await web.goto(`/groups/${slug}`);
  await expect(web.getByRole('heading', { level: 1, name })).toBeVisible();
  await web.getByLabel(new RegExp(QUESTION.replace('?', '\\?'), 'u')).fill(ANSWER);
  await web.getByRole('button', { name: 'Ask to join' }).click();
  await expect(web.getByText('Your request to join has been sent.')).toBeVisible({
    timeout: 30_000,
  });

  // The organizer sees the request — with the answer under its question — and approves it.
  await page.goto(`/g/${groupId}/members`);
  // Found by what they answered: the name is the profile's display name, which an
  // account that has never opened its profile does not have (the page says "A member").
  const request = page.getByRole('article').filter({ hasText: ANSWER });
  await expect(request).toHaveCount(1);
  await expect(request).toContainText(QUESTION);
  await expect(request).toContainText(member.userId);
  await request.getByRole('button', { name: /^Approve / }).click();
  await expect(page.getByText('Nobody is waiting to join.')).toBeVisible({ timeout: 30_000 });

  await web.goto(`/groups/${slug}`);
  await expect(web.getByText('You are a member of this group.')).toBeVisible();

  /* ------------------------------------------------ posts a discussion (web) */

  const title = `First run of the season ${unique}`;
  await web.goto(`/groups/${slug}/discussions`);
  const composer = web.getByRole('form', { name: 'Start a discussion' });
  await composer.getByLabel('Title').fill(title);
  await composer.getByLabel('Message').fill('Meet at the boathouse at nine?');
  await composer.getByRole('button', { name: 'Post discussion' }).click();

  await web.waitForURL(new RegExp(`/groups/${slug}/discussions/[0-9a-f-]{36}$`, 'u'), {
    timeout: 60_000,
  });
  await expect(web.getByRole('heading', { level: 2, name: title })).toBeVisible();

  // On the public board, for a stranger, through the API.
  const board = await apiPublic(`/groups/${groupId}/discussions`);
  expect(board.status).toBe(200);
  const payload = (await board.json()) as { items: { title: string | null }[] };
  expect(payload.items.map((item) => item.title)).toContain(title);

  await web.context().close();
});

/*
 * The organizer console's screens, swept for axe and CSP violations the way
 * `a11y.spec.ts` and `csp.spec.ts` sweep a listing's. Its own group, made
 * through `POST /groups`, so the sweep does not depend on the flow above.
 */
const CONSOLE_SECTIONS = [
  '',
  '/settings',
  '/members',
  '/organizers',
  '/discussions',
  '/broadcasts',
  '/statistics',
  '/branding',
  '/manage',
] as const;

/*
 * One test per screen, each with the default budget (TASK-163, as `a11y.spec.ts`,
 * which says why), and WebKit runs axe in the page itself (`setLegacyMode`). The
 * group and the organizer's session are made once, below: one sign-in, not one
 * per screen, which would cross the `auth` bucket.
 */
test.describe('every organizer console screen has no axe or CSP violations', () => {
  let groupId: string | undefined;
  let organizerCookies: readonly Cookie[] = [];

  test.beforeAll(async ({ browser }) => {
    if (fixtures === undefined) return;
    const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const created = await apiAs(fixtures.organizer, '/groups', {
      method: 'POST',
      body: {
        name: `${PREFIX} Sweep ${unique}`,
        slug: `p51-sweep-${unique}`,
        membershipPolicy: 'open',
        photoRequired: false,
      },
    });
    expect(created.status, await created.clone().text()).toBe(201);
    ({ id: groupId } = (await created.json()) as { id: string });
    organizerCookies = await sessionCookies(browser, fixtures.organizer);
  });

  const screens: readonly (readonly [string, (id: string) => string])[] = [
    ['/groups/new', () => '/groups/new'],
    ...CONSOLE_SECTIONS.map(
      (suffix) => [`/g/:id${suffix}`, (id: string) => `/g/${id}${suffix}`] as const,
    ),
  ];
  for (const [screen, routeOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
      if (groupId === undefined) return;
      const route = routeOf(groupId);
      const violations = await collectCspViolations(page);
      await useSession(page, organizerCookies);
      await page.goto(route, { waitUntil: 'networkidle' });
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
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
