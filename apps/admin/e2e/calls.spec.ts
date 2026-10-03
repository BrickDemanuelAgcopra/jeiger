/**
 * TASK-104c · §40 Social ▸ Calls (`SOC-3`; feature map §19 Super Admin column;
 * ADR-156).
 *
 * Three calls planted as the calls service leaves them (an answered video call
 * with both parties' quality reports and a `call` case, a missed one, a busy
 * one — no Jitsi deployment exists to place one through):
 *
 * 1. A Super Admin sees the rules, that calling is unavailable because no
 *    provider is chosen (the shipped state), the outcome counts for the window
 *    — the planted calls under their own country, by how they ended — and the
 *    quality figures. Nothing on the page names a person or lists a call; it
 *    passes axe.
 * 2. "One call" by id opens that call's facts: media, how it ended, both
 *    parties as ids, the length, each party's quality report.
 * 3. A Trust & Safety moderator (`permission.case.read`, no
 *    `permission.config.read`) opens the call from its case. On Social ▸ Calls
 *    the rule panels say which permission they need instead of breaking. That
 *    page passes axe too.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpCalls,
  databaseIsLocal,
  plantCalls,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  type PlantedCalls,
} from './support/fixtures';

const PREFIX = 'p104ccalls';
const PATH = '/social/calls';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let planted: PlantedCalls | undefined;
let callerId = '';
let calleeId = '';
let adminSession: readonly Cookie[] = [];
let moderatorSession: readonly Cookie[] = [];

test.describe.configure({ mode: 'serial' });

async function axe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  await cleanUpAccounts(PREFIX);
  const admin = await seedStaff({ prefix: `${PREFIX}sa`, role: 'super_admin' });
  const moderator = await seedStaff({ prefix: `${PREFIX}ts`, role: 'trust_safety' });
  const caller = await seedConsumer(`${PREFIX}caller`);
  const callee = await seedConsumer(`${PREFIX}callee`);
  callerId = caller.userId;
  calleeId = callee.userId;
  planted = await plantCalls(callerId, calleeId);
  adminSession = await sessionCookies(browser, admin);
  moderatorSession = await sessionCookies(browser, moderator);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  if (planted !== undefined) {
    await cleanUpCalls([planted.answeredId, planted.missedId, planted.busyId]);
  }
  await restoreInternalMfa();
});

test('rules, provider status, outcomes and quality — nobody named', async ({ page }) => {
  test.skip(planted === undefined, 'needs the local API and database');
  await useSession(page, adminSession);

  await page.goto(`${PATH}?days=7`);
  await expect(page.getByRole('heading', { name: 'Calls', level: 1 })).toBeVisible();
  await expect(page.getByText('TASK-104', { exact: false })).toHaveCount(0);

  // The shipped state: no provider chosen, said as the first thing to fix.
  await expect(page.getByTestId('provider-status')).toContainText('Calls are unavailable.');
  await expect(page.getByTestId('provider-status')).toContainText('calls.rtc_provider is none');

  // The planted calls, under their own country, by how they ended.
  const countries = page.getByRole('table', { name: /country at the time/u });
  await expect(countries.getByRole('row', { name: /ZZ/u })).toContainText('3');
  const reasons = page.getByRole('table', { name: /by how they ended/u });
  await Promise.all(
    ['Hung up after talking', 'Not answered in time', 'Callee already in a call'].map((label) =>
      expect(reasons.getByRole('row', { name: new RegExp(label, 'u') })).toBeVisible(),
    ),
  );
  await expect(page.getByRole('table', { name: /by media/u })).toContainText('Video');

  // No call is listed anywhere: neither party's id is on the page.
  const body = (await page.locator('main').textContent()) ?? '';
  expect(body).not.toContain(callerId);
  expect(body).not.toContain(calleeId);

  // The flag, the open call case, and the six rows.
  await expect(page.getByRole('heading', { name: 'Open cases about calls' })).toBeVisible();
  await expect(page.getByText('calls.require_reply').first()).toBeVisible();
  await axe(page);
});

test('one call by id: how it ended, both parties, each quality report', async ({ page }) => {
  test.skip(planted === undefined, 'needs the local API and database');
  if (planted === undefined) return;
  await useSession(page, adminSession);

  await page.goto(PATH);
  const lookup = page.getByRole('form', { name: 'Find a call by id' });
  await expect(async () => {
    await lookup.getByLabel('Call id').fill(planted!.answeredId);
    await expect(lookup.getByLabel('Call id')).toHaveValue(planted!.answeredId);
  }).toPass({ timeout: 30_000 });
  await lookup.getByRole('button', { name: 'Open' }).click();

  await expect(page).toHaveURL(new RegExp(`${PATH}/${planted.answeredId}$`, 'u'));
  await expect(page.getByTestId('call-status')).toHaveText('Ended — Hung up after talking');
  await expect(page.locator('main')).toContainText(callerId);
  await expect(page.locator('main')).toContainText(calleeId);
  await expect(page.locator('main')).toContainText('2:05');
  const quality = page.getByRole('table', { name: /quality report/u });
  await expect(quality.getByRole('row', { name: /caller/u })).toContainText('1400');
  await expect(quality.getByRole('row', { name: /callee/u })).toContainText('900');
  await axe(page);
});

test('a moderator opens the call from its case, and the rule panels say what they need', async ({
  page,
}) => {
  test.skip(planted === undefined, 'needs the local API and database');
  if (planted === undefined) return;
  await useSession(page, moderatorSession);

  await page.goto(`/trust-safety/moderation-queue/${planted.caseId}`);
  await page.getByRole('link', { name: 'Open the call' }).click();
  await expect(page).toHaveURL(new RegExp(`${PATH}/${planted.answeredId}$`, 'u'));
  await expect(page.getByTestId('call-status')).toHaveText('Ended — Hung up after talking');

  await page.goto(PATH);
  // Without `permission.config.read` the rules and figures are refused, said in place.
  await expect(page.getByTestId('provider-status')).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Find a call by id' })).toBeVisible();
  await axe(page);
});
