/**
 * Group and network capabilities resolve from the organizer who holds the plan
 * (ADR-177, TASK-217, PRD §12 q868, q917).
 *
 * The route gate itself, over HTTP, with nobody promoted: the Co-organizer, the
 * Network Admin and the stranger are `consumer` accounts, as registration made
 * them, and the `branding` / `sponsors` cells are on the **organizer** Starter
 * plan only, which the Primary Organizer and the founder hold.
 *
 * Each write sends a body the DTO refuses (`forbidNonWhitelisted`). Nest runs
 * guards before pipes, so **400 means the gate let the caller through** and
 * nothing was written, while 403 is the gate's refusal and its
 * `details.reason` says which step refused.
 *
 * - a Co-organizer with no plan of their own passes the group's branding gate
 *   on the Primary Organizer's plan;
 * - a Network Admin passes the network's sponsors gate on the founder's plan;
 * - a signed-in stranger is refused by `RolesGuard` before `can()` runs: a 403
 *   with no pipeline reason;
 * - `GET /me/can?groupId=` / `?networkId=` give a member the route's answer;
 * - with `organizer_plan_holder` off, the old refusal returns: `plan`.
 */

import { expect, test } from '@playwright/test';

import {
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpGroups,
  cleanUpNetworks,
  databaseIsLocal,
  grantBusinessRole,
  organizerPlanCell,
  seedAccount,
  seedOrganizer,
  seedStaff,
  setFlagState,
  setOrganizerPlanCell,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 't217oph';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The flags these routes need, each put back as found. */
const FLAGS = ['page_upgrades', 'sponsors', 'pro_networks', 'organizer_plan_holder'] as const;
/** The organizer Starter cells the holders' plan needs, each put back as found. */
const CELLS = ['branding', 'sponsors', 'network.create'] as const;

interface Fixtures {
  readonly primary: Account;
  readonly coOrganizer: Account;
  readonly networkAdmin: Account;
  readonly stranger: Account;
  readonly groupId: string;
  readonly networkId: string;
  readonly previousFlags: Readonly<Record<string, string>>;
  readonly previousCells: Readonly<Record<string, unknown>>;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  await cleanUpNetworks(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);

  const primary = await seedOrganizer(`${PREFIX}pri`);
  const coOrganizer = await seedAccount(`${PREFIX}coo`);
  const networkAdmin = await seedAccount(`${PREFIX}nad`);
  const stranger = await seedAccount(`${PREFIX}str`);
  const reviewer = await seedStaff(`${PREFIX}rev`, 'community_manager');

  const previousFlags: Record<string, string> = {};
  for (const flag of FLAGS) {
    // oxlint-disable-next-line no-await-in-loop -- four writes, in order.
    previousFlags[flag] = await setFlagState(flag, 'enabled');
  }
  const previousCells: Record<string, unknown> = {};
  for (const cell of CELLS) {
    // oxlint-disable-next-line no-await-in-loop -- each read before it is written.
    previousCells[cell] = await organizerPlanCell(cell);
    // oxlint-disable-next-line no-await-in-loop -- see above.
    await setOrganizerPlanCell(cell, true, [primary.userId]);
  }

  const created = await apiAs(primary, '/groups', {
    method: 'POST',
    body: {
      name: `${PREFIX} Climbers ${UNIQUE}`,
      slug: `${PREFIX}-climbers-${UNIQUE}`,
      membershipPolicy: 'open',
      photoRequired: false,
    },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const group = (await created.json()) as { id: string; status: string };
  if (group.status === 'pending') {
    const decided = await apiAs(reviewer, `/admin/groups/${group.id}/decision`, {
      method: 'POST',
      body: { decision: 'approve', note: 'TASK-217 acceptance run' },
    });
    expect(decided.status, await decided.clone().text()).toBeLessThan(300);
  }

  const founded = await apiAs(primary, '/networks', {
    method: 'POST',
    body: { name: `${PREFIX} Ridge ${UNIQUE}`, slug: `${PREFIX}-ridge-${UNIQUE}` },
  });
  expect(founded.status, await founded.clone().text()).toBe(201);
  const network = (await founded.json()) as { id: string };

  // `grantBusinessRole` writes any scoped role; the scope here is a group and a network.
  await grantBusinessRole({
    userId: coOrganizer.userId,
    businessId: group.id,
    role: 'group.co_organizer',
  });
  await grantBusinessRole({
    userId: networkAdmin.userId,
    businessId: network.id,
    role: 'network.admin',
  });

  fixtures = {
    primary,
    coOrganizer,
    networkAdmin,
    stranger,
    groupId: group.id,
    networkId: network.id,
    previousFlags,
    previousCells,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  // Every flag and cell back where it was: one left on would change the next suite.
  for (const [flag, state] of Object.entries(fixtures.previousFlags)) {
    // oxlint-disable-next-line no-await-in-loop -- in order.
    await setFlagState(flag, state === 'enabled' ? 'enabled' : 'disabled');
  }
  for (const [cell, value] of Object.entries(fixtures.previousCells)) {
    // oxlint-disable-next-line no-await-in-loop -- in order.
    await setOrganizerPlanCell(cell, value, [fixtures.primary.userId]);
  }
  await cleanUpNetworks(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);
});

/** A write the DTO refuses, so only the gate decides 400 versus 403. */
async function probe(account: Account, path: string, method: 'PATCH' | 'POST') {
  const response = await apiAs(account, path, { method, body: { notAField: true } });
  const body = (await response.json()) as { details?: { reason?: string } };
  return { status: response.status, reason: body.details?.reason };
}

const branding = (account: Account) =>
  probe(account, `/groups/${fixtures!.groupId}/branding`, 'PATCH');
const networkSponsor = (account: Account) =>
  probe(account, `/networks/${fixtures!.networkId}/sponsors`, 'POST');

/** `GET /me/can`'s answer for `sponsors`, about the subject named. */
async function read(account: Account, subject: string) {
  const response = await apiAs(account, `/me/can?keys=sponsors&${subject}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    decisions: { sponsors?: { allowed: boolean; reason?: string } };
  };
  return body.decisions.sponsors;
}

test('a Co-organizer passes the group’s gate on the Primary Organizer’s plan; a stranger is refused first', async () => {
  test.skip(skipReason !== undefined, skipReason);
  const { primary, coOrganizer, stranger } = fixtures!;

  // Past the gate, refused by the DTO: nothing was written.
  expect(await branding(primary)).toEqual({ status: 400, reason: undefined });
  expect(await branding(coOrganizer)).toEqual({ status: 400, reason: undefined });

  // `RolesGuard`'s refusal carries no pipeline reason: `can()` never ran.
  expect(await branding(stranger)).toEqual({ status: 403, reason: undefined });
});

test('a Network Admin passes the network’s sponsors gate on the founder’s plan', async () => {
  test.skip(skipReason !== undefined, skipReason);
  const { networkAdmin, stranger } = fixtures!;

  expect(await networkSponsor(networkAdmin)).toEqual({ status: 400, reason: undefined });
  expect(await networkSponsor(stranger)).toEqual({ status: 403, reason: undefined });
});

test('GET /me/can?groupId= and ?networkId= give a member the route’s answer and a stranger their own', async () => {
  test.skip(skipReason !== undefined, skipReason);
  const { coOrganizer, networkAdmin, stranger, groupId, networkId } = fixtures!;

  expect((await read(coOrganizer, `groupId=${groupId}`))?.allowed).toBe(true);
  expect((await read(networkAdmin, `networkId=${networkId}`))?.allowed).toBe(true);
  // Their own: a consumer account's plans hold no organizer cell.
  expect((await read(stranger, `groupId=${groupId}`))?.allowed).toBe(false);
});

test('with organizer_plan_holder off, the caller’s plans answer again: plan', async () => {
  test.skip(skipReason !== undefined, skipReason);
  const { primary, coOrganizer, networkAdmin } = fixtures!;

  await setFlagState('organizer_plan_holder', 'disabled');
  try {
    expect(await branding(coOrganizer)).toEqual({ status: 403, reason: 'plan' });
    expect(await networkSponsor(networkAdmin)).toEqual({ status: 403, reason: 'plan' });
    // The Primary Organizer holds the plan either way.
    expect(await branding(primary)).toEqual({ status: 400, reason: undefined });
  } finally {
    await setFlagState('organizer_plan_holder', 'enabled');
  }
});
