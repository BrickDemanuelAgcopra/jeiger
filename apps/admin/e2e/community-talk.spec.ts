/**
 * P88f acceptance — the two §40 consoles over P88b's and P88c's APIs (`SOC-4`,
 * feature map §19, §40):
 *
 * - **Events ▸ Community/Elite**: the Community Manager's official-events
 *   console — create against the `community_events` switch, edit, publish,
 *   cancel, archive, restore, delete a draft — and the same screens read-only
 *   to the Read-only Auditor.
 * - **Content ▸ Talk**: the moderation queue, a thread's screen with its
 *   replies in every status, remove and lock, the taxonomy read and the
 *   explained rules.
 *
 * Every decision is checked **in the row**, not on the screen (P83d): a console
 * that said "Published." and changed nothing would pass every assertion about
 * its own output.
 *
 * One session per account for the whole file — `POST /auth/login` is throttled
 * at twenty a minute, and the suite runs after others that sign in too.
 */

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  STACK_REQUIRED,
  apiIsUp,
  cleanUpAccounts,
  cleanUpForumThreads,
  cleanUpOfficialEvents,
  clearFlag,
  databaseIsLocal,
  enableFlag,
  forumPostRow,
  officialEventRow,
  relaxInternalMfa,
  restoreInternalMfa,
  seedForumThread,
  seedStaff,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p88f-console';
const EVENT_TITLE = 'p88f official';

let manager: StaffAccount | undefined;
let managerSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await clearFlag('community_events');
  await cleanUpOfficialEvents(EVENT_TITLE);
  await cleanUpForumThreads(PREFIX);
  await cleanUpAccounts(PREFIX);

  manager = await seedStaff({ prefix: `${PREFIX}-cm`, role: 'community_manager' });
  const auditor = await seedStaff({ prefix: `${PREFIX}-ro`, role: 'readonly_auditor' });
  managerSession = await sessionCookies(browser, manager);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (manager === undefined) return;
  await cleanUpOfficialEvents(EVENT_TITLE);
  await cleanUpForumThreads(PREFIX);
  await cleanUpAccounts(PREFIX);
  // Back to the shipped state: the switch seeds off.
  await clearFlag('community_events');
  await restoreInternalMfa();
});

test.beforeEach(() => {
  test.skip(manager === undefined, STACK_REQUIRED);
});

/** A date a month out, so a cancellation is well outside the cut-off. */
function monthOut(): string {
  const date = new Date(Date.now() + 30 * 24 * 3_600_000);
  return date.toISOString().slice(0, 10);
}

/** WebKit can leave a field empty after `fill()` (P88d); read it back. */
async function fillChecked(page: Page, name: string, value: string, scope: string): Promise<void> {
  const field = page.getByTestId(scope).locator(`[name="${name}"]`);
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

function eventIdFrom(page: Page): string {
  const match = /\/events\/community-elite\/([0-9a-f-]{36})/u.exec(page.url());
  if (match?.[1] === undefined) throw new Error(`No event id in ${page.url()}`);
  return match[1];
}

test.describe('Events ▸ Community/Elite — official events', () => {
  test('refuses a create while the switch is off, and keeps what was typed', async ({
    page,
    browserName,
  }) => {
    await useSession(page, managerSession);
    await page.goto('/events/community-elite');

    await expect(page.getByTestId('official-event-rules')).toContainText('Off — nothing new');
    const title = `${EVENT_TITLE} refused ${browserName}`;
    await fillChecked(page, 'title', title, 'official-event-create');
    await page.getByRole('button', { name: 'Create draft' }).click();

    // The API's own sentence for a switch, never a plan.
    await expect(page.getByTestId('official-event-create').getByRole('alert')).toBeVisible();
    // React 19 resets a `<form action>` after a refusal; this form does not.
    await expect(page.getByTestId('official-event-create').locator('[name="title"]')).toHaveValue(
      title,
    );
  });

  test('creates, edits, publishes, cancels, archives and restores one', async ({
    page,
    browserName,
  }) => {
    await enableFlag('community_events');
    await useSession(page, managerSession);
    await page.goto('/events/community-elite');
    await expect(page.getByTestId('official-event-rules')).toContainText('On — new official');

    const form = 'official-event-create';
    const title = `${EVENT_TITLE} picnic ${browserName}`;
    await fillChecked(page, 'title', title, form);
    await fillChecked(page, 'date', monthOut(), form);
    await fillChecked(page, 'time', '12:00', form);
    await fillChecked(page, 'timezone', 'Europe/London', form);
    await fillChecked(page, 'durationMin', '120', form);
    await fillChecked(page, 'address', 'Hyde Park, by the lido', form);
    // No price, venue or group control exists to fill.
    await expect(page.getByTestId(form).locator('[name="isPaid"]')).toHaveCount(0);
    await expect(page.getByTestId(form).locator('[name="venueBusinessId"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Create draft' }).click();

    await expect(page).toHaveURL(/\/events\/community-elite\/[0-9a-f-]{36}\?done=created/u);
    const eventId = eventIdFrom(page);
    expect(await officialEventRow(eventId)).toMatchObject({
      type: 'community',
      status: 'draft',
      title,
      isPaid: false,
      groupId: null,
      venueBusinessId: null,
    });

    // Edit: the form is the organizer view, prefilled.
    const edit = 'official-event-edit';
    await expect(page.getByTestId(edit).locator('[name="timezone"]')).toHaveValue('Europe/London');
    await fillChecked(page, 'title', `${title} (edited)`, edit);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page).toHaveURL(/done=saved/u);
    await expect
      .poll(async () => (await officialEventRow(eventId))?.title)
      .toBe(`${title} (edited)`);

    // A draft offers Publish and Delete, never Cancel or Archive.
    await expect(page.getByTestId('official-event-cancel')).toHaveCount(0);
    await page.getByTestId('official-event-publish').getByRole('button').click();
    await expect(page).toHaveURL(/done=published/u);
    await expect(page.getByTestId('official-event-status')).toHaveText('published');
    expect((await officialEventRow(eventId))?.status).toBe('published');

    // Published and not yet over: Cancel, and no Archive.
    await expect(page.getByTestId('official-event-archive')).toHaveCount(0);
    const cancel = page.getByTestId('official-event-cancel');
    await expect(async () => {
      await cancel.locator('[name="reason"]').fill('The park is closed for an event.');
      await expect(cancel.locator('[name="reason"]')).toHaveValue(
        'The park is closed for an event.',
      );
    }).toPass();
    await cancel.getByRole('button').click();
    await expect(page).toHaveURL(/done=cancelled/u);
    expect(await officialEventRow(eventId)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'The park is closed for an event.',
    });

    await page.getByTestId('official-event-archive').getByRole('button').click();
    await expect(page).toHaveURL(/done=archived/u);
    expect((await officialEventRow(eventId))?.status).toBe('archived');
    // An archived event cannot be edited; the form is not drawn.
    await expect(page.getByTestId(edit)).toHaveCount(0);

    await page.getByTestId('official-event-restore').getByRole('button').click();
    await expect(page).toHaveURL(/done=restored/u);
    expect((await officialEventRow(eventId))?.status).toBe('cancelled');

    // The list opens an official row into this console.
    await page.goto(`/events/community-elite?q=${encodeURIComponent(title)}`);
    await expect(page.getByRole('link', { name: `${title} (edited)` })).toHaveAttribute(
      'href',
      `/events/community-elite/${eventId}`,
    );
  });

  test('deletes a draft and says so on the list', async ({ page, browserName }) => {
    await enableFlag('community_events');
    await useSession(page, managerSession);
    await page.goto('/events/community-elite');
    await fillChecked(
      page,
      'title',
      `${EVENT_TITLE} scrap ${browserName}`,
      'official-event-create',
    );
    await page.getByRole('button', { name: 'Create draft' }).click();
    await expect(page).toHaveURL(/done=created/u);
    const eventId = eventIdFrom(page);

    await page.getByTestId('official-event-delete').getByRole('button').click();
    await expect(page).toHaveURL(/\/events\/community-elite\?done=deleted/u);
    await expect(page.getByText('The draft was deleted.')).toBeVisible();
    expect(await officialEventRow(eventId)).toBeNull();
  });

  test('is read-only to the Read-only Auditor', async ({ page, browserName }) => {
    await useSession(page, auditorSession);
    await page.goto('/events/community-elite');
    await expect(page.getByTestId('official-event-rules')).toBeVisible();
    await expect(page.getByTestId('official-event-create')).toHaveCount(0);
    await expect(page.getByText(/needs permission\.community\.manage/u)).toBeVisible();

    const link = page.getByRole('link', {
      name: new RegExp(`${EVENT_TITLE} picnic ${browserName}`, 'u'),
    });
    await link.click();
    await expect(page.getByTestId('official-event-status')).toBeVisible();
    await expect(page.getByTestId('official-event-restore')).toHaveCount(0);
    await expect(page.getByTestId('official-event-edit')).toHaveCount(0);
  });
});

test.describe('Content ▸ Talk', () => {
  test('lists a thread, removes a reply and locks, removes the thread', async ({ page }) => {
    const seeded = await seedForumThread(PREFIX);
    await useSession(page, managerSession);

    // The queue, narrowed to this run's city through the console's own filter.
    await page.goto(`/content/talk?cityId=${seeded.cityId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Talk' })).toBeVisible();
    // `visible`: after a redirect Next keeps the previous render mounted and hidden (P52).
    const row = page.getByTestId(`talk-thread-${seeded.threadId}`).filter({ visible: true });
    await expect(row).toContainText(seeded.title);
    // Taxonomy and the explained rules are on the page, read-only.
    await expect(page.getByTestId('talk-taxonomy')).toBeVisible();
    await expect(page.getByTestId('talk-settings')).toContainText('activity');
    /*
     * The config rows and the switch are explained through the editors that
     * own them. A Community Manager holds neither `permission.config.read` nor
     * the flags read, so those two panels say so rather than drawing an empty
     * table (the section's own settings read above still resolves the values).
     */
    await expect(
      page.getByText('You do not hold the permission this section reads with.').first(),
    ).toBeVisible();

    // A thread's own screen: every reply, with its controls.
    await row.getByRole('link', { name: 'Open the thread' }).click();
    await expect(page).toHaveURL(new RegExp(`/content/talk/${seeded.threadId}`, 'u'));
    const [firstReply] = seeded.replyIds;
    const reply = page.getByTestId(`talk-reply-${firstReply}`).filter({ visible: true });
    await expect(reply).toContainText(`${PREFIX} first reply`);

    await expect(async () => {
      await reply.getByLabel('Why this reply comes down').fill(`${PREFIX} abusive`);
      await expect(reply.getByLabel('Why this reply comes down')).toHaveValue(`${PREFIX} abusive`);
    }).toPass();
    await reply.getByRole('button', { name: 'Remove reply' }).click();
    await expect(page).toHaveURL(/done=removed/u);
    await expect(page.getByTestId('talk-done')).toContainText('Removed.');
    expect(await forumPostRow('forum_replies', firstReply)).toMatchObject({
      status: 'removed',
      removalReason: `${PREFIX} abusive`,
    });
    // Still listed to the moderator, as a tombstone with its reason.
    await expect(
      page.getByTestId(`talk-reply-${firstReply}`).filter({ visible: true }),
    ).toContainText('No body');

    await page
      .getByTestId(`talk-thread-${seeded.threadId}`)
      .getByRole('button', { name: 'Lock against replies' })
      .click();
    await expect(page).toHaveURL(/done=locked/u);
    expect((await forumPostRow('forum_threads', seeded.threadId))?.locked).toBe(true);

    const thread = page.getByTestId(`talk-thread-${seeded.threadId}`).filter({ visible: true });
    await expect(async () => {
      await thread.getByLabel('Why this thread comes down').fill(`${PREFIX} spam`);
      await expect(thread.getByLabel('Why this thread comes down')).toHaveValue(`${PREFIX} spam`);
    }).toPass();
    await thread.getByRole('button', { name: 'Remove thread' }).click();
    await expect(page).toHaveURL(/done=removed/u);
    expect(await forumPostRow('forum_threads', seeded.threadId)).toMatchObject({
      status: 'removed',
      removalReason: `${PREFIX} spam`,
    });
    // The removed thread is still readable here — the admin read, not the public one —
    // its replies stand, and no control is left on it.
    await expect(
      page.getByTestId(`talk-thread-${seeded.threadId}`).filter({ visible: true }),
    ).toContainText(`${PREFIX} spam`);
    await expect(
      page.getByTestId(`talk-reply-${seeded.replyIds[1]}`).filter({ visible: true }),
    ).toContainText(`${PREFIX} second reply`);
    await expect(page.getByRole('button', { name: 'Remove thread' })).toHaveCount(0);
  });
});
