/**
 * TASK-100g · §40 Enterprise & Networks ▸ Pro Networks and ▸ Segments, and the
 * registration form builder's Super Admin column (`NET-1`) — "Playwright; a11y".
 *
 * What this proves, against a real api-core and the local database:
 *
 * - **The queue and a network's page** read the network, **every** invitation
 *   state of its groups and its Network Admins through the two narrow admin
 *   reads P100g added — a pending network shows nothing anywhere else.
 * - **The decision** is the console's one write: approve with a note, then
 *   suspend, then reinstate — each redirected back with the status it landed
 *   in, the stored row and the audit trail asserted, and each offering only
 *   what the contracts' source table allows (no "Approve" on an approved one).
 * - **The Read-only Auditor** opens every page and sees the sentence naming
 *   `permission.enterprise.manage` where the buttons would be.
 * - **Segments** lists the saved one by its rules, never its people, and the
 *   network page's link narrows to it.
 * - **The form builder's column** is on RSVPs ▸ RSVPs with its config editor.
 * - axe (WCAG 2.1 AA) on the network's page with rows in it — the empty pages
 *   are in `a11y.spec.ts`'s sweep.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpGroups,
  cleanUpNetworks,
  databaseIsLocal,
  networkDecisionAudits,
  networkRow,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedGroup,
  seedNetwork,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p100gnet';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let founder: StaffAccount | undefined;
let network: { id: string; name: string; segmentId: string | undefined } | undefined;
let joined: { id: string; name: string } | undefined;
let invited: { id: string; name: string } | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  await cleanUpNetworks(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUpAccounts(PREFIX);

  admin = await seedStaff({ prefix: `${PREFIX}-sa`, role: 'super_admin' });
  auditor = await seedStaff({ prefix: `${PREFIX}-ro`, role: 'readonly_auditor' });
  founder = await seedConsumer(`${PREFIX}-founder`);
  joined = await seedGroup({
    prefix: `${PREFIX}-a`,
    status: 'approved',
    organizerId: founder.userId,
  });
  invited = await seedGroup({
    prefix: `${PREFIX}-b`,
    status: 'approved',
    organizerId: founder.userId,
  });
  network = await seedNetwork({
    prefix: PREFIX,
    ownerId: founder.userId,
    groups: [
      { id: joined.id, status: 'active' },
      { id: invited.id, status: 'invited' },
    ],
    adminIds: [founder.userId],
    segmentName: `${PREFIX} new and active`,
  });

  adminSession = await sessionCookies(browser, admin);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpNetworks(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

function networkPath(): string {
  return `/enterprise-networks/pro-networks/${network?.id ?? ''}`;
}

async function axe(page: Page, what: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, `${what}: ${JSON.stringify(results.violations, null, 2)}`).toEqual([]);
}

/** Decide, and wait for the redirect to say what the network now is. */
async function decide(page: Page, button: string, landed: string, note?: string): Promise<void> {
  const form = page.getByRole('form', { name: 'Decide on this network' });
  if (note !== undefined) {
    await expect(async () => {
      await form.getByLabel('Note to the network’s admins').fill(note);
      await expect(form.getByLabel('Note to the network’s admins')).toHaveValue(note);
    }).toPass();
  }
  await form.getByRole('button', { name: button, exact: true }).click();
  await expect(
    page.getByText(
      `Decided: the network is now ${landed}. The decision and its note are in the audit log.`,
      { exact: true },
    ),
  ).toBeVisible({ timeout: 30_000 });
}

test('the queue lists a pending network, and its page reads its groups and admins', async ({
  page,
}) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);

  await page.goto('/enterprise-networks/pro-networks');
  await expect(page.getByRole('heading', { name: 'Pro Networks', level: 1 })).toBeVisible();
  // The sidebar offers the node, now that it is built.
  await expect(page.getByRole('link', { name: 'Pro Networks', exact: true }).first()).toBeVisible();
  const queue = page.getByRole('table', { name: /Pro Networks — waiting for a decision/u });
  await expect(queue.getByRole('link', { name: network?.name ?? '' })).toBeVisible();
  // The entitlement panel reads the real flag rows, and the limit's editor is here.
  await expect(page.getByText('pro_networks', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'network.admins_max', exact: true }),
  ).toBeVisible();

  await queue.getByRole('link', { name: network?.name ?? '' }).click();
  await page.waitForURL(`**${networkPath()}`);
  await expect(page.getByRole('heading', { name: network?.name ?? '', level: 1 })).toBeVisible();

  const groups = page.getByRole('table', { name: 'The network’s groups' });
  await expect(groups.getByRole('row').filter({ hasText: joined?.name ?? '' })).toContainText(
    'active',
  );
  await expect(groups.getByRole('row').filter({ hasText: invited?.name ?? '' })).toContainText(
    'invited',
  );
  const admins = page.getByRole('table', { name: 'The network’s admins' });
  await expect(admins.getByRole('link', { name: founder?.userId ?? '' })).toBeVisible();
  // No address anywhere on a list about people.
  await expect(page.getByText(founder?.email ?? '@', { exact: false })).toHaveCount(0);

  // Pending: approve and reject only.
  const form = page.getByRole('form', { name: 'Decide on this network' });
  await expect(form.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Reject', exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Suspend', exact: true })).toHaveCount(0);

  await axe(page, 'a pending network with groups and an admin');
});

test('approves with a note, then suspends and reinstates — each stored and audited', async ({
  page,
}) => {
  test.skip(admin === undefined || network === undefined, STACK_REQUIRED);
  test.setTimeout(120_000);
  const networkId = network?.id ?? '';
  await useSession(page, adminSession);
  await page.goto(networkPath());

  await decide(page, 'Approve', 'approved', 'Checked the groups — p100g');
  expect(await networkRow(networkId)).toEqual({
    status: 'approved',
    decisionNote: 'Checked the groups — p100g',
    decidedBy: admin?.userId,
  });
  await expect(page.getByText('Checked the groups — p100g', { exact: true })).toBeVisible();
  const form = page.getByRole('form', { name: 'Decide on this network' });
  await expect(form.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);

  await decide(page, 'Suspend', 'suspended');
  expect((await networkRow(networkId))?.status).toBe('suspended');

  await decide(page, 'Reinstate', 'approved');
  expect((await networkRow(networkId))?.status).toBe('approved');
  expect(await networkDecisionAudits(networkId)).toBe(3);

  // It left the worklist and is under Approved.
  await page.goto('/enterprise-networks/pro-networks?queue=approved');
  await expect(
    page
      .getByRole('table', { name: /Pro Networks — approved/u })
      .getByRole('link', { name: network?.name ?? '' }),
  ).toBeVisible();
});

test('the Read-only Auditor reads every page and decides nothing', async ({ page }) => {
  test.skip(auditor === undefined || network === undefined, STACK_REQUIRED);
  await useSession(page, auditorSession);

  await page.goto(networkPath());
  await expect(page.getByRole('heading', { name: network?.name ?? '', level: 1 })).toBeVisible();
  await expect(
    page.getByText('Deciding on a network needs permission.enterprise.manage.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('form', { name: 'Decide on this network' })).toHaveCount(0);
  await expect(
    page.getByRole('table', { name: 'The network’s groups' }).getByRole('row'),
  ).toHaveCount(3);

  await page.goto('/enterprise-networks/segments');
  await expect(page.getByRole('heading', { name: 'Segments', level: 1 })).toBeVisible();
  await expect(page.getByText(`${PREFIX} new and active`, { exact: true })).toBeVisible();
});

test('segments lists what a saved segment says, and the network page narrows to its own', async ({
  page,
}) => {
  test.skip(admin === undefined || network === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);

  await page.goto(networkPath());
  await page.getByRole('link', { name: 'This network’s segments' }).click();
  await page.waitForURL(/\/enterprise-networks\/segments\?subject=network&subjectId=/u);

  const list = page.getByRole('table', { name: 'Saved segments, newest first' });
  const row = list.getByRole('row').filter({ hasText: `${PREFIX} new and active` });
  await expect(list.getByRole('row')).toHaveCount(2);
  await expect(row).toContainText('New to the subject: joined within 30 days');
  await expect(row).toContainText('Checked in recently: within 90 days');
  await expect(row.getByRole('link', { name: 'Pro Network' })).toHaveAttribute(
    'href',
    networkPath(),
  );

  // The vocabulary, the switches and the cap are on the same page.
  await expect(
    page.getByRole('table', { name: 'Segment rules, and which subject answers each' }),
  ).toBeVisible();
  await expect(page.getByText('broadcast_segments', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'broadcast.segments_max_per_subject', exact: true }),
  ).toBeVisible();

  await axe(page, 'the segments of one network');
});

test('the registration form builder’s rules are on RSVPs, with their editor', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);
  await page.goto('/rsvps-attendance/rsvps');

  await expect(page.getByRole('heading', { name: 'Registration forms' })).toBeVisible();
  await expect(page.getByText('registration_form_builder', { exact: true })).toBeVisible();
  for (const key of [
    'rsvp.form_field_types',
    'rsvp.max_questions',
    'rsvp.form_sensitive_fields',
    'rsvp.answers_export',
    'rsvp.answer_retention_days',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one page, asserted in turn.
    await expect(page.getByRole('heading', { name: key, exact: true })).toBeVisible();
  }
  await axe(page, 'RSVPs with the form builder’s rules');
});
