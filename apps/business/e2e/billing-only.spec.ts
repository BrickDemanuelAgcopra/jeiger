/**
 * P33's second acceptance criterion:
 *
 * > a Billing Only role cannot edit the listing.
 *
 * ## Three assertions, because there are three places it could go wrong
 *
 * 1. **The link is not drawn.** `visibleNodes` filters the navigation by the
 *    per-listing permission list, and Billing Only holds one permission.
 * 2. **The URL, forced anyway, renders a refusal that names the permission.**
 *    A hidden link is presentation; somebody with the URL must still be
 *    refused, and told what would let them through.
 * 3. **The API refuses the write with that account's own token — 403 — while
 *    the section it *does* hold still answers 200.** This is the one that
 *    matters. Without it the first two could both be true of an app whose API
 *    lets anybody edit anything, and the criterion would be satisfied by
 *    hiding a button.
 *
 * The fourth, on the same page: **no code names the role**. That is asserted in
 * `test/unit/nav.test.ts` against the catalogue, because a browser cannot see
 * the difference between "drawn from a permission" and "special-cased".
 */

import { expect, test } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p33billing';

interface Fixtures {
  readonly member: Account;
  readonly businessId: string;
  readonly businessName: string;
}

let fixtures: Fixtures | undefined;

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  const unique = Date.now().toString(36);
  const businessName = `${PREFIX} Cafe ${unique}`;

  const [member, category] = await Promise.all([
    seedAccount(PREFIX),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);

  const business = await seedUnclaimedBusiness({
    name: businessName,
    slug: `${PREFIX}-cafe-${unique}`,
    categoryId: category.id,
  });

  /*
   * The grant is written directly rather than through the team screen, because
   * the spec is about what the role *can do* rather than about how it was
   * given — and granting it through the dashboard would need a second account
   * holding `permission.team.manage`, which is a different test.
   */
  await grantBusinessRole({
    userId: member.userId,
    businessId: business.id,
    role: 'business.billing_only',
  });

  fixtures = { member, businessId: business.id, businessName };
});

test.afterAll(async () => {
  if (await databaseIsLocal()) await cleanUp(PREFIX);
});

test.beforeEach(() => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
});

test('the listing section is not drawn for a Billing Only member', async ({ page }) => {
  const seeded = fixtures;
  if (seeded === undefined) return;

  await signIn(page, seeded.member);
  await expect(page).toHaveURL(new RegExp(`/b/${seeded.businessId}$`, 'u'));

  const nav = page.getByRole('navigation', { name: /dashboard sections/iu });
  await expect(nav).toBeVisible();

  // The one it holds.
  await expect(nav.getByRole('link', { name: /^billing$/iu })).toBeVisible();

  /*
   * Everything `permission.business.edit`, `permission.product.manage`,
   * `permission.inbox.manage` and `permission.team.manage` gate. Asserted in
   * parallel because each is a query against one already-loaded page rather
   * than a navigation — there is nothing sequential about them.
   */
  await Promise.all(
    [/^listing$/iu, /^hours$/iu, /^products$/iu, /^team$/iu, /^inbox$/iu].map(async (section) =>
      expect(nav.getByRole('link', { name: section })).toHaveCount(0),
    ),
  );
});

test('the listing URL, forced, refuses and names the permission', async ({ page }) => {
  const seeded = fixtures;
  if (seeded === undefined) return;

  await signIn(page, seeded.member);
  await page.goto(`/b/${seeded.businessId}/listing`);

  /*
   * The permission, not "you do not have access". Naming it tells their Owner
   * exactly what to grant, and it is the same string the API refuses with — so
   * a support conversation about it has one vocabulary rather than two.
   */
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'permission.business.edit',
  );

  // And no editor behind it.
  await expect(page.getByRole('button', { name: /^save$/iu })).toHaveCount(0);
  await expect(page.getByLabel(/description/iu)).toHaveCount(0);
});

test('the API refuses the write with this account’s own token, and still serves billing', async () => {
  const seeded = fixtures;
  if (seeded === undefined) return;

  // The assertion that makes the other two mean something: the refusal is at
  // the API, with this account's real credentials, not in the markup.
  const edit = await apiAs(seeded.member, `/businesses/${seeded.businessId}`, {
    method: 'PATCH',
    body: { description: 'Billing Only should not be able to write this.' },
  });
  expect(edit.status).toBe(403);

  const products = await apiAs(seeded.member, `/businesses/${seeded.businessId}/products`);
  expect(products.status).toBe(403);

  const team = await apiAs(seeded.member, `/businesses/${seeded.businessId}/team`);
  expect(team.status).toBe(403);

  /*
   * And the one it does hold answers. Without this the test would pass against
   * an account that is simply broken, which proves nothing about the role.
   */
  const billing = await apiAs(seeded.member, '/me/billing');
  expect(billing.ok).toBe(true);

  const memberships = await apiAs(seeded.member, '/me/businesses');
  expect(memberships.ok).toBe(true);

  const payload = (await memberships.json()) as {
    items: { id: string; permissions: string[]; roles: string[] }[];
  };
  const listing = payload.items.find((item) => item.id === seeded.businessId);

  // The per-listing resolution this whole app is built on: one permission, and
  // it is the billing one.
  expect(listing?.permissions).toEqual(['permission.billing.manage']);
  expect(listing?.roles).toEqual(['business.billing_only']);
});

test('the billing section itself is reachable and renders', async ({ page }) => {
  const seeded = fixtures;
  if (seeded === undefined) return;

  await signIn(page, seeded.member);
  await page.goto(`/b/${seeded.businessId}/billing`);

  await expect(page.getByRole('heading', { name: /billing/iu, level: 1 })).toBeVisible();
  // The plan panel, which is the whole of what this role is for.
  await expect(page.getByRole('heading', { name: /^plan$/iu })).toBeVisible();
});
