/**
 * Advertising ▸ Placements ▸ Syndication and ▸ Email (TASK-106n · `MON-3`;
 * ADR-166).
 *
 * 1. **A network added, renamed and retired in the console, proved where it
 *    lands.** A key the schema refuses is named on its box first, nothing
 *    stored; the draft's adapter is not installed (none ships, q1125), so no
 *    Activate is drawn and a sentence says why; rename; retire for good —
 *    nothing is offered after.
 * 2. **The syndication report** draws a planted unpriced day: gross, share 0,
 *    net, one unpriced campaign-day.
 * 3. **The email slot**: adding a second slot at a taken place is refused as
 *    the API words it; the slot is closed and reopened and renamed, each
 *    stored — and put back as found.
 * 4. **The review queue**: one booking approved, the other rejected — without
 *    a note refused before any request, with one stored with its note.
 * 5. **The email report** sums a planted day per slot with its fill rate.
 * 6. **The Read-only Auditor** reads both pages and is offered no control.
 * 7. **axe** on both pages.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise.
 * Bookings, reported days and a network's report rows are never deleted (the
 * tables refuse it) and are **planted** (a business books from TASK-106q's
 * dashboard; delivery comes from the sender and the sync job), say so in
 * `support/fixtures.ts`, and stay under the run's `p106nads` prefix; the slot
 * the spec moves is put back as found.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  API_BASE_URL,
  accessTokenFor,
  adNetworkRowByKey,
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  emailBookingRow,
  emailSlotAt,
  plantEmailBookings,
  plantSlotDay,
  plantSyndicatedDay,
  relaxInternalMfa,
  restoreEmailSlot,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p106nads';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const KEY_STAMP = `p106n_${Date.now().toString(36)}`;
/** An adapter name of this run only: earlier runs' drafts may name another (none is installed). */
const ADAPTER = `pn_${Date.now().toString(36)}`;
const SYNDICATION = '/advertising/placements/syndication';
const EMAIL = '/advertising/placements/email';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
/** A day no real send or sync reaches, so the report windows hold only the planted rows. */
const REPORT_DAY = '2003-03-14';

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
/** The slot the spec works on, and how it was found. */
let slot: { id: string; status: string; name: string } | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);

  // The bottom slot of the newsletter: made through the API when no run has yet.
  slot = await emailSlotAt('bottom');
  if (slot === undefined) {
    const response = await fetch(`${API_BASE_URL}/admin/ads/email/slots`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await accessTokenFor(admin)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        templateKey: 'marketing.campaign',
        position: 'bottom',
        name: 'Newsletter footer',
      }),
    });
    if (!response.ok) throw new Error(`Could not add the slot: ${response.status}`);
    slot = await emailSlotAt('bottom');
  }
});

test.afterAll(async () => {
  if (admin === undefined) return;
  if (slot !== undefined) await restoreEmailSlot(slot.id, slot);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

function outcome(page: Page, text: string | RegExp) {
  return page.locator('output').filter({ hasText: text }).filter({ visible: true });
}

/** Fill a box and read it back (WebKit can empty a controlled box after `fill()`). */
async function type(
  scope: Page | ReturnType<Page['locator']>,
  label: string,
  value: string,
): Promise<void> {
  const box = scope.getByLabel(label, { exact: true }).filter({ visible: true });
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass();
}

test('a network added, renamed and retired; no adapter, no Activate', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  const key = `${KEY_STAMP}_${Math.random().toString(36).slice(2, 6)}`;
  await useSession(page, adminSession);

  await page.goto(SYNDICATION);
  await expect(page.getByRole('heading', { name: 'Syndication', level: 1 })).toBeVisible();
  const add = page.getByRole('form', { name: 'Add a network' });
  await type(add, 'Key', 'Not A Key');
  await type(add, 'Name', `Partner Net ${RUN}`);
  await type(add, 'Adapter', ADAPTER);
  await add.getByRole('button', { name: 'Add network' }).click();
  await expect(
    add.getByText('Lower-case letters, digits and _, 2 to 40, a letter first.'),
  ).toBeVisible();
  expect(await adNetworkRowByKey('Not A Key')).toBeUndefined();

  await type(add, 'Key', key);
  await add.getByRole('button', { name: 'Add network' }).click();
  await expect(outcome(page, 'Added as a draft. It runs nothing')).toBeVisible();
  expect(await adNetworkRowByKey(key)).toMatchObject({
    status: 'draft',
    name: `Partner Net ${RUN}`,
  });

  await expect(
    page.getByText(
      `Activate appears once the adapter “${ADAPTER}” is installed in this deployment.`,
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: `Activate Partner Net ${RUN}` })).toHaveCount(0);

  const edit = page.getByRole('form', { name: `Edit Partner Net ${RUN}` });
  await type(edit, 'Name', `Partner Net ${RUN} B`);
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(outcome(page, /^Saved\.$/u)).toBeVisible();
  expect((await adNetworkRowByKey(key))?.name).toBe(`Partner Net ${RUN} B`);

  await page.getByRole('button', { name: `Retire Partner Net ${RUN} B` }).click();
  await expect(outcome(page, 'Retired. Every campaign at it is withdrawn')).toBeVisible();
  expect((await adNetworkRowByKey(key))?.status).toBe('retired');
  await expect(page.getByRole('form', { name: `Edit Partner Net ${RUN} B` })).toHaveCount(0);
});

test('the syndication report draws an unpriced day', async ({ page }) => {
  test.skip(admin === undefined || slot === undefined, STACK_REQUIRED);
  const key = `${KEY_STAMP}_r${Math.random().toString(36).slice(2, 6)}`;
  const response = await fetch(`${API_BASE_URL}/admin/ads/networks`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await accessTokenFor(admin!)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ key, name: `Report Net ${RUN}`, adapter: 'report_net' }),
  });
  expect(response.ok).toBe(true);
  const { id: networkId } = (await response.json()) as { id: string };
  const { campaignId } = await plantEmailBookings(slot!.id, `${RUN} report campaign`);
  await plantSyndicatedDay({ networkId, campaignId, day: REPORT_DAY });
  await useSession(page, adminSession);

  await page.goto(`${SYNDICATION}?from=${REPORT_DAY}&to=${REPORT_DAY}&networkId=${networkId}`);
  const rows = page
    .getByRole('table', { name: 'Syndicated delivery by network and day' })
    .getByRole('row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText(`Report Net ${RUN}`);
  await expect(rows.nth(1)).toContainText('18.50');
  await expect(rows.nth(1)).toContainText('0.00');

  await page.goto(`${SYNDICATION}?from=not-a-day&to=${REPORT_DAY}`);
  await expect(
    page.getByText('That window could not be read, so the last 30 days are shown.'),
  ).toBeVisible();
});

test('the email slot: a taken place refused, closed, reopened and renamed', async ({ page }) => {
  test.skip(slot === undefined, STACK_REQUIRED);
  // Five server actions and a page load: 30 s ran out on a loaded CI box (run 44830676609).
  test.setTimeout(60_000);
  const current = slot!;
  await useSession(page, adminSession);
  await page.goto(EMAIL);
  await expect(page.getByRole('heading', { name: 'Email ads', level: 1 })).toBeVisible();

  const add = page.getByRole('form', { name: 'Add a slot' });
  await add.getByLabel('Position', { exact: true }).selectOption('bottom');
  await type(add, 'Slot name', 'Second footer');
  await add.getByRole('button', { name: 'Add slot' }).click();
  await expect(add.getByText('That template already has a slot in that position.')).toBeVisible();
  expect((await emailSlotAt('bottom'))?.id).toBe(current.id);

  // Bring it to open first, whatever the run found it in.
  const named = (await emailSlotAt('bottom'))!.name;
  if ((await emailSlotAt('bottom'))?.status !== 'open') {
    await page.getByRole('button', { name: new RegExp(`^(Open|Reopen) ${named}$`, 'u') }).click();
    await expect(outcome(page, 'Open. It is sold and filled.')).toBeVisible();
  }
  expect((await emailSlotAt('bottom'))?.status).toBe('open');

  await page.getByRole('button', { name: `Close ${named}` }).click();
  await expect(outcome(page, 'Closed. It is filled in no email')).toBeVisible();
  expect((await emailSlotAt('bottom'))?.status).toBe('closed');
  await page.getByRole('button', { name: `Reopen ${named}` }).click();
  await expect(outcome(page, 'Open. It is sold and filled.')).toBeVisible();
  expect((await emailSlotAt('bottom'))?.status).toBe('open');

  const rename = page.getByRole('form', { name: `Rename ${named}` });
  await type(rename, 'Name', `Footer ${RUN}`);
  await rename.getByRole('button', { name: 'Rename' }).click();
  await expect(outcome(page, /^Saved\.$/u)).toBeVisible();
  expect((await emailSlotAt('bottom'))?.name).toBe(`Footer ${RUN}`);
});

test('the review queue: one booking approved, one rejected with a note', async ({ page }) => {
  test.skip(slot === undefined, STACK_REQUIRED);
  const { first, second } = await plantEmailBookings(slot!.id, `${RUN} queue campaign`);
  await useSession(page, adminSession);

  await page.goto(`${EMAIL}?status=in_review`);
  const approve = page.getByRole('form', { name: `Decide booking ${first.slice(0, 8)}` });
  await approve.getByRole('button', { name: 'Approve' }).click();
  await expect(outcome(page, 'Approved. It fills its slot')).toBeVisible();
  expect((await emailBookingRow(first)).status).toBe('approved');

  await page.goto(`${EMAIL}?status=in_review`);
  const reject = page.getByRole('form', { name: `Decide booking ${second.slice(0, 8)}` });
  await reject.getByRole('button', { name: 'Reject' }).click();
  await expect(reject.getByText('Required: 1 to 500 characters.')).toBeVisible();
  expect((await emailBookingRow(second)).status).toBe('in_review');
  await type(reject, 'Note', 'The creative names a competitor.');
  await reject.getByRole('button', { name: 'Reject' }).click();
  await expect(outcome(page, 'Rejected. The business reads the note.')).toBeVisible();
  expect(await emailBookingRow(second)).toEqual({
    status: 'rejected',
    decisionNote: 'The creative names a competitor.',
  });
});

test('the email report sums a slot’s day with its fill rate', async ({ page }) => {
  test.skip(slot === undefined, STACK_REQUIRED);
  await plantSlotDay(slot!.id, REPORT_DAY);
  await useSession(page, adminSession);
  await page.goto(`${EMAIL}?from=${REPORT_DAY}&to=${REPORT_DAY}`);
  const row = page
    .getByRole('table', { name: 'Email ad delivery per slot' })
    .getByRole('row')
    .filter({ hasText: '60.0%' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('200');
  await expect(row).toContainText('50');
});

test('the Read-only Auditor reads both pages and is offered no control', async ({ page }) => {
  test.skip(auditor === undefined, STACK_REQUIRED);
  await useSession(page, auditorSession);
  await page.goto(SYNDICATION);
  await expect(page.getByRole('table', { name: 'Ad networks' })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Add a network' })).toHaveCount(0);
  await expect(page.getByText(/Adding or changing a network needs/u)).toBeVisible();
  await page.goto(EMAIL);
  await expect(page.getByRole('table', { name: 'Email ad slots' })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Add a slot' })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /^(Approve|Reject|Close|Reopen|Open|Rename)/u }),
  ).toHaveCount(0);
});

/*
 * One test per screen, and WebKit runs axe in the page itself (`setLegacyMode`):
 * TASK-163, as `a11y.spec.ts` since TASK-132, which says why.
 */
test.describe('axe finds nothing on either page', () => {
  for (const path of [SYNDICATION, EMAIL, `${EMAIL}?status=in_review`]) {
    test(path, async ({ page, browserName }) => {
      test.skip(admin === undefined, STACK_REQUIRED);
      await useSession(page, adminSession);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(TAGS)
        // The shell's brand colours are tracked in a11y.spec.ts, as in every console spec.
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(results.violations, path).toEqual([]);
    });
  }
});
