/**
 * P88f · an official event on the consumer surface (`SOC-4`; PRD §12 q703).
 *
 * An official (`community`) event is the platform's own, run by the whole
 * community team (P88c). Its `organizerUserId` names whichever staff member
 * created it, so the event page presents it as **Official** and **run by
 * JEIGER Community** rather than by a person — and a broadcast a Community
 * Manager sends about it goes out under the platform's name, frozen on the row
 * at send, so the push, the inbox copy and the recipient's page all agree.
 *
 * Needs `api-core` and, for the broadcast's fan-out, **`api-worker`**
 * (`node … dist/worker.js` from `apps/api`).
 */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  DATABASE_REQUIRED,
  broadcastRowsFor,
  broadcastSenderName,
  cleanUpAccounts,
  cleanUpBroadcasts,
  cleanUpEvents,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  grantInternalRole,
  plantOfficialEvent,
  plantRsvp,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p88fofficial';
const TITLE = `${PREFIX} City picnic`;
const BOOST_LABEL = 'Boost';

let eventId = '';
let staffName = '';
let staff: Page;
let alice: Page;

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function newPerson(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

async function signUp(page: Page): Promise<{ id: string; name: string }> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  return { id: await userIdByDisplayName(account.displayName), name: account.displayName };
}

/** WebKit can leave a field empty after `fill()` (P88d); read it back. */
async function typeInto(page: Page, testId: string, value: string): Promise<void> {
  const field = shown(page, testId);
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

test.describe('an official event is the platform’s (P88f)', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await enableFlag('organizer_broadcasts');

    staff = await newPerson(browser);
    alice = await newPerson(browser);
    const member = await signUp(staff);
    staffName = member.name;
    const recipient = await signUp(alice);
    await grantInternalRole(member.id, 'community_manager');

    eventId = await plantOfficialEvent(TITLE, member.id);
    await plantRsvp(eventId, recipient.id);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpBroadcasts(eventId === '' ? [] : [eventId]);
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await disableFlag('organizer_broadcasts');
    await Promise.all([staff, alice].map(async (page) => page?.context().close()));
  });

  test('a visitor sees it labelled Official and run by JEIGER Community, and no person', async ({
    browser,
  }) => {
    const visitor = await newPerson(browser);
    await visitor.goto(`/events/${eventId}`);
    await expect(visitor.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(visitor.getByText('Official event', { exact: true })).toBeVisible();
    await expect(shown(visitor, 'event-official-host')).toHaveText('Run by JEIGER Community');
    await expect(visitor.getByText(staffName)).toHaveCount(0);
    await visitor.context().close();
  });

  test('its Community Manager is offered no Publish, no Copy and no Boost', async () => {
    await staff.goto(`/events/${eventId}`);
    await expect(shown(staff, 'official-event-note')).toBeVisible();
    // They are `organizerUserId`, and still may not pay for the platform's event (q701).
    await expect(staff.getByRole('link', { name: BOOST_LABEL, exact: true })).toHaveCount(0);
    await expect(staff.getByRole('button', { name: 'Copy event' })).toHaveCount(0);
    await expect(shown(staff, 'publish-event')).toHaveCount(0);
  });

  test('a broadcast about it is from JEIGER Community, never the staff member', async () => {
    await staff.goto(`/events/${eventId}`);
    await staff.getByRole('link', { name: 'Broadcasts', exact: true }).click();
    await staff.waitForURL(new RegExp(`/events/${eventId}/broadcasts$`, 'u'));
    await shown(staff, 'broadcast-audience-going').check();
    await typeInto(staff, 'broadcast-title', 'Bring a blanket');
    await typeInto(staff, 'broadcast-body', 'We start at noon by the lido.');
    await shown(staff, 'broadcast-send').click();
    await staff.waitForURL(/\/broadcasts\?sent=[0-9a-f-]{36}$/u);

    const [row] = await broadcastRowsFor(eventId);
    expect(row).toBeDefined();
    // The row, not the screen: frozen at send, so every copy of it agrees.
    expect(await broadcastSenderName(row!.id)).toBe('JEIGER Community');
    await expect
      .poll(async () => (await broadcastRowsFor(eventId))[0]?.recipients, {
        timeout: 60_000,
        message: 'is api-worker running? (node dist/worker.js)',
      })
      .toBe(1);

    await alice.goto(`/broadcasts/${row!.id}`);
    await expect(shown(alice, 'broadcast-heading')).toHaveText('Bring a blanket');
    await expect(alice.getByText(/^JEIGER Community · /u)).toBeVisible();
    await expect(alice.getByText(staffName)).toHaveCount(0);
  });
});
