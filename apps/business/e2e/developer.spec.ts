/**
 * P93c's acceptance, end to end: the Developer portal as its owner uses it,
 * and the two halves its permissions split it into (TASK-093c · "create an
 * application and a key (secret shown once), register a webhook, role checks
 * (developer vs billing halves)").
 *
 * ## Every step is asserted in what the API stores
 *
 * The application, the key and the endpoint are read back through the API as
 * the owner (P83d: the assertion is the row, not the text), and the secrets
 * are checked against what the API keeps of them — a key's `prefix`, an
 * endpoint's `secretHint` — which is also what proves the page drew the real
 * secret rather than something shaped like one. "Shown once" is asserted by
 * reloading the page and finding the secret gone.
 *
 * Nothing is planted by SQL except what a fresh database gives nobody — the
 * listing's owner, the `business` audience, a plan selling `api.access`, an
 * API tier on sale and the `outbound_webhooks` flag — and all of it is
 * restored.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  allowDeveloper,
  apiAs,
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  restoreDeveloper,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
  type DeveloperFixture,
} from './support/fixtures';

const PREFIX = 'p93dev';

interface Fixtures {
  readonly owner: Account;
  readonly administrator: Account;
  readonly billing: Account;
  readonly manager: Account;
  readonly businessId: string;
}

let fixtures: Fixtures | undefined;
let developer: DeveloperFixture | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await restoreDeveloper(undefined, {
    prefix: PREFIX,
    businessId: '00000000-0000-0000-0000-000000000000',
  });
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, administrator, billing, manager, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}adm`),
    seedAccount(`${PREFIX}bill`),
    seedAccount(`${PREFIX}mgr`),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Bakery ${unique}`,
    slug: `${PREFIX}-bakery-${unique}`,
    categoryId: category.id,
  });

  for (const [account, role] of [
    [owner, 'business.owner'],
    [administrator, 'business.administrator'],
    [billing, 'business.billing_only'],
    [manager, 'business.manager'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- four grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId: business.id, role });
  }

  for (const account of [owner, administrator, billing, manager]) {
    // One sign-in per account: the auth bucket is twenty a minute (P83d).
    // oxlint-disable-next-line no-await-in-loop -- sequential, for the throttle.
    cookies.set(account.email, await sessionCookies(browser, account));
  }

  fixtures = { owner, administrator, billing, manager, businessId: business.id };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await restoreDeveloper(developer, { prefix: PREFIX, businessId: fixtures.businessId });
  await cleanUp(PREFIX);
});

test.describe.configure({ mode: 'serial' });

function need(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures as Fixtures;
}

async function as(page: Page, account: Account): Promise<void> {
  await useSession(page, cookies.get(account.email) ?? []);
}

function visible(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function readAs<T>(account: Account, path: string): Promise<T> {
  const response = await apiAs(account, path);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

test('before the owner’s plan sells API access, nothing can be started, and the page says why', async ({
  page,
}) => {
  const { owner, businessId } = need();
  await as(page, owner);

  await page.goto(`/b/${businessId}/developer`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Developer');
  await expect(visible(page, 'application-start-refused')).toHaveAttribute(
    'data-refusal',
    'access:plan',
  );
  await expect(visible(page, 'application-create')).toHaveCount(0);
  const rules = await readAs<{ access: { allowed: boolean; reason: string } }>(
    owner,
    `/businesses/${businessId}/developer/rules`,
  );
  expect(rules.access).toMatchObject({ allowed: false, reason: 'plan' });
});

test('the owner creates an application and a key, sees the secret once, and revokes it', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { owner, businessId } = need();
  developer = await allowDeveloper({ prefix: PREFIX, businessId, ownerUserId: owner.userId });
  await as(page, owner);

  await page.goto(`/b/${businessId}/developer`);
  const create = visible(page, 'application-create');
  await create.getByTestId('application-name').fill('Stock sync');
  await expect(create.getByTestId('application-name')).toHaveValue('Stock sync');
  await create.getByTestId('application-plan').selectOption(developer.tierId);
  await create.getByTestId('application-save').click();
  await page.waitForURL(/\/developer\/[0-9a-f-]{36}\?done=application_created$/u, {
    timeout: 60_000,
  });

  const applications = await readAs<{ id: string; name: string; apiPlanId: string }[]>(
    owner,
    `/businesses/${businessId}/developer/applications`,
  );
  expect(applications).toHaveLength(1);
  const application = applications[0];
  expect(application).toMatchObject({ name: 'Stock sync', apiPlanId: developer.tierId });
  expect(page.url()).toContain(`/developer/${application?.id ?? ''}`);

  // The tier sells places:read and nothing else, so that is the one box drawn.
  const key = visible(page, 'key-create');
  await expect(key.getByRole('checkbox')).toHaveCount(1);
  await expect(key.getByTestId('key-create-scope-places:read')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await key.getByTestId('key-create-name').fill('Server');
  await expect(key.getByTestId('key-create-name')).toHaveValue('Server');
  await key.getByTestId('key-create-submit').click();

  const secretBox = visible(page, 'key-secret-value');
  await expect(secretBox).toBeVisible({ timeout: 30_000 });
  const secret = await secretBox.inputValue();
  expect(secret).toMatch(/^jk_[A-Za-z0-9_-]{43}$/u);

  const keys = await readAs<{ id: string; name: string; prefix: string; status: string }[]>(
    owner,
    `/businesses/${businessId}/developer/applications/${application?.id ?? ''}/keys`,
  );
  expect(keys).toHaveLength(1);
  const stored = keys[0];
  expect(stored).toMatchObject({ name: 'Server', status: 'active' });
  // What the API kept is the start of what the page showed, and nothing more.
  expect(secret.startsWith(stored?.prefix ?? '#')).toBe(true);
  expect(JSON.stringify(keys)).not.toContain(secret);
  // The list refreshed under the secret without dropping it.
  await expect(visible(page, `credential-status-${stored?.id ?? ''}`)).toHaveAttribute(
    'data-status',
    'active',
  );

  await page.reload();
  await expect(visible(page, 'key-secret')).toHaveCount(0);
  expect(await page.content()).not.toContain(secret);

  await visible(page, `credential-revoke-${stored?.id ?? ''}`).click();
  await page.waitForURL(/\?done=key_revoked$/u, { timeout: 60_000 });
  const after = await readAs<{ status: string }[]>(
    owner,
    `/businesses/${businessId}/developer/applications/${application?.id ?? ''}/keys`,
  );
  expect(after[0]?.status).toBe('revoked');
  await expect(visible(page, `credential-revoke-${stored?.id ?? ''}`)).toHaveCount(0);

  // The tier's OpenAPI document, relayed by this app because the API's address is internal.
  await page.goto(`/b/${businessId}/developer/plans`);
  const link = visible(page, `plan-document-${PREFIX}_tier`);
  const href = await link.getAttribute('href');
  expect(href).toBe(`/b/${businessId}/developer/plans/${PREFIX}_tier`);
  const document = await page.request.get(href ?? '');
  expect(document.status()).toBe(200);
  expect(document.headers()['content-disposition']).toContain('attachment');
  expect(((await document.json()) as { openapi?: string }).openapi).toMatch(/^3\./u);
  const unknown = await page.request.get(`/b/${businessId}/developer/plans/no_such_tier`);
  expect(unknown.status()).toBe(404);

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('the owner registers a webhook: a private address is refused on its box, a public one gets its secret once', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { owner, businessId } = need();
  await as(page, owner);
  await page.goto(`/b/${businessId}/developer/webhooks`);
  await expect(visible(page, 'webhook-verify-snippet')).toContainText('createHmac');

  const form = visible(page, 'webhook-register');
  const topic = form.getByRole('checkbox').first();
  await topic.click();
  await expect(topic).toHaveAttribute('aria-checked', 'true');

  // A private address: the service resolves and refuses it, and says so on the URL box.
  await form.getByTestId('webhook-register-url').fill('https://127.0.0.1/hook');
  await expect(form.getByTestId('webhook-register-url')).toHaveValue('https://127.0.0.1/hook');
  await form.getByTestId('webhook-register-submit').click();
  await expect(
    form.getByText('That address is private or reserved.', { exact: false }),
  ).toBeVisible({
    timeout: 30_000,
  });
  await expect(form.getByTestId('webhook-register-url')).toHaveValue('https://127.0.0.1/hook');
  expect(await readAs<unknown[]>(owner, `/businesses/${businessId}/developer/webhooks`)).toEqual(
    [],
  );

  await form.getByTestId('webhook-register-url').fill('https://example.com/jeiger-p93c');
  await expect(form.getByTestId('webhook-register-url')).toHaveValue(
    'https://example.com/jeiger-p93c',
  );
  await form.getByTestId('webhook-register-submit').click();
  const secretBox = visible(page, 'webhook-secret-value');
  await expect(secretBox).toBeVisible({ timeout: 30_000 });
  const secret = await secretBox.inputValue();
  expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/u);

  const endpoints = await readAs<
    { id: string; url: string; topics: string[]; secretHint: string; status: string }[]
  >(owner, `/businesses/${businessId}/developer/webhooks`);
  expect(endpoints).toHaveLength(1);
  expect(endpoints[0]).toMatchObject({ url: 'https://example.com/jeiger-p93c', status: 'active' });
  expect(endpoints[0]?.topics).toHaveLength(1);
  expect(secret.startsWith(endpoints[0]?.secretHint ?? '#')).toBe(true);

  await page.reload();
  await expect(visible(page, 'webhook-secret')).toHaveCount(0);
  await expect(visible(page, `webhook-link-${endpoints[0]?.id ?? ''}`)).toBeVisible();
});

test('an Administrator holds the developer half: the standing, never the invoices or the payer', async ({
  page,
}) => {
  const { administrator, businessId } = need();
  await as(page, administrator);

  await page.goto(`/b/${businessId}`);
  await expect(page.getByRole('link', { name: 'Developer', exact: true })).toBeVisible();

  await page.goto(`/b/${businessId}/developer/billing`);
  await expect(visible(page, 'developer-tab-applications')).toBeVisible();
  await expect(visible(page, 'api-payer')).toBeVisible();
  await expect(visible(page, 'api-needs-billing')).toContainText('permission.billing.manage');
  await expect(visible(page, 'api-invoices-need-billing')).toContainText(
    'permission.billing.manage',
  );
  await expect(visible(page, 'api-become-payer')).toHaveCount(0);

  const invoices = await apiAs(administrator, `/businesses/${businessId}/developer/invoices`);
  expect(invoices.status).toBe(403);
  const become = await apiAs(administrator, `/businesses/${businessId}/developer/billing`, {
    method: 'PUT',
    body: {},
  });
  expect(become.status).toBe(403);
});

test('a Billing Only member holds the billing half: reaches it from Billing and becomes the payer', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { billing, owner, businessId } = need();
  await as(page, billing);

  await page.goto(`/b/${businessId}`);
  await expect(page.getByRole('link', { name: 'Developer', exact: true })).toHaveCount(0);

  await page.goto(`/b/${businessId}/billing`);
  await visible(page, 'billing-developer-link').click();
  await page.waitForURL(`**/b/${businessId}/developer/billing`);
  await expect(visible(page, 'developer-tabs').getByRole('link')).toHaveCount(1);
  await expect(visible(page, 'api-payer-needs-developer')).toContainText(
    'permission.developer.manage',
  );
  await visible(page, 'api-become-payer').click();
  await page.waitForURL('**/developer/billing?done=billing', { timeout: 60_000 });
  const account = await readAs<{ billingUserId: string | null }>(
    owner,
    `/businesses/${businessId}/developer/billing`,
  );
  expect(account.billingUserId).toBe(billing.userId);
  await expect(visible(page, 'developer-done')).toHaveAttribute('data-outcome', 'billing');
  // The standing is the developer's to read (`GET …/billing`), so this member is
  // never told who pays — and the button stays, since pressing it again is harmless.
  await expect(visible(page, 'api-payer')).toHaveCount(0);

  await page.goto(`/b/${businessId}/developer`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'permission.developer.manage',
  );
  const forced = await apiAs(billing, `/businesses/${businessId}/developer/applications`);
  expect(forced.status).toBe(403);
});

test('a Manager is refused the whole portal, and the API refuses it too', async ({ page }) => {
  const { manager, businessId } = need();
  await as(page, manager);

  await page.goto(`/b/${businessId}`);
  await expect(page.getByRole('link', { name: 'Developer', exact: true })).toHaveCount(0);
  for (const path of ['developer', 'developer/webhooks', 'developer/billing']) {
    // oxlint-disable-next-line no-await-in-loop -- three pages, in order, in one tab.
    await page.goto(`/b/${businessId}/${path}`);
    // oxlint-disable-next-line no-await-in-loop -- each page's own heading.
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      'permission.developer.manage',
    );
  }
  const forced = await Promise.all(
    ['rules', 'applications', 'webhooks', 'billing', 'invoices'].map(async (path) => ({
      path,
      status: (await apiAs(manager, `/businesses/${businessId}/developer/${path}`)).status,
    })),
  );
  for (const { path, status } of forced) expect(status, path).toBe(403);
});
