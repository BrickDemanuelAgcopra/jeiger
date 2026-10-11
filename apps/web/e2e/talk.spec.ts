/**
 * **The Talk forum, end to end in a browser** (P88e · TASK-088e; `SOC-4`,
 * feature map §19 "Talk forum (categories/cities, threads, replies,
 * report)"; over P88b's API).
 *
 * A visitor reads the board signed out and is asked to sign in. An author
 * chooses a city, gets a composer whose lengths are the configured
 * `forum.limits` (not the wire ceilings), starts a thread and meets the daily
 * allowance on the second. A second person finds it through the city filter,
 * replies, reports it to Trust & Safety and withdraws their reply, which stays
 * as a tombstone. The author rewords the thread. With `talk_forum` switched
 * off the reply box and the start link go and **editing, withdrawing and
 * reporting stay** (ADR-113); the author withdraws the thread and lands on
 * the board with the outcome worded.
 *
 * Every write is checked **against the tables** as well as the screen
 * (P83d: text on screen can be the composer's own textarea).
 *
 * ## What it needs
 *
 * `api-core` and a local database holding a supported city named Toronto and
 * an active "Coffee Shops" category — `e2e/global-setup.ts` makes both when
 * the database has none, before any page caches the forum's lists. The fixtures
 * switch `talk_forum` on (it ships off) and narrow `forum.limits` so the
 * allowance and the configured lengths are visible; both are restored after.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUpAccounts,
  cleanUpForum,
  clearConfig,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  forumThreadRow,
  setConfig,
  supportedCityId,
  TALK_CATEGORY,
  TALK_CITY,
  talkReportCount,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p88etalk';
const CITY = TALK_CITY;
const CATEGORY = TALK_CATEGORY;
const TITLE = `${PREFIX} Where is the quietest cafe to work from?`;
const RETITLED = `${PREFIX} Quietest cafe with good wifi?`;
const BODY = `Somewhere with plugs and no music, ${PREFIX}.`;
const REPLY = `Try the one by the library, ${PREFIX}.`;
const LIMITS = { threadsPerDay: 1, repliesPerDay: 20, titleMax: 80, bodyMax: 400, replyMax: 300 };

let cityId = '';
let threadId = '';
let authorId = '';
let replierId = '';
let author: Page;
let replier: Page;
let visitor: Page;

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

async function signUp(page: Page): Promise<string> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  return userIdByDisplayName(account.displayName);
}

/** Fill and read back, filling again if a render wiped it (P88d's WebKit rule). */
async function typeInto(field: ReturnType<Page['getByLabel']>, value: string): Promise<void> {
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

test.describe('SOC-4 — the Talk forum (P88e)', () => {
  test.describe.configure({ mode: 'serial', timeout: 90_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    const found = await supportedCityId(CITY);
    test.skip(
      found === null,
      `needs a supported city named ${CITY} (e2e/global-setup.ts makes one)`,
    );
    cityId = found ?? '';

    await cleanUpAccounts(PREFIX);
    await enableFlag('talk_forum');
    await setConfig('forum.limits', LIMITS);

    author = await newPerson(browser);
    replier = await newPerson(browser);
    visitor = await newPerson(browser);
    authorId = await signUp(author);
    replierId = await signUp(replier);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    // The shipped state: the forum off, the catalogued limits.
    await disableFlag('talk_forum');
    await clearConfig('forum.limits');
    await cleanUpForum([authorId, replierId].filter((id) => id !== ''));
    await cleanUpAccounts(PREFIX);
  });

  test('a signed-out visitor reads the board and is asked to sign in', async () => {
    await visitor.goto('/talk');
    await expect(visitor.getByRole('heading', { level: 1, name: 'Talk' })).toBeVisible();
    await expect(shown(visitor, 'talk-sign-in')).toContainText('Sign in to start a thread');
    await expect(visitor.getByRole('link', { name: 'Talk', exact: true })).toBeVisible();
  });

  test('an author picks a city, gets the configured lengths, and starts a thread', async () => {
    await author.goto('/talk');
    await shown(author, 'talk-start').click();
    await author.waitForURL(/\/talk\/new/u);

    await author.getByLabel('Which city is this about?').selectOption({ label: CITY });
    await author.getByRole('button', { name: 'Continue' }).click();
    await author.waitForURL(new RegExp(`city=${cityId}`, 'u'));

    const form = author.getByRole('form', { name: 'New thread' });
    await expect(form).toBeVisible();
    // `forum.limits`, read from `GET /forum/rules?cityId=` — not the 200 and
    // 10 000 a form built from the wire ceilings would carry.
    await expect(form.getByLabel('Title')).toHaveAttribute('maxlength', String(LIMITS.titleMax));
    await expect(form.getByLabel('What would you like to ask or say?')).toHaveAttribute(
      'maxlength',
      String(LIMITS.bodyMax),
    );

    await form.getByLabel('Category').selectOption({ label: CATEGORY });
    await typeInto(form.getByLabel('Title'), TITLE);
    await typeInto(form.getByLabel('What would you like to ask or say?'), BODY);
    await form.getByRole('button', { name: 'Post thread' }).click();

    await author.waitForURL(/\/talk\/[0-9a-f-]{36}$/u);
    threadId = new URL(author.url()).pathname.split('/').pop() ?? '';
    await expect(author.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(shown(author, 'talk-thread-body')).toHaveText(BODY);

    const row = await forumThreadRow(threadId);
    expect(row).toMatchObject({ title: TITLE, status: 'published', replyCount: 0 });
  });

  test('a second thread the same day meets the allowance, worded as a wait', async () => {
    await author.goto(`/talk/new?city=${cityId}`);
    const form = author.getByRole('form', { name: 'New thread' });
    await form.getByLabel('Category').selectOption({ label: CATEGORY });
    await typeInto(form.getByLabel('Title'), `${PREFIX} A second question today`);
    await typeInto(
      form.getByLabel('What would you like to ask or say?'),
      `This one should not be posted, ${PREFIX}.`,
    );
    await form.getByRole('button', { name: 'Post thread' }).click();

    await expect(shown(author, 'talk-refusal')).toContainText(
      "You have reached today's limit of 1. You can post again in",
    );
    // The words and the choice stay for the next attempt: React 19 resets a
    // `<form action>` after the action settles, and this is what emptied them.
    await expect(form.getByLabel('Title')).toHaveValue(`${PREFIX} A second question today`);
    await expect(form.getByLabel('Category').locator('option:checked')).toHaveText(CATEGORY);
  });

  test('somebody else finds it by city, replies, reports it and withdraws the reply', async () => {
    await replier.goto(`/talk?city=${cityId}`);
    const row = shown(replier, 'talk-thread-row').filter({ hasText: TITLE });
    await expect(row).toContainText(CITY);
    await expect(row).toContainText(CATEGORY);
    await row.getByRole('link', { name: TITLE }).click();
    await replier.waitForURL(new RegExp(`/talk/${threadId}$`, 'u'));

    const replyForm = replier.getByRole('form', { name: 'Reply to this thread' });
    await expect(replyForm.getByLabel('Your reply')).toHaveAttribute(
      'maxlength',
      String(LIMITS.replyMax),
    );
    await typeInto(replyForm.getByLabel('Your reply'), REPLY);
    await replyForm.getByRole('button', { name: 'Post reply' }).click();

    // After a reload, so the reply is the stored one and not an echo.
    await expect(shown(replier, 'talk-reply-body')).toHaveText(REPLY);
    await replier.reload();
    await expect(shown(replier, 'talk-reply-body')).toHaveText(REPLY);
    expect((await forumThreadRow(threadId))?.replies).toEqual([
      { body: REPLY, status: 'published' },
    ]);

    // The author's own reply offers no report; the thread (somebody else's) does.
    const threadControls = shown(replier, 'talk-thread-controls');
    await threadControls.getByText('Report', { exact: true }).click();
    const report = replier.getByRole('form', { name: 'Report this thread' });
    await typeInto(
      report.getByLabel(/What is wrong with it\?|Anything else/u),
      `Spam test ${PREFIX}`,
    );
    await report.getByRole('button', { name: 'Send report' }).click();
    await expect(
      threadControls.getByText('Thank you. Trust & Safety will look at it.'),
    ).toBeVisible();
    expect(await talkReportCount(threadId)).toBe(1);

    const reply = shown(replier, 'talk-reply').filter({ hasText: REPLY });
    await reply.getByText('Withdraw', { exact: true }).click();
    await expect(reply).toContainText('Your reply will be gone.');
    await reply.getByRole('button', { name: 'Withdraw reply' }).click();
    // Replies are flat, so nothing hangs off one: a withdrawn reply is gone,
    // not a tombstone.
    await expect(shown(replier, 'talk-reply')).toHaveCount(0);
    await expect(replier.getByRole('heading', { name: 'No replies' })).toBeVisible();
    expect((await forumThreadRow(threadId))?.replies).toEqual([]);
  });

  test('the author rewords the thread', async () => {
    await author.goto(`/talk/${threadId}`);
    const controls = shown(author, 'talk-thread-controls');
    // Their own post: no report control.
    await expect(controls.getByText('Report', { exact: true })).toHaveCount(0);
    await controls.getByText('Edit', { exact: true }).click();
    const form = author.getByRole('form', { name: 'Edit this thread' });
    await typeInto(form.getByLabel('Title'), RETITLED);
    await form.getByRole('button', { name: 'Save changes' }).click();

    await expect(author.getByRole('heading', { level: 1, name: RETITLED })).toBeVisible();
    expect((await forumThreadRow(threadId))?.title).toBe(RETITLED);
  });

  test('switched off, new posts stop and the author can still withdraw', async () => {
    await disableFlag('talk_forum');

    await replier.goto(`/talk/${threadId}`);
    await expect(shown(replier, 'talk-reply-closed')).toContainText(
      "This city's board is not taking replies right now.",
    );
    await expect(replier.getByRole('form', { name: 'Reply to this thread' })).toHaveCount(0);

    await author.goto(`/talk?city=${cityId}`);
    await expect(shown(author, 'talk-closed')).toBeVisible();
    await expect(shown(author, 'talk-start')).toHaveCount(0);
    // The board is still a board.
    await expect(shown(author, 'talk-thread-row').filter({ hasText: RETITLED })).toBeVisible();

    await author.goto(`/talk/${threadId}`);
    const controls = shown(author, 'talk-thread-controls');
    await expect(controls.getByText('Edit', { exact: true })).toBeVisible();
    await controls.getByText('Withdraw', { exact: true }).click();
    // Nobody's reply is left, so the thread goes rather than staying as a tombstone.
    await expect(controls).toContainText('Nobody has replied, so the thread will be gone.');
    await controls.getByRole('button', { name: 'Withdraw thread' }).click();

    await author.waitForURL(/\/talk\?done=withdrawn$/u);
    await expect(shown(author, 'talk-withdrawn')).toContainText('Your thread was withdrawn.');
    await expect(shown(author, 'talk-thread-row').filter({ hasText: RETITLED })).toHaveCount(0);
    expect(await forumThreadRow(threadId)).toBeNull();

    await author.goto(`/talk/${threadId}`);
    await expect(author.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  });
});
