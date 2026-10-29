/**
 * Business capabilities resolve from the business acted on (ADR-176, TASK-198b,
 * PRD §12 q543, q868).
 *
 * The route gate itself, over HTTP, with nobody promoted: the owner and the
 * host are both `consumer` accounts, as registration made them, and the
 * Reservations cell is on the **business** audience's default plan only.
 *
 * Each write sends a body the settings DTO refuses (`forbidNonWhitelisted`).
 * Nest runs guards before pipes, so **400 means the gate let the caller
 * through** and nothing was written, while 403 is the gate's refusal and its
 * `details.reason` says which step refused.
 *
 * - the owner and a Restaurant Host (a scoped role, no plan of their own) pass;
 * - a signed-in stranger is refused by `RolesGuard` before `can()` runs: a 403
 *   with no pipeline reason;
 * - with `business_plan_holder` off, the old refusal returns: `plan`;
 * - `GET /me/can?businessId=` gives the host the route's answer, and the
 *   stranger their own.
 */

import { expect, test } from '@playwright/test';

import {
  apiAs,
  apiIsUp,
  claimAndApprove,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  openRestaurant,
  restoreRestaurant,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  setFlagState,
  STACK_REQUIRED,
  type Account,
  type RestaurantFlags,
} from './support/fixtures';

const PREFIX = 't198bph';

interface Fixtures {
  readonly owner: Account;
  readonly host: Account;
  readonly stranger: Account;
  readonly businessId: string;
  readonly previous: RestaurantFlags;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  await cleanUp(PREFIX);

  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const owner = await seedAccount(`${PREFIX}own`);
  const host = await seedAccount(`${PREFIX}hst`);
  const stranger = await seedAccount(`${PREFIX}str`);
  const operator = await seedStaff(`${PREFIX}ops`, 'super_admin');
  const category = await seedCategory(`${PREFIX}-restaurants-${unique}`);
  const listing = await seedUnclaimedBusiness({
    name: `${PREFIX} Corner Table ${unique}`,
    slug: `${PREFIX}-corner-table-${unique}`,
    categoryId: category.id,
  });

  await claimAndApprove({ claimant: owner, operator, businessId: listing.id });
  await grantBusinessRole({
    userId: host.userId,
    businessId: listing.id,
    role: 'business.restaurant_host',
  });
  const previous = await openRestaurant(owner.userId);

  fixtures = { owner, host, stranger, businessId: listing.id, previous };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  // Both flags back where they were: one left on would change the next suite.
  await restoreRestaurant(fixtures.previous);
  await cleanUp(PREFIX);
});

/** A settings write the DTO refuses, so only the gate decides 400 versus 403. */
async function probe(account: Account, businessId: string) {
  const response = await apiAs(account, `/businesses/${businessId}/reservations/settings`, {
    method: 'PUT',
    body: { notASetting: true },
  });
  const body = (await response.json()) as { details?: { reason?: string } };
  return { status: response.status, reason: body.details?.reason };
}

test('the owner and a scoped host pass the gate on the business’s plan; a stranger is refused first', async () => {
  test.skip(skipReason !== undefined, skipReason);
  const { owner, host, stranger, businessId } = fixtures!;

  // Past the gate, refused by the DTO: nothing was written.
  expect(await probe(owner, businessId)).toEqual({ status: 400, reason: undefined });
  expect(await probe(host, businessId)).toEqual({ status: 400, reason: undefined });

  // `RolesGuard`'s refusal carries no pipeline reason: `can()` never ran.
  expect(await probe(stranger, businessId)).toEqual({ status: 403, reason: undefined });
});

test('GET /me/can?businessId= gives a member the route’s answer and a stranger their own', async () => {
  test.skip(skipReason !== undefined, skipReason);
  const { host, stranger, businessId } = fixtures!;

  const read = async (account: Account) => {
    const response = await apiAs(account, `/me/can?keys=reservations&businessId=${businessId}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      decisions: { reservations?: { allowed: boolean; reason?: string } };
    };
    return body.decisions.reservations;
  };

  expect((await read(host))?.allowed).toBe(true);
  // Their own: a consumer account's plans hold no Reservations cell.
  expect((await read(stranger))?.allowed).toBe(false);
});

test('with business_plan_holder off, the caller’s plans answer again: plan', async () => {
  test.skip(skipReason !== undefined, skipReason);
  const { owner, host, businessId } = fixtures!;

  await setFlagState('business_plan_holder', 'disabled');
  try {
    expect(await probe(owner, businessId)).toEqual({ status: 403, reason: 'plan' });
    expect(await probe(host, businessId)).toEqual({ status: 403, reason: 'plan' });
  } finally {
    await setFlagState('business_plan_holder', 'enabled');
  }
});
