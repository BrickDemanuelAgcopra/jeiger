/**
 * Voice and video calls on the web — TASK-104b (`SOC-3`, feature map §19
 * "Call"; ADR-156).
 *
 * Two browsers, two accounts, one thread, through the real API:
 *
 * 1. The geo deny, seen from the web: with calls on only for `CA`, a person the
 *    edge places nowhere sees no Call button, and the API refuses the start.
 * 2. Ana rings Bo from the thread; Bo, on another page, gets the incoming sheet
 *    with her name; Accept puts both in the call's Jitsi room — joined through
 *    the deployment's own `external_api.js` with the room and token the API
 *    signed, P2P off and the camera off for a voice call; Ana hangs up and both
 *    leave the room; each posts one quality summary; both histories show it.
 * 3. A video call Bo declines reads "Declined" to Ana.
 * 4. A call Bo reports ends at once and opens a `call` case.
 * 5. Every screen passes axe, and the call raises no CSP violation with
 *    `CALLS_JITSI_ORIGIN` set.
 *
 * ## The Jitsi deployment is a stand-in, and that is the honest limit
 *
 * No Jitsi Meet is deployed anywhere (PRD §12 q1062), so `calls.jitsi` points
 * at `meet.jeiger.invalid` and this spec serves that origin itself
 * (`context.route`): an `external_api.js` exposing the IFrame API's
 * constructor, `addListener`, `executeCommand` and `dispose`, which frames the
 * room's page and fires `videoConferenceJoined`. What it proves is the web's
 * half — which script, which room, which token, which configuration, and
 * leaving on `call:updated`. Media between two browsers needs a real
 * deployment; nothing here pretends otherwise.
 *
 * ## What it needs
 *
 * An `api-core` started with a **made-up** `JITSI_APP_SECRET` (never a real
 * one) — without it availability answers `rtc_unavailable` and the spec skips
 * — and `CALLS_JITSI_ORIGIN=https://meet.jeiger.invalid` in the web server's
 * environment for the CSP and Permissions-Policy checks.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import { collectCspViolations, type CspViolation } from './support/csp';
import {
  CALLS_E2E_JITSI_DOMAIN,
  DATABASE_REQUIRED,
  callCaseCount,
  callQualityRows,
  callRowsIn,
  cleanUpAccounts,
  cleanUpCalls,
  databaseIsLocal,
  enableCalls,
  restoreCalls,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'P104b ';
const COUNTRY = 'CA';
const JITSI_ORIGIN = `https://${CALLS_E2E_JITSI_DOMAIN}`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const CALLS_E2E_REQUIRED =
  'Calls need an api-core holding a made-up JITSI_APP_SECRET (see the header); ' +
  'availability answered rtc_unavailable.';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

/**
 * The stand-in deployment: the IFrame API's surface, recording what it was
 * built with on `window.jeigerJitsi` so the spec can read it back.
 */
const EXTERNAL_API = `
window.jeigerJitsi = { built: [], disposed: 0, commands: [] };
window.JitsiMeetExternalAPI = function (domain, options) {
  var listeners = {};
  var frame = document.createElement('iframe');
  frame.src = 'https://' + domain + '/' + options.roomName;
  frame.style.width = '100%';
  frame.style.height = '100%';
  options.parentNode.appendChild(frame);
  window.jeigerJitsi.built.push({
    domain: domain,
    roomName: options.roomName,
    jwt: options.jwt,
    config: options.configOverwrite,
  });
  this.addListener = function (name, fn) { listeners[name] = fn; };
  this.executeCommand = function (name) { window.jeigerJitsi.commands.push(name); };
  this.dispose = function () { window.jeigerJitsi.disposed += 1; frame.remove(); };
  setTimeout(function () {
    if (listeners.videoConferenceJoined) listeners.videoConferenceJoined({ roomName: options.roomName });
    if (listeners.p2pStatusChanged) listeners.p2pStatusChanged({ isP2p: false });
  }, 300);
};
`;

async function serveJitsi(context: BrowserContext): Promise<void> {
  await context.route(`${JITSI_ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/external_api.js') {
      await route.fulfill({ contentType: 'text/javascript', body: EXTERNAL_API });
      return;
    }
    await route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="en"><title>Room</title><p>Stand-in Jitsi room</p></html>',
    });
  });
}

/**
 * The edge's country header, as Cloudflare would add it, on every request the
 * context makes. `extraHTTPHeaders` rather than a `context.route` on the web
 * origin: on WebKit an intercepted Server Action's streamed response never
 * completed in the page (Bo's Send stayed pending though the POST answered
 * 200). The only other origin these pages reach is the stand-in Jitsi
 * deployment, which `serveJitsi` fulfils, so no CORS preflight is affected —
 * the reason `date-journey.spec.ts` routes instead (its game server).
 */
const EDGE = { 'cf-ipcountry': COUNTRY } as const;

async function account(page: Page, suffix: string): Promise<{ displayName: string; id: string }> {
  const base = freshAccount();
  const named = { ...base, displayName: `${PREFIX}${suffix}${Date.now().toString(36)}` };
  await registerThroughForm(page, named);
  // A profile row with the name, as `messaging.spec.ts` does: the sheet and the
  // history name people through `GET /profiles/:id`.
  await page.goto('/profile');
  await page.getByRole('textbox', { name: /display name/iu }).fill(named.displayName);
  await page.getByRole('button', { name: /save changes/iu }).click();
  await expect(page.getByText(/saved\./iu)).toBeVisible({ timeout: 60_000 });
  return { displayName: named.displayName, id: await userIdByDisplayName(named.displayName) };
}

async function axe(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    // The stand-in room's frame is not JEIGER's markup.
    .exclude('[data-testid="jitsi-room"] iframe')
    .analyze();
  expect(
    violations,
    `${label}: ${JSON.stringify(violations.map((v) => [v.id, v.nodes.length]))}`,
  ).toEqual([]);
}

/** The call ended with a duration on this side, and the room was left and disposed. */
async function leftTheRoom(page: Page): Promise<void> {
  await expect(page.getByTestId('call-status')).toHaveText(/^Call ended · \d+:\d{2}$/u, {
    timeout: 30_000,
  });
  await expect(page.getByTestId('jitsi-room')).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { jeigerJitsi: { disposed: number } }).jeigerJitsi.disposed,
      ),
    )
    .toBe(1);
}

/**
 * Wait until this tab's call stream has joined `/ws/chat`. A ring reaches only
 * connected tabs (PRD §12 q1058, q1065), and a page that has just navigated
 * opens a new stream — ringing it a moment earlier is ringing nobody.
 */
async function listening(page: Page): Promise<void> {
  await expect(page.getByTestId('calls-stream')).toHaveAttribute('data-state', 'open', {
    timeout: 30_000,
  });
}

async function send(page: Page, text: string): Promise<void> {
  // WebKit can leave a controlled input empty after `fill()`; read it back.
  const box = page.getByLabel(/your message/iu);
  await expect(async () => {
    await box.fill(text);
    await expect(box).toHaveValue(text);
  }).toPass();
  await page.getByRole('button', { name: /^send$/iu }).click();
  await expect(page.getByText(text)).toBeVisible({ timeout: 30_000 });
}

test.describe('calls', () => {
  let ana: { context: BrowserContext; page: Page; who: { displayName: string; id: string } };
  let bo: { context: BrowserContext; page: Page; who: { displayName: string; id: string } };
  let threadUrl = '';
  let conversationId = '';
  const collected: CspViolation[][] = [];

  test.beforeAll(async ({ browser }) => {
    // Two registrations (Argon2id) and two sends: past the default hook budget on WebKit.
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    await enableCalls(COUNTRY);

    const open = async (suffix: string) => {
      const context = await browser.newContext({ extraHTTPHeaders: EDGE });
      await serveJitsi(context);
      const page = await context.newPage();
      collected.push(await collectCspViolations(page));
      const who = await account(page, suffix);
      return { context, page, who };
    };
    ana = await open('ana');
    bo = await open('bo');

    // Bo must have written in the thread before Ana may ring him (`calls.require_reply`).
    await ana.page.goto(`/messages?to=${bo.who.id}`);
    await send(ana.page, 'Free for a call?');
    await ana.page.waitForURL(/\/messages\/[0-9a-f-]{36}/u, { timeout: 30_000 });
    threadUrl = new URL(ana.page.url()).pathname;
    conversationId = threadUrl.split('/').at(-1) ?? '';
    // From the list, as a person would. Opening the thread by its URL and
    // sending at once never completes on WebKit — with calls off too
    // (PRD §12 q1070).
    await bo.page.goto('/messages');
    await bo.page.getByRole('link', { name: new RegExp(ana.who.displayName, 'u') }).click();
    await bo.page.waitForURL(`**${threadUrl}`);
    await send(bo.page, 'Sure, ring me.');
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await ana?.context.close();
    await bo?.context.close();
    await restoreCalls();
    await cleanUpCalls([ana?.who.id, bo?.who.id].filter((id): id is string => id !== undefined));
    await cleanUpAccounts(PREFIX);
  });

  test('draws no Call button for a person the edge places nowhere', async ({ browser }) => {
    // Ana's session, without the country header: the same thread, outside the target.
    const cookies = await ana.context.cookies();
    const elsewhere = await browser.newContext();
    try {
      await elsewhere.addCookies(cookies);
      const page = await elsewhere.newPage();
      await page.goto(threadUrl);
      await expect(page.getByText('Free for a call?')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('button', { name: /voice call/iu })).toHaveCount(0);
    } finally {
      await elsewhere.close();
    }
  });

  test('rings, answers, joins the room, hangs up, and shows it in both histories', async () => {
    await ana.page.goto(threadUrl);
    await listening(ana.page);
    await expect(ana.page.getByText('Sure, ring me.')).toBeVisible({ timeout: 30_000 });
    const voice = ana.page.getByRole('button', { name: `Voice call ${bo.who.displayName}` });
    if ((await voice.count()) === 0) {
      // Calling is open in CA but the API answered rtc_unavailable: no secret on this api-core.
      test.skip(true, CALLS_E2E_REQUIRED);
    }
    await expect(voice).toBeVisible();
    await expect(
      ana.page.getByRole('button', { name: `Video call ${bo.who.displayName}` }),
    ).toBeVisible();
    await axe(ana.page, 'thread with Call');

    // Bo is somewhere else in the app; the ring must reach him there.
    await bo.page.goto('/messages');
    await listening(bo.page);
    await expect(bo.page.getByRole('heading', { name: 'Message', level: 1 })).toBeVisible();

    await voice.click();
    const outgoing = ana.page.getByRole('dialog', {
      name: `Voice call with ${bo.who.displayName}`,
    });
    await expect(outgoing).toBeVisible({ timeout: 30_000 });
    await expect(ana.page.getByTestId('call-status')).toHaveText('Ringing…');

    const sheet = bo.page.getByRole('dialog', { name: 'Incoming voice call' });
    await expect(sheet).toBeVisible({ timeout: 30_000 });
    await expect(sheet).toContainText(`${ana.who.displayName} is calling you.`);
    await axe(bo.page, 'incoming sheet');

    await sheet.getByRole('button', { name: 'Accept' }).click();
    await expect(
      bo.page.getByRole('dialog', { name: `Voice call with ${ana.who.displayName}` }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(bo.page.getByTestId('call-status')).toHaveText('Connected.', { timeout: 30_000 });
    await expect(ana.page.getByTestId('call-status')).toHaveText('Connected.', { timeout: 30_000 });
    await axe(ana.page, 'call screen');

    // Each joined the call's own room, on the deployment's script, as the API signed it.
    const [call] = await callRowsIn(conversationId);
    expect(call).toMatchObject({ status: 'active', media: 'audio', caller_country: COUNTRY });
    const builds = await Promise.all(
      [ana.page, bo.page].map((side) =>
        side.evaluate(
          () => (window as unknown as { jeigerJitsi: { built: unknown[] } }).jeigerJitsi.built,
        ),
      ),
    );
    for (const built of builds) {
      expect(built).toEqual([
        {
          domain: CALLS_E2E_JITSI_DOMAIN,
          roomName: `jeiger-${call?.id ?? ''}`,
          jwt: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/u),
          config: {
            p2p: { enabled: false },
            startWithVideoMuted: true,
            prejoinConfig: { enabled: false },
            disableInviteFunctions: true,
            deeplinking: { disabled: true },
          },
        },
      ]);
    }
    // Two tokens, one per person: the room admits each on their own.
    const tokens = await Promise.all(
      [ana.page, bo.page].map((side) =>
        side.evaluate(
          () =>
            (window as unknown as { jeigerJitsi: { built: { jwt: string }[] } }).jeigerJitsi
              .built[0]?.jwt,
        ),
      ),
    );
    expect(tokens[0]).not.toBe(tokens[1]);

    // Ana hangs up; both leave the room.
    await ana.page.getByRole('button', { name: 'Hang up' }).click();
    await Promise.all([ana.page, bo.page].map((side) => leftTheRoom(side)));
    const [ended] = await callRowsIn(conversationId);
    expect(ended).toMatchObject({ status: 'ended', end_reason: 'hung_up' });

    // One quality summary each: joined, and relayed (never peer-to-peer).
    await expect.poll(async () => (await callQualityRows(ended?.id ?? '')).length).toBe(2);
    for (const row of await callQualityRows(ended?.id ?? '')) {
      expect(row.relayed).toBe(true);
      expect(row.setup_ms).toBeGreaterThanOrEqual(0);
    }

    await bo.page.getByRole('button', { name: 'Close' }).click();
    await expect(bo.page.getByRole('dialog')).toHaveCount(0);

    // Both histories.
    await ana.page.goto('/messages/calls');
    const anaRow = ana.page.getByRole('listitem').filter({ hasText: bo.who.displayName });
    await expect(anaRow).toContainText(/Outgoing voice call · \d+:\d{2}/u);
    await axe(ana.page, 'call history');
    await bo.page.goto('/messages/calls');
    await expect(
      bo.page.getByRole('listitem').filter({ hasText: ana.who.displayName }),
    ).toContainText(/Incoming voice call · \d+:\d{2}/u);
  });

  test('a declined video call reads Declined to the caller', async () => {
    await ana.page.goto(threadUrl);
    await listening(ana.page);
    await bo.page.goto('/messages');
    await listening(bo.page);
    await ana.page.getByRole('button', { name: `Video call ${bo.who.displayName}` }).click();
    const sheet = bo.page.getByRole('dialog', { name: 'Incoming video call' });
    await expect(sheet).toBeVisible({ timeout: 30_000 });
    await sheet.getByRole('button', { name: 'Decline' }).click();
    await expect(sheet).toHaveCount(0);

    await expect(ana.page.getByTestId('call-status')).toHaveText('The call was declined.', {
      timeout: 30_000,
    });
    await expect(ana.page.getByTestId('jitsi-room')).toHaveCount(0);
    const rows = await callRowsIn(conversationId);
    expect(rows.at(-1)).toMatchObject({ media: 'video', status: 'ended', end_reason: 'declined' });
    await ana.page.getByRole('button', { name: 'Close' }).click();
  });

  test('a report ends the call at once and opens a call case', async () => {
    await ana.page.goto(threadUrl);
    await listening(ana.page);
    await bo.page.goto('/messages');
    await listening(bo.page);
    await ana.page.getByRole('button', { name: `Voice call ${bo.who.displayName}` }).click();
    const sheet = bo.page.getByRole('dialog', { name: 'Incoming voice call' });
    await expect(sheet).toBeVisible({ timeout: 30_000 });
    await sheet.getByRole('button', { name: 'Accept' }).click();
    await expect(bo.page.getByTestId('call-status')).toHaveText('Connected.', { timeout: 30_000 });

    await bo.page.getByRole('button', { name: 'Report' }).click();
    const form = bo.page.getByRole('form', { name: 'Report this call' });
    await axe(bo.page, 'report form');
    // The `call` catalogue ships empty, so the note is what a moderator acts on.
    const note = form.getByRole('textbox');
    await expect(async () => {
      await note.fill('Abusive language on the call.');
      await expect(note).toHaveValue('Abusive language on the call.');
    }).toPass();
    await form.getByRole('button', { name: 'Report and end' }).click();

    await expect(bo.page.getByText('Thanks — the call was reported.')).toBeVisible({
      timeout: 30_000,
    });
    await Promise.all([ana.page, bo.page].map((side) => leftTheRoom(side)));
    const reported = (await callRowsIn(conversationId)).at(-1);
    expect(reported).toMatchObject({ status: 'ended', end_reason: 'reported' });
    expect(await callCaseCount(reported?.id ?? '')).toBe(1);
  });

  test('the call raised no CSP violation, and the frame holds the grants it needs', async () => {
    const response = await ana.page.goto(threadUrl);
    const policy = response?.headers()['permissions-policy'] ?? '';
    if (!policy.includes(JITSI_ORIGIN)) {
      test.skip(true, `Serve the web app with CALLS_JITSI_ORIGIN=${JITSI_ORIGIN} for this check.`);
    }
    expect(policy).toContain(`camera=(self "${JITSI_ORIGIN}")`);
    expect(policy).toContain(`microphone=(self "${JITSI_ORIGIN}")`);
    const csp = response?.headers()['content-security-policy-report-only'] ?? '';
    expect(csp).toMatch(new RegExp(`frame-src[^;]*${JITSI_ORIGIN.replaceAll('.', '\\.')}`, 'u'));
    const violations = collected.flat();
    expect(violations, JSON.stringify(violations)).toEqual([]);
  });
});
