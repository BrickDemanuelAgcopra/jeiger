/**
 * Advertising ▸ Boosts/Spotlights, in a browser (`ADS-2`, `EVT-10`; P87e ·
 * TASK-087e).
 *
 * This console is the one thing on the platform that puts an Event Boost on
 * sale. `ad_packages` ships **empty**, nothing else in any app writes one, and
 * `PromotionService` refuses a purchase with no package — so until this screen
 * existed, `EVT-10` was a feature nobody could turn on (P86c's rule). The
 * claim worth proving is therefore the whole round trip: an operator fills the
 * form, and the **table** holds what they typed.
 *
 * ## The two prices are the point, not decoration
 *
 * A package priced once cannot catch PRD §12 q681, where
 * `AdsStore.withPrices` read through the repository and TypeORM's identity map
 * deduplicated the rows by `package_id` — the entity's only primary column —
 * so a package priced in two markets answered with exactly one of them. Every
 * earlier test and every earlier walk priced a package once. This one does
 * not, and it asserts the read **and** the table, because a form that shows
 * one price and a table that holds two is how the next save silently deletes
 * the other.
 */

import { expect, type Locator, test } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  adPackagePrices,
  apiIsUp,
  cleanUpAccounts,
  cleanUpAdPackages,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p87eads';
const CODE = `${PREFIX}-boost-7`;
const PATH = '/advertising/boosts-spotlights';

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let session: readonly import('@playwright/test').Cookie[] = [];
let auditorSession: readonly import('@playwright/test').Cookie[] = [];

/**
 * Fill a field and confirm it holds the text before anything is saved. WebKit
 * left an edited, prefilled Prices box unchanged after `fill()`, so the save
 * resubmitted the old list and answered "Saved." (TASK-096; the
 * `broadcasts.spec.ts` rule in apps/web).
 */
async function typeInto(field: Locator, value: string): Promise<void> {
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await cleanUpAdPackages(PREFIX);
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  /*
   * The Read-only Auditor holds every **non-mutating** internal permission by
   * derivation, which is the whole of why this node asks for
   * `permission.ad.read` rather than the section's `…manage`.
   */
  auditor = await seedStaff({ prefix: `${PREFIX}ro`, role: 'readonly_auditor' });
  session = await sessionCookies(browser, admin);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpAdPackages(PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

test.describe('the promotion catalogue', () => {
  test.describe.configure({ mode: 'serial' });

  test('creates a package with two prices, and the table holds both', async ({ page }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto(PATH);

    await expect(page.getByRole('heading', { name: 'Boosts/Spotlights', level: 1 })).toBeVisible();

    const form = page.getByTestId('create-package');
    await typeInto(form.getByLabel('Code'), CODE);
    await form.getByLabel('Kind').selectOption('event_boost');
    await typeInto(form.getByLabel('Name'), 'Event Boost, 7 days');
    await typeInto(form.getByLabel('Runs for (days)'), '7');
    await typeInto(form.getByLabel('Description'), 'Seen first in search for a week.');
    // One line per price, in minor units — the same syntax Subscriptions ▸
    // Consumables uses, because it is the same parser.
    await typeInto(form.getByLabel('Prices'), '* USD 2500\nGB GBP 1999');
    await form.getByRole('button', { name: 'Create package' }).click();

    await expect(page.getByText(/^Created\./u)).toBeVisible();

    // The table, not the form: what was stored is the only thing that matters.
    expect(await adPackagePrices(CODE)).toEqual([
      { country: null, currency: 'USD', amountMinor: 2500 },
      { country: 'GB', currency: 'GBP', amountMinor: 1999 },
    ]);
  });

  test('shows both prices back, so the next save cannot lose one', async ({ page }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto(PATH);

    /*
     * q681's assertion. `PUT` replaces the **whole** price list and the edit
     * form is prefilled from this read, so a read that dropped the GB row
     * would turn the next Save into a silent deletion.
     */
    const row = page.getByRole('row', { name: new RegExp(CODE, 'u') });
    await expect(row).toContainText('* $25.00');
    await expect(row).toContainText('GB £19.99');
    await expect(row).toContainText('off sale');

    const editor = page.getByTestId(`edit-package-${CODE}`);
    await expect(editor.getByLabel('Prices')).toHaveValue('* USD 2500\nGB GBP 1999');
  });

  test('puts it on sale, and that is the only thing that changed', async ({ page }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto(PATH);

    const editor = page.getByTestId(`edit-package-${CODE}`);
    await editor.getByLabel('On sale').check();
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(/^Saved\./u)).toBeVisible();

    await page.reload();
    await expect(page.getByRole('row', { name: new RegExp(CODE, 'u') })).toContainText('on sale');
    // Both prices survived a save that was about something else entirely.
    expect(await adPackagePrices(CODE)).toHaveLength(2);
  });

  test('refuses a price line it cannot read, and stores nothing', async ({ page }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto(PATH);

    const editor = page.getByTestId(`edit-package-${CODE}`);
    // Not "COUNTRY CURRENCY AMOUNT", and a decimal is refused outright:
    // money here is integer minor units and `25.00` is not 2500.
    await typeInto(editor.getByLabel('Prices'), 'GB GBP 19.99');
    await editor.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText(/is not COUNTRY CURRENCY AMOUNT/u)).toBeVisible();
    expect(await adPackagePrices(CODE)).toHaveLength(2);
  });
});

test.describe('what the console explains rather than edits', () => {
  test('names the cap and the flags, and links Spotlight to the screens that own it', async ({
    page,
  }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto(PATH);

    // `ads.organizer_boosts_max` reached `GET /admin/ads/rules` at P87e: it
    // was added with the Event Boost and left out of `EXPLAINED_KEYS`, so the
    // one key bounding a person's boosts was the one the console could not
    // resolve. Found by building the first caller.
    await expect(page.getByText('ads.organizer_boosts_max')).toBeVisible();
    await expect(page.getByText('ranking.weights.sponsorship')).toBeVisible();

    // One rule has one home: a Spotlight is a wallet credit, and this screen
    // links to the two that own it rather than offering a second editor.
    await expect(
      page.getByRole('link', { name: 'Dating ▸ Notes/SuperSwipes/Spotlights' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Subscriptions ▸ Consumables' })).toBeVisible();
  });

  test('offers no decision on a boost — the review queue is somebody else’s', async ({ page }) => {
    test.skip(admin === undefined, STACK_REQUIRED);
    await useSession(page, session);
    await page.goto(PATH);

    // Approving, rejecting and suspending belong where their audit trail is.
    await Promise.all(
      ['Approve', 'Reject', 'Suspend', 'Reinstate'].map(async (verb) =>
        expect(page.getByRole('button', { name: verb })).toHaveCount(0),
      ),
    );
  });
});

test.describe('the Read-only Auditor', () => {
  test('sees the catalogue and is offered no form', async ({ page }) => {
    test.skip(auditor === undefined, STACK_REQUIRED);
    await useSession(page, auditorSession);
    await page.goto(PATH);

    // The console is readable at all only because the node asks for
    // `permission.ad.read`, which is non-mutating and therefore part of the
    // auditor's *derived* grant.
    await expect(page.getByRole('heading', { name: 'Boosts/Spotlights', level: 1 })).toBeVisible();
    await expect(page.getByRole('row', { name: new RegExp(CODE, 'u') })).toBeVisible();

    await expect(page.getByTestId('create-package')).toHaveCount(0);
    await expect(page.getByTestId(`edit-package-${CODE}`)).toHaveCount(0);
  });
});
