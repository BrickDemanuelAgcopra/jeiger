/**
 * **A group's broadcasts, from the organizer console** (P88d · TASK-088d;
 * `NOT-1`, `SOC-4`; feature map §32 over P88a's API).
 *
 * The organizer finds Broadcasts in the group's navigation (drawn on
 * `permission.group.broadcast`), sees the member count the API answers, sends
 * to every member, picks one member for a second send, meets the throttle on a
 * third, and downloads the member list as a CSV that carries no addresses.
 * Each send is checked in the tables as well as on the screen.
 *
 * The recipient's page is `apps/web`'s and is walked in `broadcasts.spec.ts`;
 * here a member reads the broadcast through `GET /me/broadcasts/:id`, which is
 * what that page renders, and the console then shows it opened.
 *
 * Needs `api-core` and **`api-worker`** (`node … dist/worker.js`) — the
 * fan-out is a queued job. The flag and a subject limit of 2 are set by SQL
 * and put back afterwards.
 */

import { readFile } from 'node:fs/promises';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  broadcastRowsFor,
  cleanUpBroadcasts,
  cleanUpGroups,
  databaseIsLocal,
  restoreGlobalConfig,
  seedAccount,
  seedOrganizer,
  seedStaff,
  setFlagState,
  setGlobalConfig,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p88dgrp';

/**
 * Type a broadcast's title and body, and read both back.
 *
 * After the `?sent=` redirect the composer is drawn again, and WebKit can
 * leave a box `fill()` set empty when React re-renders it (the web-consoles
 * rule). An empty required title then blocks Send without a word, which read
 * as a missing refusal on a CI runner (TASK-108h). Filled until both stick.
 */
async function compose(page: Page, title: string, body: string): Promise<void> {
  await expect(async () => {
    await page.getByTestId('broadcast-title').fill(title);
    await page.getByTestId('broadcast-body').fill(body);
    await expect(page.getByTestId('broadcast-title')).toHaveValue(title, { timeout: 1_000 });
    await expect(page.getByTestId('broadcast-body')).toHaveValue(body, { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

interface Fixtures {
  readonly organizer: Account;
  readonly members: readonly [Account, Account];
  readonly groupId: string;
  readonly previousFlag: string;
  readonly previousLimit: unknown;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  await cleanUpGroups(PREFIX);

  const previousFlag = await setFlagState('organizer_broadcasts', 'enabled');
  const previousLimit = await setGlobalConfig('broadcast.subject_limit', {
    max: 2,
    windowHours: 24,
  });

  const organizer = await seedOrganizer(`${PREFIX}org`);
  const reviewer = await seedStaff(`${PREFIX}rev`, 'super_admin');
  const members = [await seedAccount(`${PREFIX}ana`), await seedAccount(`${PREFIX}ben`)] as const;

  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const created = await apiAs(organizer, '/groups', {
    method: 'POST',
    body: {
      name: `${PREFIX} Canal Walkers ${unique}`,
      slug: `${PREFIX}-walkers-${unique}`,
      membershipPolicy: 'open',
      photoRequired: false,
    },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const { id: groupId } = (await created.json()) as { id: string };

  const decision = await apiAs(reviewer, `/admin/groups/${groupId}/decision`, {
    method: 'POST',
    body: { decision: 'approve', note: 'P88d broadcasts run' },
  });
  expect(decision.status, await decision.clone().text()).toBeLessThan(300);

  for (const member of members) {
    // oxlint-disable-next-line no-await-in-loop -- two joins, in order
    const joined = await apiAs(member, `/groups/${groupId}/members`, { method: 'POST', body: {} });
    // oxlint-disable-next-line no-await-in-loop -- the refusal's body, for the message
    expect(joined.status, await joined.clone().text()).toBe(201);
  }

  fixtures = { organizer, members, groupId, previousFlag, previousLimit };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await cleanUpBroadcasts([fixtures.groupId]);
  await setFlagState(
    'organizer_broadcasts',
    fixtures.previousFlag === 'enabled' ? 'enabled' : 'disabled',
  );
  await restoreGlobalConfig('broadcast.subject_limit', fixtures.previousLimit);
  await cleanUpGroups(PREFIX);
});

test('an organizer broadcasts to the members, picks one, and meets the throttle', async ({
  page,
}) => {
  const seeded = fixtures;
  if (seeded === undefined) {
    test.skip(true, skipReason ?? STACK_REQUIRED);
    return;
  }
  test.setTimeout(240_000);
  const { organizer, members, groupId } = seeded;
  const [ana, ben] = members;

  await signIn(page, organizer);
  await page.goto(`/g/${groupId}`);
  await page.getByRole('link', { name: 'Broadcasts', exact: true }).click();
  await page.waitForURL(new RegExp(`/g/${groupId}/broadcasts$`, 'u'));
  await expect(page.getByRole('heading', { level: 1, name: 'Broadcasts' })).toBeVisible();

  // The count on screen is the API's own preview.
  const preview = await apiAs(
    organizer,
    `/broadcasts/audience?subjectType=group&subjectId=${groupId}&audience=members`,
  );
  const { count } = (await preview.json()) as { count: number };
  expect(count).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId('broadcast-count-members')).toHaveText(`${count} people`);

  // The composer drawn (flag on) passes the WCAG 2.1 AA rules the sweeps use.
  const { violations: axe } = await new AxeBuilder({ page: page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(axe.map((violation) => violation.id)).toEqual([]);

  /* ----------------------------------------------------------- every member */

  await page.getByTestId('broadcast-title').fill('Saturday walk moved');
  await page.getByTestId('broadcast-body').fill('We meet at the lock at ten, not nine.');
  await expect(page.getByTestId('broadcast-body')).toHaveValue(
    'We meet at the lock at ten, not nine.',
  );
  await page.getByTestId('broadcast-send').click();
  await page.waitForURL(/\/broadcasts\?sent=[0-9a-f-]{36}$/u);
  await expect(page.getByTestId('broadcast-sent')).toBeVisible();

  const firstId = (await page
    .getByTestId('broadcast-campaign')
    .first()
    .getAttribute('data-broadcast-id')) as string;
  await expect
    .poll(async () => (await broadcastRowsFor(groupId))[0], {
      timeout: 60_000,
      message: 'is api-worker running? (node dist/worker.js)',
    })
    .toMatchObject({ id: firstId, audience: 'members', recipients: 2 });

  // A member reads it (what apps/web's /broadcasts/:id renders) and it counts.
  const read = await apiAs(ana, `/me/broadcasts/${firstId}`);
  expect(read.status).toBe(200);
  expect(await read.json()).toMatchObject({ title: 'Saturday walk moved', subjectId: groupId });
  await expect
    .poll(
      async () => {
        await page.reload();
        return page.getByTestId('broadcast-campaign-opened').first().textContent();
      },
      { timeout: 30_000 },
    )
    .toBe('1');
  await expect(page.getByTestId('broadcast-campaign-notified').first()).toHaveText('2');

  /* ------------------------------------------------------------ one picked */

  await page.getByTestId('broadcast-audience-custom').check();
  await expect(page.getByTestId('broadcast-send')).toBeDisabled();
  await page.locator(`input[name="userIds"][value="${ben.userId}"]`).check();
  await expect(page.getByTestId('broadcast-count-custom')).toHaveText('1 picked');
  await compose(page, 'Could you lead?', 'I am away on Saturday.');
  await page.getByTestId('broadcast-send').click();
  await page.waitForURL(/\/broadcasts\?sent=/u);

  await expect
    .poll(async () => (await broadcastRowsFor(groupId))[1], { timeout: 60_000 })
    .toMatchObject({ audience: 'custom', recipients: 1 });
  const secondId = (await broadcastRowsFor(groupId))[1]?.id ?? '';
  expect((await apiAs(ana, `/me/broadcasts/${secondId}`)).status).toBe(404);
  expect((await apiAs(ben, `/me/broadcasts/${secondId}`)).status).toBe(200);

  /* ------------------------------------------------------------- throttled */

  await compose(page, 'And another', 'Sorry, one more.');
  await page.getByTestId('broadcast-send').click();
  const refusal = page.getByTestId('broadcast-refusal');
  await expect(refusal).toContainText(
    "This group's members have already had 2 broadcasts in 24 hours.",
  );
  await expect(refusal).toContainText(/You can send again in (23 hours \d+ minutes?|24 hours)\./u);
  expect(await broadcastRowsFor(groupId)).toHaveLength(2);

  /* -------------------------------------------------------------- the CSV */

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('broadcast-export-members').click(),
  ]);
  expect(download.suggestedFilename()).toBe(`group-${groupId}-members.csv`);
  const csv = await readFile((await download.path()) ?? '', 'utf8');
  expect(csv.split('\r\n')[0]).toBe('"user_id","display_name","joined_at","custom_title"');
  expect(csv).toContain(ana.userId);
  expect(csv).toContain(ben.userId);
  expect(csv).not.toContain('@');
});
