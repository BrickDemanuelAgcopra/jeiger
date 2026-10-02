/* oxlint-disable no-await-in-loop -- each iteration drives the same browser tab, in order. */
/**
 * P101h's acceptance, end to end: lead routing, data feeds, the organization's
 * analytics and its multi-location surveys, as the founder uses them, with the
 * capabilities and the flags revoked and then granted (TASK-101h · "Vitest +
 * Playwright with `enterprise_lead_routing` / `enterprise_data_feeds` granted
 * and revoked; axe").
 *
 * The rule builder is refused at the flag, then at the plan, then saves a rule
 * and a fallback — read back from the API as the founder (P83d). A data feed's
 * register is refused at the flag, then the plan; then a feed is registered
 * (its secret shown once), edited, switched off and on, its secret rotated, a
 * failed delivery sent again (stored `pending`) and the feed deleted.
 *
 * Planted by SQL only what a fresh database gives nobody — two published
 * listings the founder owns, the `business` audience (q543), the plan cells,
 * the flags — and the two rows only a worker writes: a routed lead (routing
 * runs in `api-worker` off a delivered lead) and a failed delivery (a receiver
 * that answered 500). Everything is restored or removed afterwards.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpOrganizations,
  databaseIsLocal,
  defaultPlanCell,
  deliveryStatus,
  grantBusinessRole,
  plantFailedDelivery,
  plantLeadRoute,
  promoteToBusiness,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p101hins';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORGANIZATION_NAME = `${PREFIX} Bakery ${UNIQUE}`;
const FLAGS = [
  'enterprise_organizations',
  'enterprise_lead_routing',
  'enterprise_data_feeds',
  'outbound_webhooks',
] as const;
const CELLS = ['enterprise.organizations', 'enterprise.routing', 'enterprise.feeds'] as const;
const FEED_URL = 'https://example.com/jeiger-p101h';

interface Fixtures {
  readonly founder: Account;
  readonly mate: Account;
  readonly organizationId: string;
  readonly shopA: { readonly id: string; readonly name: string };
  readonly shopB: { readonly id: string; readonly name: string };
}

let fixtures: Fixtures | undefined;
let founderCookies: readonly Cookie[] = [];
const previousFlags = new Map<string, string>();
const previousCells = new Map<string, unknown>();
let feedId: string | undefined;

test.describe.configure({ mode: 'serial' });

async function readAs<T>(account: Account, path: string): Promise<T> {
  const response = await apiAs(account, path);
  expect(response.ok, `${path} → ${String(response.status)}`).toBe(true);
  return (await response.json()) as T;
}

async function sendAs(
  account: Account,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const response = await apiAs(account, path, { method, ...(body === undefined ? {} : { body }) });
  expect(response.ok, `${method} ${path} → ${String(response.status)}`).toBe(true);
  return response.status === 204 ? null : response.json();
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUpOrganizations(PREFIX);
  await cleanUp(PREFIX);

  const [founder, mate, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}mate`),
    seedCategory(`${PREFIX}-cat-${UNIQUE}`),
  ]);
  const shops: { id: string; name: string }[] = [];
  for (const label of ['Soho', 'Leeds']) {
    const name = `${PREFIX} ${label} ${UNIQUE}`;
    const business = await seedUnclaimedBusiness({
      name,
      slug: `${PREFIX}-${label.toLowerCase()}-${UNIQUE}`,
      categoryId: category.id,
    });
    await grantBusinessRole({
      userId: founder.userId,
      businessId: business.id,
      role: 'business.owner',
    });
    shops.push({ id: business.id, name });
  }
  const [shopA, shopB] = shops;
  if (shopA === undefined || shopB === undefined) throw new Error('two listings expected');
  await promoteToBusiness(founder.userId);

  for (const key of FLAGS) previousFlags.set(key, await setFlagState(key, 'disabled'));
  for (const key of CELLS) {
    previousCells.set(key, await defaultPlanCell(key));
    await setDefaultPlanCell(key, null, [founder.userId]);
  }

  // The organization itself is P101e's; found it through the API, as its console would.
  await setFlagState('enterprise_organizations', 'enabled');
  await setDefaultPlanCell('enterprise.organizations', true, [founder.userId]);
  const created = (await sendAs(founder, 'POST', '/organizations', {
    name: ORGANIZATION_NAME,
  })) as {
    id: string;
  };
  const organizationId = created.id;
  await sendAs(founder, 'POST', `/organizations/${organizationId}/locations`, {
    businessId: shopA.id,
    storeCode: 'SOH-01',
  });
  await sendAs(founder, 'POST', `/organizations/${organizationId}/locations`, {
    businessId: shopB.id,
  });
  // A teammate who handles leads everywhere: a Manager at the organization holds the inbox.
  await sendAs(founder, 'POST', `/organizations/${organizationId}/team`, {
    userId: mate.userId,
    role: 'business.manager',
  });

  founderCookies = await sessionCookies(browser, founder);
  fixtures = { founder, mate, organizationId, shopA, shopB };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  for (const [key, state] of previousFlags) {
    await setFlagState(key, state === 'enabled' ? 'enabled' : 'disabled');
  }
  for (const [key, value] of previousCells) {
    await setDefaultPlanCell(key, value, [fixtures.founder.userId]);
  }
  await cleanUpOrganizations(PREFIX);
  await cleanUp(PREFIX);
});

function need(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures as Fixtures;
}

async function asFounder(page: Page): Promise<void> {
  await useSession(page, founderCookies);
}

async function axe(page: Page): Promise<void> {
  // `color-contrast` is the palette's, tracked separately since P28 (`a11y.spec.ts`).
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

const visible = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

/* ------------------------------------------------------------ lead routing */

test('lead routing is refused at the flag, then the plan, then saves a rule and a fallback', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { founder, mate, organizationId, shopA } = need();
  await asFounder(page);

  await page.goto(`/o/${organizationId}`);
  const nav = page.getByRole('navigation', { name: 'Organization' });
  for (const section of ['Lead routing', 'Data feeds', 'Analytics', 'Guest surveys']) {
    await expect(nav.getByRole('link', { name: section, exact: true })).toBeVisible();
  }

  await page.goto(`/o/${organizationId}/routing`);
  await expect(visible(page, 'routing-closed')).toContainText('not available yet');
  await expect(visible(page, 'routing-summary')).toContainText('No rules');
  await expect(page.getByText('No lead has been routed yet.')).toBeVisible();
  await axe(page);

  await setFlagState('enterprise_lead_routing', 'enabled');
  await page.reload();
  await expect(visible(page, 'routing-closed')).toContainText('plan does not include lead routing');

  await setDefaultPlanCell('enterprise.routing', true, [founder.userId]);
  await page.reload();
  const builder = visible(page, 'routing-builder');
  await expect(builder).toBeVisible();

  await builder.getByTestId('routing-add-rule').click();
  const rule = builder.getByTestId('routing-rule-1');
  await expect(async () => {
    await rule.getByLabel('Name', { exact: true }).fill('Soho quotes');
    await expect(rule.getByLabel('Name', { exact: true })).toHaveValue('Soho quotes');
  }).toPass();
  await rule
    .getByTestId('routing-rule-1-location-choices')
    .getByLabel(/SOH-01/u)
    .check();
  await rule.getByTestId('routing-rules-0-action-kind-round_robin').check();
  const rotation = rule.getByTestId('routing-rules-0-action-rotation');
  await rotation.getByLabel(founder.userId, { exact: true }).check();
  await rotation.getByLabel(mate.userId, { exact: true }).check();

  const fallback = builder.getByTestId('routing-fallback');
  await fallback.getByTestId('routing-fallback-kind-member').check();
  await fallback.getByLabel('Person (account id)', { exact: true }).selectOption(mate.userId);
  await axe(page);

  await builder.getByTestId('routing-save').click();
  await expect(visible(page, 'routing-saved')).toHaveText('Rules saved.');

  const stored = await readAs<{
    rules: { name: string; when: unknown[]; action: unknown }[];
    fallback: unknown;
    updatedAt: string | null;
  }>(founder, `/organizations/${organizationId}/lead-routing`);
  expect(stored.updatedAt).not.toBeNull();
  expect(stored.rules).toEqual([
    {
      name: 'Soho quotes',
      when: [{ kind: 'location', businessIds: [shopA.id] }],
      action: { kind: 'round_robin', userIds: [founder.userId, mate.userId] },
    },
  ]);
  expect(stored.fallback).toEqual({ kind: 'member', userId: mate.userId });

  // The log: one lead routed by the rule to the teammate, as the worker would have written it.
  await plantLeadRoute({
    organizationId,
    businessId: shopA.id,
    ruleIndex: 0,
    ruleName: 'Soho quotes',
    assigneeUserId: mate.userId,
  });
  await page.reload();
  const row = page.getByRole('row').filter({ hasText: 'Quote request' });
  await expect(row).toContainText(shopA.name);
  await expect(row).toContainText('Soho quotes');
  await expect(row).toContainText(mate.userId);
  // A reload re-seeds the builder from what was stored.
  await expect(
    visible(page, 'routing-builder')
      .getByTestId('routing-rule-1')
      .getByLabel('Name', { exact: true }),
  ).toHaveValue('Soho quotes');
  await axe(page);
});

/* ------------------------------------------------------------- data feeds */

test('a data feed is refused at the flag, then the plan; registered, edited, rotated, redelivered, deleted', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { founder, organizationId, shopA } = need();
  await asFounder(page);
  await setFlagState('outbound_webhooks', 'enabled');

  await page.goto(`/o/${organizationId}/feeds`);
  await expect(page.getByRole('heading', { name: 'Data feeds', level: 1 })).toBeVisible();
  await expect(visible(page, 'webhook-register-off')).toContainText('not available yet');
  await expect(visible(page, 'webhook-verify-snippet')).toContainText('createHmac');
  await axe(page);

  await setFlagState('enterprise_data_feeds', 'enabled');
  await page.reload();
  await expect(visible(page, 'webhook-register-off')).toContainText('does not include data feeds');

  await setDefaultPlanCell('enterprise.feeds', true, [founder.userId]);
  await page.reload();
  const form = visible(page, 'webhook-register');
  await expect(form).toBeVisible();
  const topic = form.getByTestId('webhook-register-topic-business.updated');
  await topic.click();
  await expect(topic).toHaveAttribute('aria-checked', 'true');
  await expect(async () => {
    await form.getByTestId('webhook-register-url').fill(FEED_URL);
    await expect(form.getByTestId('webhook-register-url')).toHaveValue(FEED_URL);
  }).toPass();
  await form.getByTestId('webhook-register-submit').click();
  const secretBox = visible(page, 'webhook-secret-value');
  await expect(secretBox).toBeVisible({ timeout: 30_000 });
  const secret = await secretBox.inputValue();
  expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/u);

  const feeds = await readAs<
    { id: string; url: string; topics: string[]; secretHint: string; status: string }[]
  >(founder, `/organizations/${organizationId}/developer/webhooks`);
  expect(feeds).toHaveLength(1);
  expect(feeds[0]).toMatchObject({ url: FEED_URL, status: 'active', topics: ['business.updated'] });
  expect(secret.startsWith(feeds[0]?.secretHint ?? '#')).toBe(true);
  feedId = feeds[0]?.id;

  // The secret is that answer's alone.
  await page.reload();
  await expect(visible(page, 'webhook-secret')).toHaveCount(0);
  await visible(page, `webhook-link-${feedId ?? ''}`).click();
  await page.waitForURL(new RegExp(`/o/${organizationId}/feeds/${feedId ?? ''}$`, 'u'));
  await axe(page);

  // Edit: a second topic and a description.
  const edit = visible(page, 'webhook-edit');
  await edit.getByTestId('webhook-edit-topic-review.created').click();
  await edit.getByTestId('webhook-edit-description').fill('The CRM');
  await edit.getByTestId('webhook-edit-submit').click();
  await expect(visible(page, 'developer-done')).toHaveAttribute('data-outcome', 'webhook_saved');
  const edited = await readAs<{ topics: string[]; description: string | null }[]>(
    founder,
    `/organizations/${organizationId}/developer/webhooks`,
  );
  expect(edited[0]?.topics.toSorted()).toEqual(['business.updated', 'review.created']);
  expect(edited[0]?.description).toBe('The CRM');

  // Off, then on.
  await visible(page, 'webhook-toggle').click();
  await expect(visible(page, 'webhook-status')).toHaveAttribute('data-status', 'disabled');
  await visible(page, 'webhook-toggle').click();
  await expect(visible(page, 'webhook-status')).toHaveAttribute('data-status', 'active');

  // Rotate: a new secret, once.
  await visible(page, 'webhook-rotate').click();
  const rotated = visible(page, 'webhook-secret-value');
  await expect(rotated).toBeVisible({ timeout: 30_000 });
  expect(await rotated.inputValue()).not.toBe(secret);

  // A delivery the receiver refused, sent again.
  const delivery = await plantFailedDelivery(feedId ?? '', 'business.updated', shopA.id);
  await page.reload();
  await visible(page, `delivery-link-${delivery.id}`).click();
  await page.waitForURL(new RegExp(`/deliveries/${delivery.id}$`, 'u'));
  await expect(visible(page, 'delivery-status')).toHaveAttribute('data-status', 'failed');
  await axe(page);
  await visible(page, 'delivery-redeliver').click();
  await expect(visible(page, 'developer-done')).toHaveAttribute('data-outcome', 'redelivered');
  expect(await deliveryStatus(delivery.id)).toBe('pending');
  await expect(visible(page, 'delivery-no-redeliver')).toBeVisible();

  // Delete: gone from the API and the list.
  await page.goto(`/o/${organizationId}/feeds/${feedId ?? ''}`);
  await visible(page, 'webhook-delete').click();
  await page.waitForURL(new RegExp(`/o/${organizationId}/feeds\\?done=webhook_deleted$`, 'u'));
  expect(
    await readAs<unknown[]>(founder, `/organizations/${organizationId}/developer/webhooks`),
  ).toEqual([]);
  feedId = undefined;
});

/* ----------------------------------------------------- analytics, surveys */

test('the organization’s analytics and each location’s surveys are drawn, read-only', async ({
  page,
}) => {
  const { organizationId, shopA, shopB } = need();
  await asFounder(page);

  await page.goto(`/o/${organizationId}/analytics`);
  await expect(
    page.getByRole('heading', { name: 'Organization analytics', level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Range' })).toBeVisible();
  await expect(page.getByText('The figures could not be read just now.')).toHaveCount(0);
  await axe(page);

  await page.goto(`/o/${organizationId}/surveys`);
  await expect(page.getByRole('heading', { name: 'Guest surveys', level: 1 })).toBeVisible();
  await expect(visible(page, 'organization-surveys-all')).toBeVisible();
  for (const shop of [shopA, shopB]) {
    await expect(visible(page, `organization-survey-location-${shop.id}`)).toContainText(shop.name);
  }
  // No verb on it (P85f): reading figures changes nothing.
  await expect(page.locator('main form')).toHaveCount(0);
  await axe(page);
});
