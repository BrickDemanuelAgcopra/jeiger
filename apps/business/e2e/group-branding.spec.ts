/**
 * §25 rows 4 and 5 across both apps: a group's branding and its sponsor strip
 * (P82b · `PAGE-1`).
 *
 * ## What the two rows actually promise
 *
 * Row 4's Consumer column is "See" and row 5's is "See — approved only, in the
 * owner's order". P82a wrote both — the `groups` columns and the `sponsors`
 * table — and **no public read carried either**, so the organizer console
 * would have configured a logo that no surface anywhere could show. This spec
 * is the proof that it now does.
 *
 * ## A sponsor is the one thing on that console a second reader decides
 *
 * It ships `pending` and shows nobody until an administrator approves it,
 * because it is a logo and a link on a page **other people's members** read.
 * So the run is three parties: the organizer adds it, a Super Admin approves
 * it in `apps/admin`'s queue, and only then does a stranger see it. Approving
 * through the API rather than through that console keeps this spec about the
 * two screens it is named for; the console itself is swept by
 * `apps/admin`'s own a11y run.
 *
 * ## An edit sends an approved sponsor back to the queue
 *
 * Otherwise anybody running a group could swap an approved logo for an
 * unapproved one. That is the assertion this spec exists for above all the
 * others, because it is the one a reviewer cannot see by reading the console.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  apiPublic,
  cleanUpGroups,
  databaseIsLocal,
  groupIdBySlug,
  ONE_PIXEL_PNG,
  organizerPlanCell,
  seedOrganizer,
  seedStaff,
  setFlagState,
  setOrganizerPlanCell,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p82grp';
const WEB_BASE_URL = process.env['WEB_E2E_BASE_URL'] ?? 'http://localhost:3000';

interface Fixtures {
  readonly organizer: Account;
  readonly reviewer: Account;
  readonly previousFlags: Readonly<Record<string, string>>;
  readonly previousCells: Readonly<Record<string, unknown>>;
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

async function visitor(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

test.describe.configure({ mode: 'serial' });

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

  /*
   * `branding` and `sponsors` are **organizer**-audience cells, and
   * `seedOrganizer` comps the account a Starter plan. Both flags ship off as
   * CLAUDE.md requires, and `entitlements` ships empty, so the Starter plan
   * holds neither cell on a fresh database: this spec skipped in CI until
   * apps/web was served there, and then the save was refused `plan`
   * (TASK-108h). Each is set and put back as found.
   */
  const previousFlags: Record<string, string> = {};
  for (const flag of ['page_upgrades', 'sponsors']) {
    // oxlint-disable-next-line no-await-in-loop -- two writes, in order.
    previousFlags[flag] = await setFlagState(flag, 'enabled');
  }

  const organizer = await seedOrganizer(`${PREFIX}org`);
  const previousCells: Record<string, unknown> = {};
  for (const cell of ['branding', 'sponsors']) {
    // oxlint-disable-next-line no-await-in-loop -- two cells, each read before it is written.
    previousCells[cell] = await organizerPlanCell(cell);
    // oxlint-disable-next-line no-await-in-loop -- see above.
    await setOrganizerPlanCell(cell, true, [organizer.userId]);
  }

  fixtures = {
    organizer,
    reviewer: await seedStaff(`${PREFIX}rev`, 'super_admin'),
    previousFlags,
    previousCells,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  for (const [flag, state] of Object.entries(fixtures.previousFlags)) {
    // oxlint-disable-next-line no-await-in-loop -- two writes, in order.
    await setFlagState(flag, state === 'enabled' ? 'enabled' : 'disabled');
  }
  for (const [cell, value] of Object.entries(fixtures.previousCells)) {
    // oxlint-disable-next-line no-await-in-loop -- two cells, in order.
    await setOrganizerPlanCell(cell, value, [fixtures.organizer.userId]);
  }
  await cleanUpGroups(PREFIX);
});

test('a group’s logo, website and approved sponsors reach its page', async ({ page, browser }) => {
  const seeded = fixtures;
  if (seeded === undefined) {
    test.skip(true, skipReason ?? STACK_REQUIRED);
    return;
  }
  test.setTimeout(300_000);

  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const name = `${PREFIX} Riverside Potters ${unique}`;
  const slug = `${PREFIX}-potters-${unique}`;

  await signIn(page, seeded.organizer);
  await page.goto('/groups/new');
  await page.getByLabel('Group name').fill(name);
  await page.getByLabel('Custom URL').fill(slug);
  await page.getByLabel('Description').fill('Wheel evenings by the river.');
  await page.getByRole('button', { name: 'Create group' }).click();
  await page.waitForURL(/\/g\/[0-9a-f-]{36}$/u, { timeout: 60_000 });

  const groupId = await groupIdBySlug(slug);
  expect(groupId, 'the group row exists').toBeDefined();
  if (groupId === undefined) return;

  const decision = await apiAs(seeded.reviewer, `/admin/groups/${groupId}/decision`, {
    method: 'POST',
    body: { decision: 'approve', note: 'P82b acceptance run' },
  });
  expect(decision.status, await decision.clone().text()).toBeLessThan(300);

  /* ------------------------------------------------------------- the branding */

  const website = 'https://example.test/potters';
  await page.goto(`/g/${groupId}/branding`);
  await expect(page.getByRole('heading', { level: 1, name: /branding/iu })).toBeVisible();

  /*
   * A photo for the logo, uploaded **here**: a group has no gallery screen of
   * its own — the placeholder this page replaced said exactly that — so the
   * uploader lives on the one screen that needs a photo to point at. The API
   * refuses a logo that is not one of this group's own images.
   */
  await page.locator('input[type="file"]').first().setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: ONE_PIXEL_PNG,
  });
  await expect
    .poll(async () => page.getByLabel(/^logo$/iu).count(), { timeout: 60_000 })
    .toBeGreaterThan(0);
  await page.getByLabel(/^logo$/iu).selectOption({ index: 1 });
  await page.getByLabel(/^website$/iu).fill(website);
  await page.getByRole('button', { name: /save branding/iu }).click();
  await expect(page.getByText(/^saved\.$/iu)).toBeVisible({ timeout: 30_000 });

  /* ------------------------------------------------------------- the sponsor */

  const sponsorName = `Corner Clay ${unique.slice(-4)}`;
  await page.goto(`/g/${groupId}/sponsors`);
  await page.getByLabel(/^name$/iu).fill(sponsorName);
  await page.getByLabel(/^logo$/iu).selectOption({ index: 1 });
  await page.getByLabel(/^link$/iu).fill('https://example.test/clay');
  await page.getByRole('button', { name: /add sponsor/iu }).click();
  await expect(page.getByText(/sent for approval\./iu)).toBeVisible({ timeout: 30_000 });

  // It ships `pending`, so the organizer sees it waiting …
  await page.reload();
  await expect(page.getByText(/waiting for approval/iu).first()).toBeVisible();

  // … and a stranger does not see it at all.
  const early = await visitor(browser);
  await early.goto(`${WEB_BASE_URL}/groups/${slug}`);
  await expect(early.getByRole('img', { name: sponsorName })).toHaveCount(0);
  // The branding is not gated on approval, so the logo and the site are there.
  await expect(early.getByRole('img', { name })).toBeVisible({ timeout: 30_000 });
  await expect(early.getByRole('link', { name: website })).toBeVisible();
  await early.close();

  /* ------------------------------------------------------ an admin approves */

  const sponsorId = await pendingSponsorId(seeded.reviewer, groupId);
  expect(sponsorId, 'the sponsor is in the queue').toBeDefined();
  if (sponsorId === undefined) return;

  const approved = await apiAs(seeded.reviewer, `/admin/sponsors/${sponsorId}/decision`, {
    method: 'POST',
    body: { status: 'approved', note: 'P82b acceptance run' },
  });
  expect(approved.status, await approved.clone().text()).toBeLessThan(300);

  const reader = await visitor(browser);
  await reader.goto(`${WEB_BASE_URL}/groups/${slug}`);
  await expect(reader.getByRole('img', { name: sponsorName })).toBeVisible({ timeout: 30_000 });
  await reader.close();

  /* -------------------------------------- an edit sends it back to the queue */

  await page.goto(`/g/${groupId}/sponsors`);
  await expect(page.getByText(/on your page/iu).first()).toBeVisible();
  /*
   * Wait for the editor to actually be the editor before typing into it.
   * "Edit" is a `<Link>`, so the click is a client navigation, and a `fill`
   * that beats it lands in the *create* form — which is then replaced, and
   * "Save changes" submits the sponsor **unchanged**. An unchanged sponsor is
   * not re-queued, so the assertion below failed while everything reported
   * success. The P81b rule: `fill()` focuses before it sets.
   */
  await page
    .getByRole('link', { name: /^edit$/iu })
    .first()
    .click();
  await page.waitForURL(/\?sponsor=/u, { timeout: 30_000 });
  await expect(page.getByLabel(/^name$/iu)).toHaveValue(sponsorName);
  await page.getByLabel(/^name$/iu).fill(`${sponsorName} Studio`);
  await page.getByRole('button', { name: /save changes/iu }).click();
  await expect(page.getByText(/sent for approval\./iu)).toBeVisible({ timeout: 30_000 });

  await page.reload();
  await expect(page.getByText(/waiting for approval/iu).first()).toBeVisible();

  /*
   * And the strip goes with it. This is the assertion the whole spec is for:
   * without it, an approved logo could quietly become a different sponsor on
   * everybody else's members' page.
   */
  const afterwards = await visitor(browser);
  await afterwards.goto(`${WEB_BASE_URL}/groups/${slug}`);
  await expect(afterwards.getByRole('img', { name: new RegExp(sponsorName, 'iu') })).toHaveCount(0);
  await afterwards.close();

  // A visitor is never told any of that — no status, no note (`PublicSponsor`).
  const publicRead = await apiPublic(`/groups/${slug}`);
  const body = (await publicRead.json()) as { sponsors: Record<string, unknown>[] };
  expect(body.sponsors).toEqual([]);
});

/** The newest sponsor waiting for a decision, through the admin queue's own route. */
async function pendingSponsorId(reviewer: Account, groupId: string): Promise<string | undefined> {
  const response = await apiAs(reviewer, '/admin/sponsors?status=pending&limit=50');
  if (!response.ok) return undefined;
  const body = (await response.json()) as {
    items: { id: string; scopeId: string | null }[];
  };
  return body.items.find((sponsor) => sponsor.scopeId === groupId)?.id;
}
