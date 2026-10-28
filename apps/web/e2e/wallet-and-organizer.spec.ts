/**
 * TASK-094b · the wallet, organizer verification and the deletion screen's
 * store notice (`PAY-1`, `PAY-2`, `VER-2`; feature map §28, §30; PRD §12
 * q436, q498).
 *
 * What is asserted is what the server stored or served, never only the text:
 *
 * 1. `/settings/wallet` asks a visitor to sign in and comes back; signed in it
 *    draws the three kinds `GET /me/wallet` answers and a planted pack at the
 *    price `GET /me/wallet/skus` quotes, and pressing Buy reaches the API —
 *    locally Stripe is not configured, so the answer is the 503 the screen
 *    words as "nothing was charged" (any of the three answers the screen is
 *    built for passes, never a validation refusal). Buying is gated since
 *    TASK-210: the suite turns `consumables` on and grants `wallet.purchase`,
 *    and puts both back.
 * 2. Organizer verification is reached from `/settings/verification`; two
 *    scans go up as the account's own `verification` media and the request is
 *    **stored** pending, about the account, naming exactly those two media —
 *    then the page says so and offers no second request while it is pending.
 * 3. The deletion screen says nothing about stores to an account no store
 *    bills, and names the App Store, with its own manage link, once an App
 *    Store subscription is live (q498).
 * 4. Each screen passes axe (WCAG 2.1 AA).
 *
 * One account, signed up once: `THROTTLE_BUCKETS.auth` is twenty sign-ins a
 * minute and the suite runs near it.
 */

import { crc32, deflateSync } from 'node:zlib';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { storeManageUrl } from '@jeiger/contracts';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUpAccounts,
  cleanUpConsumableSkus,
  cleanUpOrganizerVerifications,
  cleanUpStoreSubscriptions,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  grantConsumerCapability,
  organizerVerificationsOf,
  plantConsumableSku,
  plantStoreSubscription,
  restoreFlagState,
  revokeConsumerCapability,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p94b';
const SKU = 'p94b-superswipe-5';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** One PNG chunk: length, type, data, CRC-32 over type and data. */
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * A real PNG of one flat colour — the media pipeline decides a file by its
 * magic bytes and decodes it with `sharp`, so a named-but-empty file is not a
 * stand-in for a scan.
 */
function png(width: number, height: number, shade: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, no interlace
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, shade)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

/** WCAG 2.1 A and AA; `color-contrast` is `a11y.spec.ts`'s tracked palette failure. */
async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(violations, JSON.stringify(violations.map((v) => [v.id, v.nodes.length]))).toEqual([]);
}

test.describe('PAY-2 / VER-2 — the wallet, organizer verification and erasure (P94b)', () => {
  test.describe.configure({ mode: 'serial' });

  let page: Page;
  let userId = '';
  let consumablesFound = '';

  test.beforeAll(async ({ browser }: { browser: Browser }) => {
    test.setTimeout(120_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpConsumableSkus(PREFIX);
    await cleanUpAccounts(PREFIX);
    await plantConsumableSku({ code: SKU, kind: 'superswipe', quantity: 5, amountMinor: 499 });
    // TASK-210: buying a pack is `wallet.purchase`, behind `consumables` (off by default).
    consumablesFound = await flagStateOf('consumables');
    await enableFlag('consumables');

    page = await (await browser.newContext()).newPage();
    const account = freshAccount();
    account.displayName = `${PREFIX} ${account.displayName}`;
    await registerThroughForm(page, account);
    userId = await userIdByDisplayName(account.displayName);
    await grantConsumerCapability('wallet.purchase', true, userId);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await page?.context().close();
    if (consumablesFound !== '') await restoreFlagState('consumables', consumablesFound);
    await revokeConsumerCapability('wallet.purchase', userId === '' ? undefined : userId);
    if (userId !== '') {
      await cleanUpStoreSubscriptions([userId]);
      await cleanUpOrganizerVerifications([userId]);
    }
    await cleanUpConsumableSkus(PREFIX);
    await cleanUpAccounts(PREFIX);
  });

  test('a visitor is asked to sign in and brought back to the wallet', async ({
    page: visitor,
  }) => {
    await visitor.goto('/settings/wallet');
    await visitor.waitForURL(/\/login\?next=%2Fsettings%2Fwallet/u);
  });

  test('the wallet draws the API’s balances and packs, and Buy reaches the API', async () => {
    await page.goto('/settings');
    await page.getByRole('link', { name: /^Wallet/u }).click();
    await page.waitForURL(/\/settings\/wallet$/u);

    const kinds = shown(page, 'wallet-kind');
    await expect(kinds).toHaveCount(3);
    await expect(
      kinds.evaluateAll((items) => items.map((item) => item.dataset['kind'])),
    ).resolves.toEqual(['superswipe', 'spotlight', 'note']);

    const pack = page.locator(`[data-testid="wallet-pack"][data-sku="${SKU}"]`);
    await expect(pack).toBeVisible();
    const buy = pack.getByRole('button', { name: /Buy 5 for £4\.99/u });
    await expect(buy).toBeVisible();
    await axe(page);

    await buy.click();
    // Locally no Stripe secret is configured: the API answers 503 and the
    // screen says nothing was charged. With Stripe configured the answer is a
    // client secret (the card step, or the no-publishable-key sentence).
    await expect(
      pack
        .getByText(/nothing was charged/u)
        .or(pack.getByTestId('wallet-pay-step'))
        .or(pack.getByTestId('wallet-no-stripe')),
    ).toBeVisible({ timeout: 15_000 });
    await expect(pack.getByText(/Choose a pack first/u)).toHaveCount(0);
  });

  test('organizer verification stores a request naming the account’s own scans', async () => {
    await page.goto('/settings/verification');
    await page.getByRole('link', { name: 'Verify as an organizer' }).click();
    await page.waitForURL(/\/settings\/verification\/organizer$/u);
    await expect(shown(page, 'organizer-standing')).toHaveAttribute('data-state', 'none');
    await axe(page);

    await page.getByLabel('Documents').setInputFiles([
      { name: 'certificate.png', mimeType: 'image/png', buffer: png(64, 48, 200) },
      { name: 'charity-letter.png', mimeType: 'image/png', buffer: png(48, 64, 90) },
    ]);
    const reference = page.getByLabel('Registration or charity number (optional)');
    await expect(async () => {
      await reference.fill('CH-1234');
      await expect(reference).toHaveValue('CH-1234');
    }).toPass();
    await shown(page, 'organizer-verification-submit').click();

    await page.waitForURL(/\/settings\/verification\/organizer\?done=pending$/u, {
      timeout: 30_000,
    });
    await expect(shown(page, 'organizer-standing')).toHaveAttribute('data-state', 'pending');
    await expect(shown(page, 'organizer-pending')).toBeVisible();
    await expect(shown(page, 'organizer-verification-form')).toHaveCount(0);
    await expect(shown(page, 'organizer-request')).toHaveCount(1);

    const stored = await organizerVerificationsOf(userId);
    expect(stored).toEqual([
      {
        status: 'pending',
        subjectType: 'user',
        reference: 'CH-1234',
        documents: 2,
        ownDocuments: 2,
      },
    ]);
    await axe(page);
  });

  test('the deletion screen names a store only when one is still billing', async () => {
    await page.goto('/settings/danger');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Delete your account' }),
    ).toBeVisible();
    await expect(shown(page, 'danger-store-notice')).toHaveCount(0);

    await plantStoreSubscription(userId, 'apple');
    await page.reload();
    const notice = shown(page, 'danger-store-notice');
    await expect(notice).toContainText('Deleting your account does not cancel it');
    await expect(
      notice.getByRole('link', { name: 'Manage App Store subscriptions' }),
    ).toHaveAttribute('href', storeManageUrl('apple'));
    await expect(notice.getByRole('link', { name: /Google Play/u })).toHaveCount(0);
    await axe(page);
  });
});
