/**
 * P28 acceptance criterion: **register → verify → login → logout.**
 *
 * The whole chain against a real `apps/api` and a real PostgreSQL. Nothing is
 * mocked, because what the criterion is actually about is whether the cookies
 * this app sets are the ones the API issued — and a mock proves only that the
 * forms post.
 *
 * ## The verify step, and what it can honestly assert
 *
 * A verification link arrives by email. This suite does not read a mailbox, so
 * it asserts the two halves it can reach without one: that registering lands on
 * `/verify-email` and offers a resend, and that an **invalid** token is
 * refused. Consuming a real token end to end needs a mail sink
 * (`jeiger-local-mailpit` is already in the compose file) and is recorded as a
 * PRD §12 open question rather than faked here.
 *
 * ## The cookie assertions are the point
 *
 * `jg_at` must be `HttpOnly` — CLAUDE.md's "tokens in AsyncStorage/localStorage"
 * prohibition, web edition. `jg_rt` must be scoped to `/api/auth`, so a CSRF
 * against any other endpoint cannot carry it. Both are checked directly rather
 * than inferred from the UI.
 */

import { expect, test } from '@playwright/test';
/* oxlint-disable no-await-in-loop -- each iteration drives the *same* page or
   request context, so the awaits are sequential by necessity: `Promise.all`
   would race several navigations against one browser tab. */

import { API_REQUIRED, API_URL, apiIsUp, freshAccount } from './support/api.js';
import { collectCspViolations, describeViolations } from './support/csp.js';

test.describe('register → verify → login → logout', () => {
  /*
   * Argon2id is **deliberately** slow — that is the security control — so each
   * credential step against the local stack costs several seconds, and this
   * test performs four of them. The default 30s budget expires mid-chain, which
   * looks like a hung form rather than a slow hash.
   *
   * `lib/server/api-client.ts` makes the same allowance server-side with
   * `CREDENTIAL_TIMEOUT_MS`, for a worse reason: at 10s the API *completed* the
   * registration while the web app aborted, leaving an account its owner could
   * not reach.
   */
  test.describe.configure({ timeout: 180_000 });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
  });

  test('completes the chain and holds the session in HttpOnly cookies', async ({
    page,
    context,
  }) => {
    const account = freshAccount();

    /* ---------------------------------------------------------- register */

    await page.goto('/register');
    await page.getByLabel(/display name/iu).fill(account.displayName);
    await page.getByLabel(/email/iu).fill(account.email);
    await page.getByLabel(/^password/iu).fill(account.password);

    /*
     * The raw `Set-Cookie` headers, captured from the response itself.
     *
     * The cookie *attributes* are asserted here rather than from
     * `context.cookies()`, because WebKit does not report `sameSite` to
     * Playwright — it answers `"None"` for a cookie the server set as `Lax`,
     * which fails a correct app in one browser and not the other. What the
     * server sent is what this app actually controls, and it reads the same
     * everywhere.
     */
    const registration = page.waitForResponse(
      (response) => response.url().endsWith('/register') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: /create account/iu }).click();
    // `headersArray()` is async, and it is the only accessor that keeps
    // *repeated* headers separate — a joined `headers()` would merge the three
    // `Set-Cookie` values into one unparseable string.
    const headers = await (await registration).headersArray();
    const setCookies = headers
      .filter((header) => header.name.toLowerCase() === 'set-cookie')
      .map((header) => header.value);

    // Registration signs the account in and sends it to verification. The
    // generous bound is the Argon2id hash, not a slow redirect.
    await expect(page).toHaveURL(/\/verify-email/u, { timeout: 60_000 });

    // TASK-265: signed in by registering, so the page never asks for the
    // address again — it says to open the email and resends with one press.
    const main = page.getByRole('main').filter({ visible: true });
    await expect(main.getByText(/We've emailed you a link/u)).toBeVisible();
    // Next keeps /register mounted, hidden, after the redirect: count only
    // what is on screen, or the registration form's own box is found.
    await expect(
      main.getByLabel('Email address', { exact: true }).filter({ visible: true }),
    ).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Send it again', exact: true })).toBeVisible();

    const afterRegister = await context.cookies();
    const access = afterRegister.find((cookie) => cookie.name === 'jg_at');
    const refresh = afterRegister.find((cookie) => cookie.name === 'jg_rt');

    expect(access, 'no access cookie after registering').toBeDefined();
    expect(refresh, 'no refresh cookie after registering').toBeDefined();

    const accessHeader = setCookies.find((value) => value.startsWith('jg_at='));
    const refreshHeader = setCookies.find((value) => value.startsWith('jg_rt='));

    expect(accessHeader, `no jg_at in Set-Cookie: ${setCookies.join(' | ')}`).toBeDefined();
    // The web half of "never put a token where script can read it".
    expect(accessHeader).toMatch(/HttpOnly/iu);
    expect(accessHeader).toMatch(/SameSite=Lax/iu);

    expect(refreshHeader).toBeDefined();
    expect(refreshHeader).toMatch(/HttpOnly/iu);
    // Scoped, so a CSRF against any other endpoint cannot carry it.
    expect(refreshHeader, 'jg_rt must be scoped to /api/auth').toMatch(/Path=\/api\/auth/iu);

    // The token is unreadable from the page, which is the property that matters.
    const visibleToScript = await page.evaluate(() => document.cookie);
    expect(visibleToScript).not.toContain('jg_at=');
    expect(visibleToScript).not.toContain('jg_rt=');

    /* ------------------------------------------------------------ verify */

    /*
     * Scoped to the resend form rather than `page.getByLabel`.
     *
     * The redirect from `/register` is a client-side transition, so the
     * previous page's email field is briefly still in the DOM and an unscoped
     * lookup resolves to two elements. Naming the form is both correct and
     * clearer about which field is meant.
     */
    const resendForm = page
      .locator('form')
      .filter({ has: page.getByRole('button', { name: /send it again/iu }) });

    await resendForm.getByLabel(/email/iu).fill(account.email);
    await resendForm.getByRole('button', { name: /send it again/iu }).click();
    await expect(page.getByRole('status')).toBeVisible({ timeout: 30_000 });

    // An invalid token is refused rather than accepted or 500ing.
    await page.goto('/verify-email?token=not-a-real-token');
    await expect(page.getByRole('status')).toContainText(/no longer valid/iu);

    /* ------------------------------------------ a signed-in page's CSP */

    /*
     * `e2e/csp.spec.ts` walks every route a *signed-out* visitor can reach, so
     * `/settings` is only reachable here. It is worth the four lines: the
     * `style-src-attr` directive exists because this page reported one, and
     * nothing else in the suite would have found it.
     */
    const settingsViolations = await collectCspViolations(page);

    await page.goto('/settings', { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: /settings/iu })).toBeVisible();
    expect(settingsViolations, describeViolations('/settings', settingsViolations)).toEqual([]);

    /* ------------------------------------------------------------ logout */

    // Kept to prove the API revoked it, below (TASK-199).
    const heldRefresh = (await context.cookies()).find((cookie) => cookie.name === 'jg_rt');
    expect(heldRefresh, 'no refresh cookie before signing out').toBeDefined();

    // TASK-117c: Sign out lives in the header's account menu.
    await page.getByLabel('Account menu').click();
    await page.getByRole('button', { name: /sign out/iu }).click();
    await expect(page).toHaveURL(/\/login/u, { timeout: 30_000 });

    const afterLogout = await context.cookies();
    expect(afterLogout.find((cookie) => cookie.name === 'jg_at')).toBeUndefined();
    // Cleared at its own path — a `delete` at `/` would leave this one behind
    // and silently sign the user back in on the next refresh.
    expect(afterLogout.find((cookie) => cookie.name === 'jg_rt')).toBeUndefined();

    // TASK-199: the token the browser held is dead on the API, not only gone
    // from the browser. The button used to post to a Server Action that never
    // received `jg_rt` (path `/api/auth`), so this answered 200 until then.
    const replay = await fetch(`${API_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: heldRefresh?.value }),
      signal: AbortSignal.timeout(60_000),
    });
    expect(replay.status).toBe(401);

    /* ------------------------------------------------------------- login */

    const signInForm = page
      .locator('form')
      .filter({ has: page.getByRole('button', { name: /^sign in$/iu }) });

    await signInForm.getByLabel(/email/iu).fill(account.email);
    await signInForm.getByLabel(/password/iu).fill(account.password);
    await signInForm.getByRole('button', { name: /^sign in$/iu }).click();

    // Back at the home feed, signed in.
    await expect(page).toHaveURL(`${new URL(page.url()).origin}/`, { timeout: 60_000 });

    const afterLogin = await context.cookies();
    expect(afterLogin.find((cookie) => cookie.name === 'jg_at')?.httpOnly).toBe(true);
    // Readable by design: a timestamp is not a credential, and it is what lets
    // the client refresh before a request fails.
    expect(afterLogin.find((cookie) => cookie.name === 'jg_at_exp')?.httpOnly).toBe(false);
  });

  test('refuses a wrong password without saying which field was wrong', async ({ page }) => {
    // The API answers identically for a wrong password and an unknown address,
    // and this app must not undo that by being more specific.
    await page.goto('/login');
    await page.getByLabel(/email/iu).fill('nobody-p28@example.test');
    await page.getByLabel(/password/iu).fill('definitely-not-the-password-1A!');
    await page.getByRole('button', { name: /^sign in$/iu }).click();

    /*
     * Scoped to the form's own alert.
     *
     * Next renders an empty `<div role="alert" id="__next-route-announcer__">`
     * once the app has made a client-side navigation, so a bare
     * `getByRole('alert')` matches two elements and fails on strict mode —
     * intermittently, depending on what ran before it in the file. The
     * announcer is not this app's markup and is not what this asserts.
     */
    const alert = page.locator('form').getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText(/no such account|unknown (email|address)/iu);
  });

  test('sends a signed-out visitor to sign-in and back again', async ({ page }) => {
    await page.goto('/settings');

    await expect(page).toHaveURL(/\/login\?next=%2Fsettings/u);
  });

  test('refuses an off-origin `next`, which would be an open redirect', async ({ page }) => {
    await page.goto('/login?next=https://evil.test');

    // The form carries no off-origin destination for the action to honour.
    const hidden = page.locator('input[name="next"]');
    if ((await hidden.count()) > 0) {
      await expect(hidden).not.toHaveValue(/evil\.test/u);
    }
  });
});

test.describe('the BFF', () => {
  test('answers its health probe, which the container HEALTHCHECK uses', async ({ request }) => {
    const response = await request.get('/api/health');

    expect(response.ok()).toBe(true);
    expect(await response.json()).toMatchObject({ status: 'ok', service: 'web-consumer' });
  });

  test('refuses a mutation with no CSRF token', async ({ request }) => {
    const response = await request.post('/api/auth/logout', { data: {} });

    expect(response.status()).toBe(403);
    expect((await response.json()).code).toBe('forbidden');
  });

  test('serves the app-link files uncredentialed and as JSON', async ({ request }) => {
    for (const path of [
      '/.well-known/apple-app-site-association',
      '/.well-known/assetlinks.json',
    ]) {
      const response = await request.get(path);

      expect(response.status(), path).toBe(200);
      // Apple ignores anything that is not `application/json`, silently.
      expect(response.headers()['content-type'], path).toContain('application/json');
    }
  });
});
