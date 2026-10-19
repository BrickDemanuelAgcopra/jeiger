import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  DATABASE_REQUIRED,
  cleanUpAccounts,
  databaseIsLocal,
  userIdByDisplayName,
} from './support/fixtures';

/**
 * P30's second acceptance criterion: **a DM round trip between two users**.
 *
 * Two real browser contexts, two real accounts, one real API, one real
 * PostgreSQL and one real Cassandra — nothing mocked, because the criterion is
 * about whether a message one person sends reaches the other, and every layer
 * between them is part of that.
 *
 * ## The live half is asserted separately from the round trip
 *
 * The round trip itself — A sends, B reads, B replies, A reads — is asserted
 * through navigation, because that is what has to work whatever the socket is
 * doing. The **live** delivery is its own test with its own generous timeout:
 * it depends on the API's WebSocket gateway being reachable from the Next
 * server, and a flaky assertion folded into the round trip would make the
 * criterion itself flaky. Kept apart, a socket problem fails the test that is
 * about the socket.
 */

const PREFIX = 'P30M ';

/*
 * Registration is deliberately expensive.
 *
 * Argon2id takes seconds by design — `CREDENTIAL_TIMEOUT_MS` in `api-client.ts`
 * records the same number and the same reason — and the tests below register
 * **two** accounts before they assert anything. Playwright's default 30-second
 * budget is a limit on the fixture, not on the thing being tested, so it is
 * raised here rather than worked around by sharing accounts between tests,
 * which would make one test's failure the next one's too.
 */
test.describe.configure({ timeout: 180_000 });

/**
 * A named account, registered in its own context and given a profile.
 *
 * The profile step is not decoration. Two things are only true once it has
 * happened, and both were found by this spec:
 *
 * 1. `GET /profiles/:userId` answers **404** until a `profiles` row exists, and
 *    registration does not create one — the first write does. So a brand-new
 *    account is invisible to everybody, and a conversation with one shows
 *    "Someone".
 * 2. The name typed at registration goes to `users.display_name` and the
 *    profile's is a **different column**, which nothing copies across. A
 *    profile's `displayName` is `null` until somebody sets it here.
 *
 * Both are recorded in PRD §12. What this helper does is what a person does
 * after signing up, which is also what makes the names in this spec real.
 */
async function account(page: Page, suffix: string): Promise<{ displayName: string }> {
  const base = freshAccount();
  const named = { ...base, displayName: `${PREFIX}${suffix}${Date.now().toString(36)}` };
  await registerThroughForm(page, named);

  await page.goto('/profile');
  await page.getByRole('textbox', { name: /display name/iu }).fill(named.displayName);
  await page.getByRole('button', { name: /save changes/iu }).click();
  await expect(page.getByText(/saved\./iu)).toBeVisible({ timeout: 60_000 });

  // Asserted here rather than left for the conversation list to discover: a
  // name that did not persist is this helper's failure, and finding it three
  // assertions later as "Someone" is how a fixture wastes an afternoon.
  await page.reload();
  await expect(page.getByRole('textbox', { name: /display name/iu })).toHaveValue(
    named.displayName,
  );

  return { displayName: named.displayName };
}

test.describe('direct messages', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpAccounts(PREFIX);
  });

  test('carries a message from one account to another, and a reply back', async ({ browser }) => {
    const alice = await browser.newContext();
    const bob = await browser.newContext();

    try {
      const alicePage = await alice.newPage();
      const bobPage = await bob.newPage();

      const aliceAccount = await account(alicePage, 'a');
      const bobAccount = await account(bobPage, 'b');
      const bobId = await userIdByDisplayName(bobAccount.displayName);

      /* -------------------------------------------------- Alice opens a thread */

      // `?to=` is how a profile's Message button carries the intent: opening a
      // conversation is a `POST` with a body and a CSRF token, which a link
      // cannot be.
      await alicePage.goto(`/messages?to=${bobId}`);
      await alicePage.getByLabel(/your message/iu).fill('Hello from Alice.');
      await alicePage.getByRole('button', { name: /^send$/iu }).click();

      // Opening lands in the thread, because the message has been sent and a
      // list that silently gained a row would not say so.
      await alicePage.waitForURL(/\/messages\/[0-9a-f-]{36}/u, { timeout: 30_000 });
      await expect(alicePage.getByText('Hello from Alice.')).toBeVisible();

      /* ------------------------------------------------------- Bob reads it */

      await bobPage.goto('/messages');
      await expect(bobPage.getByRole('link', { name: new RegExp(PREFIX, 'u') })).toBeVisible({
        timeout: 30_000,
      });
      await bobPage.getByRole('link', { name: new RegExp(PREFIX, 'u') }).click();

      await expect(bobPage.getByText('Hello from Alice.')).toBeVisible();

      /* ----------------------------------------------------- and replies */

      await bobPage.getByLabel(/your message/iu).fill('Hello back from Bob.');
      await bobPage.getByRole('button', { name: /^send$/iu }).click();
      await expect(bobPage.getByText('Hello back from Bob.')).toBeVisible({ timeout: 30_000 });

      /* -------------------------------------------- and Alice sees the reply */

      // Reloaded until the reply is stored. Bob's bubble above is optimistic, so
      // a single reload can read the thread before his `POST` lands, and the
      // live `message:new` can arrive before Alice's new stream has joined —
      // a ring reaches only connected tabs, and so does a message (TASK-104b
      // measured it: the reply stored 136 ms later, the page never showed it).
      await expect(async () => {
        await alicePage.reload();
        await expect(alicePage.getByText('Hello back from Bob.')).toBeVisible({ timeout: 3_000 });
      }).toPass({ timeout: 30_000 });

      // Both messages, in order, in one thread.
      // In the page, not the header: its navigation is a list too.
      const bubbles = alicePage.getByRole('main').getByRole('listitem');
      await expect(bubbles).toHaveCount(2);

      expect(aliceAccount.displayName).not.toBe(bobAccount.displayName);
    } finally {
      await alice.close();
      await bob.close();
    }
  });

  test('opens a live stream that stays open', async ({ page }) => {
    await account(page, 'c');
    await page.goto('/messages');

    /*
     * Asserted through a real `EventSource` rather than through
     * `request.get()`, and the difference matters: this response **never
     * ends**, so anything that waits for a body times out. That is the stream
     * working, and a test that read it as a failure would be testing the
     * wrong thing.
     *
     * The headers are checked from a separate `HEAD`-shaped observation below.
     */
    const opened = await page.evaluate(
      async () =>
        new Promise<string>((resolve) => {
          const source = new EventSource('/api/chat/stream');
          const done = (outcome: string) => {
            source.close();
            resolve(outcome);
          };
          source.addEventListener('relay:open', () => done('open'));
          source.addEventListener('relay:closed', () => done('closed'));
          setTimeout(() => done('timeout'), 20_000);
        }),
    );

    expect(opened, 'the relay should open for a signed-in caller').toBe('open');
  });

  test('serves the stream with buffering turned off', async ({ page }) => {
    await account(page, 'c2');

    /*
     * nginx buffers a proxied response by default, which holds every frame
     * until the buffer fills — a live stream delivered as a batch, or never.
     * Observed from a navigation's response headers rather than by reading the
     * body, for the reason above.
     */
    const [response] = await Promise.all([
      page.waitForResponse((candidate) => candidate.url().includes('/api/chat/stream')),
      page.evaluate(() => {
        const source = new EventSource('/api/chat/stream');
        setTimeout(() => {
          source.close();
        }, 2_000);
      }),
    ]);

    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/event-stream');
    expect(response.headers()['x-accel-buffering']).toBe('no');
  });

  test('answers a signed-out caller with a stream that closes, not a 401', async ({ browser }) => {
    /*
     * A browser retries an `EventSource` on **any** non-200, so a 401 here
     * would be a reconnect loop rather than an error anybody sees. The
     * signed-out stream is the one case that *does* end, so reading the body is
     * safe — and the fact that it ends is half the assertion.
     */
    const anonymous = await browser.newContext();
    try {
      const response = await anonymous.request.get('/api/chat/stream', { timeout: 20_000 });
      expect(response.status()).toBe(200);
      expect(await response.text()).toContain('relay:closed');
    } finally {
      await anonymous.close();
    }
  });

  test('delivers a message live, with no navigation', async ({ browser }) => {
    const alice = await browser.newContext();
    const bob = await browser.newContext();

    try {
      const alicePage = await alice.newPage();
      const bobPage = await bob.newPage();

      await account(alicePage, 'd');
      const bobAccount = await account(bobPage, 'e');
      const bobId = await userIdByDisplayName(bobAccount.displayName);

      await alicePage.goto(`/messages?to=${bobId}`);
      await alicePage.getByLabel(/your message/iu).fill('First.');
      await alicePage.getByRole('button', { name: /^send$/iu }).click();
      await alicePage.waitForURL(/\/messages\/[0-9a-f-]{36}/u, { timeout: 30_000 });

      // Alice stays on the thread. Bob replies from his own context.
      await bobPage.goto('/messages');
      await bobPage.getByRole('link', { name: new RegExp(PREFIX, 'u') }).click();
      await bobPage.getByLabel(/your message/iu).fill('Live reply.');
      await bobPage.getByRole('button', { name: /^send$/iu }).click();
      await expect(bobPage.getByText('Live reply.')).toBeVisible({ timeout: 30_000 });

      // No reload: the relay has to carry it. `message:new` reaches every
      // participant's own room, so Alice's stream sees it whether or not she
      // has joined the conversation room.
      await expect(alicePage.getByText('Live reply.')).toBeVisible({ timeout: 30_000 });
    } finally {
      await alice.close();
      await bob.close();
    }
  });
});
