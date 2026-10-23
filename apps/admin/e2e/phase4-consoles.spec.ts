/**
 * TASK-095 · the Phase 4 consoles — "Playwright smoke; link-check test proves
 * every §40 item resolves; remaining Phase-5 items marked planned".
 *
 * ## The link check walks all of §40, not only P95's
 *
 * Every node of `NAV_NODES` is opened as a Super Admin (who holds every
 * permission, so no panel is refused for reasons of role). Each must answer a
 * page with an `<h1>` — never "Page not found" and never the catch-all's "This
 * page is missing", which is what a built node without a route renders. A node
 * that is not built must say which task builds it, and `nav.test.ts` holds that
 * task to an open Phase-5 line. The P95 nodes additionally answer their own
 * label as the heading. The not-found text cannot be grepped from the payload
 * (every RSC payload embeds it — P90c), so the heading is what is read.
 *
 * ## The smoke asserts what the server stored
 *
 * A campaign decision is checked in `ad_campaigns`, a questionnaire in
 * `service_questionnaires`, a pin by the row it adds and removes — never by the
 * success text alone (P83d).
 */

import { randomUUID } from 'node:crypto';

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { NAV_NODES } from '../src/lib/nav';
import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  campaignRow,
  cleanUpAccounts,
  cleanUpCategories,
  cleanUpDiscoveryAndServices,
  databaseIsLocal,
  plantReviewCampaign,
  questionnaireRow,
  relaxInternalMfa,
  restoreInternalMfa,
  seedCategory,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

/* oxlint-disable no-await-in-loop -- one page, one navigation at a time: the
   link check visits every node in turn on the same tab. */

const PREFIX = 'p95phase4';
const RUN = Date.now().toString(36);
const SLOT_NOTE = `${PREFIX}-slot-${RUN}`;
const CATEGORY_SLUG = `${PREFIX}-cat-${RUN}`;

/** The P95 nodes, which answer their own §40 label as the page heading. */
const P95_PATHS = [
  '/social',
  '/social/messages',
  '/social/friends',
  '/social/followers',
  '/social/blocks',
  '/content/comments',
  '/discovery',
  '/discovery/search',
  '/discovery/ranking',
  '/discovery/filters',
  '/discovery/trending',
  '/discovery/recommendations',
  '/discovery/featured',
  '/services-marketplace',
  '/services-marketplace/projects',
  '/services-marketplace/quotes',
  '/services-marketplace/leads',
  '/services-marketplace/matching',
  '/services-marketplace/appointments',
  '/services-marketplace/guarantees',
  '/restaurants',
  '/restaurants/reservations',
  '/restaurants/waitlists',
  '/restaurants/kiosks',
  // P97d · `RST-2`'s two Super Admin nodes, built under this section.
  '/restaurants/guest-manager',
  '/restaurants/tables-floor-plans',
  // P98c · `RST-3`'s node.
  '/restaurants/menus-ordering',
  '/advertising',
  '/advertising/advertisers',
  '/advertising/campaigns',
  '/advertising/placements',
  '/monetization/ad-auction-cpc',
  '/money',
  '/money/transactions',
  '/money/tickets-dues-donations',
  '/money/revenue',
];

let admin: StaffAccount | undefined;
let session: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await cleanUpAccounts(PREFIX);
  admin = await seedStaff({ prefix: `${PREFIX}sa`, role: 'super_admin' });
  const auditor = await seedStaff({ prefix: `${PREFIX}ro`, role: 'readonly_auditor' });
  session = await sessionCookies(browser, admin);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpDiscoveryAndServices({
    slotNotePrefix: PREFIX,
    categorySlugPrefix: PREFIX,
  });
  await cleanUpCategories(PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

/** Fill a field and read it back — WebKit can leave a controlled input empty (P88d). */
async function fill(page: Page, label: string, value: string): Promise<void> {
  const field = page.getByLabel(label, { exact: true });
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

test.describe('the Phase 4 consoles', () => {
  test.describe.configure({ mode: 'serial' });

  test('link check: every §40 node answers a page, and every unbuilt one names its task', async ({
    page,
  }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    test.setTimeout(600_000);
    await useSession(page, session);

    const p95 = new Set(P95_PATHS);
    for (const node of NAV_NODES) {
      await page.goto(node.path);
      const heading = page.getByRole('heading', { level: 1 });
      await expect(heading, node.path).toBeVisible();
      await expect(heading, node.path).not.toHaveText('Page not found');
      await expect(page.getByText('This page is missing'), node.path).toHaveCount(0);
      if (p95.has(node.path)) {
        await expect(heading, node.path).toHaveText(node.label);
        // Every P95 read parses with its contracts schema; a drifted one degrades
        // to this sentence rather than throwing (P85e), so it is asserted absent.
        await expect(page.getByText('could not be reached'), node.path).toHaveCount(0);
        await expect(page.getByText('do not hold the permission'), node.path).toHaveCount(0);
      }
      if (!node.built) {
        await expect(page.getByText(`Planned in ${node.task}`), node.path).toBeVisible();
      }
    }
  });

  test('Guest Manager and Tables/Floor Plans explain the add-on and carry their rows (P97d)', async ({
    page,
  }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    test.setTimeout(120_000);
    await useSession(page, session);

    await page.goto('/restaurants/guest-manager');
    await expect(page.getByTestId('gm-entitlement')).toContainText('guest_manager');
    await expect(page.getByText('Texts per restaurant per day', { exact: true })).toBeVisible();
    await expect(page.getByText('Configured adapters', { exact: true })).toBeVisible();
    // The two rows, through the one config editor — and no restaurant's guests anywhere.
    await expect(page.getByText('guest_manager.texting', { exact: true })).toBeVisible();
    await expect(page.getByText('guest_manager.pos_providers', { exact: true })).toBeVisible();
    await expect(page.getByText('PRD §12 q879').first()).toBeVisible();

    await page.goto('/restaurants/tables-floor-plans');
    await expect(page.getByTestId('floor-entitlement')).toContainText('guest_manager');
    await expect(page.getByText('guest_manager.course_statuses', { exact: true })).toBeVisible();

    // The Read-only Auditor reads both; neither draws the editor's save for them.
    await useSession(page, auditorSession);
    for (const path of [
      '/restaurants/guest-manager',
      '/restaurants/tables-floor-plans',
      '/restaurants/menus-ordering',
    ]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }), path).not.toHaveText('Page not found');
      await expect(page.getByText('do not hold the permission'), path).toHaveCount(0);
    }
  });

  test('Menus/Ordering explains the registry as it resolves and edits its rows (P98c)', async ({
    page,
  }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    test.setTimeout(180_000);
    await useSession(page, session);

    await page.goto('/restaurants/menus-ordering');
    await expect(page.getByTestId('menus-who')).toContainText('permission.menu.manage');
    await expect(page.getByTestId('menus-who')).toContainText('menu_vision');
    const providers = page.getByTestId('ordering-providers');
    await expect(providers.getByRole('cell', { name: 'direct', exact: true })).toBeVisible();
    await expect(page.getByTestId('ordering-unregistered')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'commission_ordering' })).toBeVisible();
    for (const key of [
      'menu.vision_prompt_key',
      'menu.vision_timeout_ms',
      'menu.vision_image',
      'ordering.providers',
      'ordering.attribution_window_hours',
    ]) {
      await expect(page.getByRole('heading', { name: key, exact: true }), key).toBeVisible();
    }

    /*
     * The registry as a restaurant's link form resolves it, not the row: a key
     * no adapter implements is saved, and the page lists it as offered to
     * nobody rather than as an integration. Restored through the same editor.
     */
    const editor = page
      .locator('article')
      .filter({ has: page.getByRole('heading', { name: 'ordering.providers', exact: true }) });
    const save = async (value: string): Promise<void> => {
      // The editor is drawn on request (TASK-161), and a reload closes it.
      await editor.getByRole('button', { name: 'Edit ordering.providers', exact: true }).click();
      await editor.getByLabel('Scope', { exact: true }).fill('global');
      await editor.getByLabel('Value', { exact: true }).fill(value);
      await editor.getByRole('button', { name: 'Save' }).click();
      await expect(editor.getByText(/Saved, and recorded/u)).toBeVisible({ timeout: 30_000 });
    };
    try {
      await save('["direct","ghost"]');
      await page.reload();
      await expect(page.getByTestId('ordering-unregistered')).toContainText('ghost');
      await expect(providers.getByRole('cell', { name: 'ghost', exact: true })).toHaveCount(0);
    } finally {
      await page.goto('/restaurants/menus-ordering');
      await save('["direct"]');
    }
    await page.reload();
    await expect(page.getByTestId('ordering-unregistered')).toHaveCount(0);
  });

  test('Campaigns: a planted campaign is approved from the queue, then suspended and reinstated', async ({
    page,
  }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    test.setTimeout(120_000);
    await useSession(page, session);

    const businessId = randomUUID();
    const name = `${PREFIX} ${RUN}`;
    const campaign = await plantReviewCampaign({ businessId, name });

    await page.goto(`/advertising/campaigns?businessId=${businessId}`);
    await expect(page.getByRole('heading', { name: 'Review queue' })).toBeVisible();
    await page.getByRole('link', { name }).click();
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();

    // A rejection needs a reason: refused here, nothing stored.
    await page.getByRole('button', { name: 'Reject' }).click();
    await expect(page.getByText('A note is required.').filter({ visible: true })).toBeVisible();
    expect((await campaignRow(campaign.id))?.status).toBe('in_review');

    await fill(page, 'Note (approve)', 'Looks fine');
    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText(/Approve: recorded/u).filter({ visible: true })).toBeVisible();
    expect((await campaignRow(campaign.id))?.status).toBe('active');

    await fill(page, 'Note (suspend)', 'Misleading creative');
    await page.getByRole('button', { name: 'Suspend' }).click();
    await expect(page.getByText(/Suspend: recorded/u).filter({ visible: true })).toBeVisible();
    expect((await campaignRow(campaign.id))?.status).toBe('suspended');

    await fill(page, 'Note (reinstate)', 'Creative fixed');
    await page.getByRole('button', { name: 'Reinstate' }).click();
    await expect(page.getByText(/Reinstate: recorded/u).filter({ visible: true })).toBeVisible();
    expect((await campaignRow(campaign.id))?.status).toBe('active');

    await fill(page, 'Quality', '0.75');
    await page.getByRole('button', { name: 'Save quality' }).click();
    await expect(
      page.getByText('Quality saved.', { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    expect((await campaignRow(campaign.id))?.quality).toBe('0.750');

    // The status log shows every move, append-only.
    const history = page.getByRole('table', { name: /Every status move/u });
    // The header row, then approve, suspend and reinstate (a planted row has no creation move).
    await expect(history.getByRole('row')).toHaveCount(4);
  });

  test('Featured: a result is pinned for one phrase, then retired', async ({ page }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);

    await page.goto('/discovery/featured');
    const create = page.locator('form').filter({ has: page.getByRole('button', { name: 'Pin' }) });
    await expect(async () => {
      await create.getByLabel('Pinned id', { exact: true }).fill(randomUUID());
      await create.getByLabel('Only for the query', { exact: true }).fill('pizza near me');
      await create.getByLabel('Why it is pinned', { exact: true }).fill(SLOT_NOTE);
      await expect(create.getByLabel('Why it is pinned', { exact: true })).toHaveValue(SLOT_NOTE);
    }).toPass();
    await create.getByRole('button', { name: 'Pin' }).click();

    await expect(
      page.getByText('Pinned.', { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    const row = page.getByRole('row').filter({ hasText: SLOT_NOTE }).filter({ visible: true });
    await expect(row).toBeVisible();
    await expect(row).toContainText('pizza near me');

    await row.getByRole('button', { name: 'Retire' }).click();
    await expect(
      page.getByText('Retired.', { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('row').filter({ hasText: SLOT_NOTE }).filter({ visible: true }),
    ).toHaveCount(0);
  });

  test('Search: a reindex is queued with its reason', async ({ page }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);

    await page.goto('/discovery/search');
    await page.getByRole('checkbox', { name: 'product' }).check();
    await fill(page, 'Reason', `${PREFIX} smoke`);
    await page.getByRole('button', { name: 'Reindex' }).click();
    await expect(page.getByText(/Queued job .* for product\./u)).toBeVisible();
  });

  test('Questionnaires: a category gets its first questionnaire, and a bad one keeps the text', async ({
    page,
  }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);

    const category = await seedCategory(CATEGORY_SLUG);
    await page.goto('/services-marketplace/projects/questionnaires');
    await fill(page, 'Category id', category.id);
    await page.getByRole('button', { name: 'Open' }).click();
    await expect(page.getByText('has no questionnaire of its own')).toBeVisible();

    const questions = page.getByLabel('Questions (JSON)');
    await questions.fill(
      '[{"key":"rooms","type":"single_choice","label":"Rooms","required":true}]',
    );
    await page.getByRole('button', { name: 'Save questionnaire' }).click();
    await expect(page.getByText(/questions\.0\.options/u)).toBeVisible();
    // A refusal keeps what was typed (P88e), and nothing was written.
    await expect(questions).toHaveValue(/single_choice/u);
    expect(await questionnaireRow(category.id)).toBeUndefined();

    await questions.fill(
      '[{"key":"rooms","type":"number","label":"How many rooms?","required":true}]',
    );
    await page.getByRole('button', { name: 'Save questionnaire' }).click();
    await expect(page.getByText('Saved.', { exact: true }).filter({ visible: true })).toBeVisible();
    const stored = await questionnaireRow(category.id);
    expect(stored?.version).toBe(1);
    expect(stored?.active).toBe(true);
    expect(JSON.stringify(stored?.questions)).toContain('How many rooms?');
  });

  test('the Read-only Auditor reads the P95 consoles and is offered no decision', async ({
    page,
  }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, auditorSession);

    await page.goto('/advertising/campaigns?status=all');
    await expect(page.getByRole('heading', { level: 1, name: 'Campaigns' })).toBeVisible();
    await expect(page.getByText('could not be read')).toHaveCount(0);

    await page.goto('/discovery/featured');
    await expect(page.getByRole('button', { name: 'Pin' })).toHaveCount(0);
    await expect(page.getByText('needs permission.search.edit')).toBeVisible();

    await page.goto('/discovery/search');
    await expect(page.getByRole('button', { name: 'Reindex' })).toHaveCount(0);

    await page.goto('/services-marketplace/projects');
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
  });
});
