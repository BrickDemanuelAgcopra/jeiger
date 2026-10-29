/**
 * P99c's acceptance, end to end:
 *
 * > Vitest + Playwright with the add-on granted and revoked (switching on and
 * > buying a number refused; switching off, reading and blocking not); axe.
 *
 * ## Serial, one owner, one listing
 *
 * 1. **Settings, granted then revoked.** With the add-on on the owner's plan
 *    and the `ai_receptionist` flag on, the settings are filled — a second
 *    language, a greeting, a FAQ entry, a qualifying question, a transfer
 *    number, recording (the disclosure a caller will hear is shown) and an
 *    appointment link — after a refusal that keeps the words ("after hours"
 *    with no number to ring), and saved **switched on**; asserted in what the
 *    API stored. With the add-on revoked: saving, switching on and **getting a
 *    number** are refused (nothing stored, no number held), and **switching
 *    off** is not.
 * 2. **A real call.** The add-on back, a number planted, the receptionist on:
 *    a call rings the **signed voice webhook** — keypad English, a question the
 *    model cannot answer (no turn prompt is written, q891), a message, the end
 *    — and lands in the log. The owner filters it, reads it and **blocks the
 *    caller**; the same number ringing again is rejected unanswered; unblocked.
 * 3. **Revoked again: reading and blocking are not refused.** A new call is
 *    refused ("not taking calls"), and the log, the call and its Block button
 *    still work.
 * 4. **Figures** by outcome for the week.
 *
 * axe on every page the flows reach.
 *
 * ## No provider credential is involved
 *
 * The call is signed as Telnyx signs one (TASK-111, ADR-175) with an Ed25519
 * key **the test was given**, whose public half `api-core` holds as
 * `TELNYX_PUBLIC_KEY` beside a made-up API key and an `.invalid` webhook base
 * (see `VOICE_WEBHOOK_REQUIRED`). The number is planted because buying one
 * is a purchase; the purchase this spec presses is refused before any provider
 * is asked. Nothing leaves the machine.
 *
 * ## What is planted, and put back
 *
 * The account promoted to the `business` audience (q543), the `receptionist`
 * cell on the default plan and the `ai_receptionist` flag — each read first
 * and restored — and the receptionist rows, which reference no business and
 * are removed by id.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  claimAndApprove,
  cleanUp,
  cleanUpReceptionist,
  databaseIsLocal,
  defaultPlanCell,
  nextTurnQuery,
  plantReceptionistNumber,
  promoteToBusiness,
  receptionistCallRows,
  receptionistNumberCount,
  rememberAccessToken,
  ringVoiceWebhook,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  setFlagState,
  STACK_REQUIRED,
  VOICE_WEBHOOK_REQUIRED,
  voiceWebhookConfigured,
  type Account,
} from './support/fixtures';

const PREFIX = 'p99crecep';
const CALLER = '+15550142777';
const OTHER_CALLER = '+15550142888';
/** The refusal worded by its `can()` step (`receptionistRefusalOf`), not the guard's generic 403. */
const NO_ADD_ON = 'does not include the AI Receptionist add-on';

interface Fixtures {
  readonly owner: Account;
  readonly businessId: string;
  readonly previousCell: unknown;
  readonly previousFlag: string;
  /** One sign-in for the file: the business suite runs at the auth throttle's ceiling (P83d). */
  readonly cookies: readonly Cookie[];
}

interface StoredSettings {
  readonly settings: {
    readonly enabled: boolean;
    readonly mode: string;
    readonly agentName: string;
    readonly locale: string;
    readonly languages: readonly string[];
    readonly greetings: readonly { locale: string; text: string }[];
    readonly faq: readonly { question: string; answer: string }[];
    readonly leadQuestions: readonly string[];
    readonly transferNumber: string | null;
    readonly recording: boolean;
    readonly appointmentUrl: string | null;
  };
  readonly number: { readonly number: string } | null;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  if (!voiceWebhookConfigured()) {
    skipReason = VOICE_WEBHOOK_REQUIRED;
    return;
  }
  await cleanUp(PREFIX);

  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const owner = await seedAccount(`${PREFIX}own`);
  const operator = await seedStaff(`${PREFIX}ops`, 'super_admin');
  const category = await seedCategory(`${PREFIX}-plumbers-${unique}`);
  const listing = await seedUnclaimedBusiness({
    name: `${PREFIX} The Receptionist House ${unique}`,
    slug: `${PREFIX}-receptionist-house-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId: listing.id });

  await promoteToBusiness(owner.userId);
  const previousCell = await defaultPlanCell('receptionist');
  await setDefaultPlanCell('receptionist', true, [owner.userId]);
  const previousFlag = await setFlagState('ai_receptionist', 'enabled');

  const cookies = await sessionCookies(browser, owner);
  rememberAccessToken(owner, cookies);
  fixtures = { owner, businessId: listing.id, previousCell, previousFlag, cookies };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await cleanUpReceptionist(fixtures.businessId);
  await setDefaultPlanCell('receptionist', fixtures.previousCell, [fixtures.owner.userId]);
  await setFlagState(
    'ai_receptionist',
    fixtures.previousFlag === 'enabled' ? 'enabled' : 'disabled',
  );
  await cleanUp(PREFIX);
});

/** WCAG 2.1 AA on the page as it stands; `color-contrast` is P28's palette question. */
async function expectAccessible(page: Page): Promise<void> {
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(axe.violations).toEqual([]);
}

/** A test id on the screen now — Next keeps the previous route mounted and hidden (P52). */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

/** Fill and read back: WebKit may empty a field after `fill()` (P88d). */
async function fillIn(page: Page, locator: ReturnType<Page['getByTestId']>, value: string) {
  await expect(async () => {
    await locator.fill(value);
    await expect(locator).toHaveValue(value);
  }).toPass();
}

async function stored(owner: Account, businessId: string): Promise<StoredSettings> {
  const response = await apiAs(owner, `/businesses/${businessId}/receptionist`);
  expect(response.status).toBe(200);
  return (await response.json()) as StoredSettings;
}

async function blockedIn(owner: Account, businessId: string, callId: string): Promise<boolean> {
  const response = await apiAs(owner, `/businesses/${businessId}/receptionist/calls/${callId}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { blocked: boolean }).blocked;
}

/** A call sid of the provider's shape, unique per call. */
function callSid(): string {
  return `CA${Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')}`;
}

test('settings: switched on with the add-on; without it saving, switching on and buying are refused and switching off is not', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(240_000);
  const { owner, businessId } = seeded;

  await useSession(page, seeded.cookies);
  await page.goto(`/b/${businessId}/receptionist`);
  await expect(page.getByRole('heading', { level: 1, name: 'AI Receptionist' })).toBeVisible();
  await expect(shown(page, 'receptionist-status').getByText('Off', { exact: true })).toBeVisible();
  await expect(shown(page, 'receptionist-get-number')).toBeVisible();
  await expectAccessible(page);

  const form = page.getByRole('form', { name: 'Receptionist settings' });
  await fillIn(page, shown(page, 'receptionist-agent-name'), 'Nora');
  await form.getByLabel('Español', { exact: true }).check();
  await fillIn(
    page,
    shown(page, 'receptionist-greeting'),
    'Thanks for calling the House. Nora speaking.',
  );
  await shown(page, 'receptionist-faq-add').click();
  await form.getByLabel('FAQ question 1', { exact: true }).fill('Do you do emergency call-outs?');
  await form.getByLabel('FAQ answer 1', { exact: true }).fill('Yes, around the clock.');
  await shown(page, 'receptionist-lead-add').click();
  await form.getByLabel('Qualifying question 1', { exact: true }).fill('What needs fixing?');
  await shown(page, 'receptionist-recording').check();
  await expect(shown(page, 'receptionist-disclosure')).toContainText(
    'This call may be recorded and transcribed.',
  );
  await fillIn(page, shown(page, 'receptionist-appointment-url'), 'https://book.example.com/p99c');

  // "After hours" with no number to ring: refused on the box, every word kept.
  await shown(page, 'receptionist-mode').selectOption('after_hours');
  await shown(page, 'receptionist-switch-on').click();
  await expect(form.getByText('Answering after hours only needs a number')).toBeVisible();
  await expect(shown(page, 'receptionist-agent-name')).toHaveValue('Nora');
  await expect(form.getByLabel('FAQ answer 1', { exact: true })).toHaveValue(
    'Yes, around the clock.',
  );
  expect((await stored(owner, businessId)).settings.enabled).toBe(false);

  await fillIn(page, shown(page, 'receptionist-transfer'), '+1 415 555 0142');
  await shown(page, 'receptionist-switch-on').click();
  await expect(form.getByText('Saved.')).toBeVisible();
  await expect(shown(page, 'receptionist-status').getByText('On', { exact: true })).toBeVisible();

  const on = await stored(owner, businessId);
  expect(on.settings).toEqual({
    enabled: true,
    mode: 'after_hours',
    agentName: 'Nora',
    voice: 'warm',
    locale: 'en-US',
    languages: ['es-US'],
    greetings: [{ locale: 'en-US', text: 'Thanks for calling the House. Nora speaking.' }],
    faq: [{ question: 'Do you do emergency call-outs?', answer: 'Yes, around the clock.' }],
    leadQuestions: ['What needs fixing?'],
    transferNumber: '+14155550142',
    recording: true,
    appointmentUrl: 'https://book.example.com/p99c',
  });

  // ---- the add-on revoked -------------------------------------------------
  await setDefaultPlanCell('receptionist', null, [owner.userId]);
  await page.reload();

  await fillIn(page, shown(page, 'receptionist-agent-name'), 'Nora Two');
  await shown(page, 'receptionist-save').click();
  await expect(form.getByRole('alert').filter({ hasText: NO_ADD_ON })).toBeVisible();
  await expect(shown(page, 'receptionist-agent-name')).toHaveValue('Nora Two');
  expect((await stored(owner, businessId)).settings.agentName).toBe('Nora');

  await shown(page, 'receptionist-get-number').click();
  await expect(
    page
      .getByRole('form', { name: 'Get a number' })
      .getByRole('alert')
      .filter({ hasText: NO_ADD_ON }),
  ).toBeVisible();
  expect(await receptionistNumberCount(businessId)).toBe(0);

  await shown(page, 'receptionist-switch-off').click();
  await expect(shown(page, 'receptionist-status').getByText('Off', { exact: true })).toBeVisible();
  expect((await stored(owner, businessId)).settings.enabled).toBe(false);

  await shown(page, 'receptionist-switch-on').click();
  await expect(form.getByRole('alert').filter({ hasText: NO_ADD_ON })).toBeVisible();
  expect((await stored(owner, businessId)).settings.enabled).toBe(false);
  await expectAccessible(page);

  await setDefaultPlanCell('receptionist', true, [owner.userId]);
});

test('a call to the number lands in the log; the owner filters it, reads it and blocks the caller', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(240_000);
  const { owner, businessId } = seeded;

  const number = await plantReceptionistNumber(businessId);
  const current = await stored(owner, businessId);
  const switched = await apiAs(owner, `/businesses/${businessId}/receptionist`, {
    method: 'PUT',
    body: { ...current.settings, enabled: true, mode: 'always', recording: false },
  });
  expect(switched.status).toBe(200);

  // The call, as the provider would place it.
  const sid = callSid();
  const menu = await ringVoiceWebhook('incoming', { CallSid: sid, From: CALLER, To: number });
  expect(menu.status).toBe(200);
  expect(menu.texml).toContain('Thanks for calling the House. Nora speaking.');
  expect(menu.texml).toContain('Para Español');
  const call = nextTurnQuery(menu.texml);
  const english = await ringVoiceWebhook('turn', { CallSid: sid, Digits: '1' }, call);
  expect(english.texml).toContain('input="speech"');
  const asked = await ringVoiceWebhook(
    'turn',
    { CallSid: sid, SpeechResult: 'Are you open on Sundays?' },
    call,
  );
  expect(asked.texml).toMatch(/message/u);
  const message = 'This is Ana, please call me back about a leaking boiler.';
  const taken = await ringVoiceWebhook('turn', { CallSid: sid, SpeechResult: message }, call);
  expect(taken.texml).toContain('<Hangup');
  await ringVoiceWebhook('status', { CallSid: sid, CallStatus: 'completed', CallDuration: '75' });

  const [row] = await receptionistCallRows(businessId);
  expect(row).toMatchObject({ status: 'completed', outcome: 'message', message });
  const callId = row?.id ?? '';

  // The log, filtered both ways.
  await useSession(page, seeded.cookies);
  await page.goto(`/b/${businessId}/receptionist/calls`);
  await expect(shown(page, `call-outcome-${callId}`)).toHaveText('Message');
  await expect(
    shown(page, 'receptionist-calls').getByRole('link', { name: CALLER }),
  ).toHaveAttribute('href', `tel:${CALLER}`);
  await expectAccessible(page);
  await shown(page, 'calls-filter-lead').click();
  await expect(
    shown(page, 'receptionist-calls').getByText('No calls with this outcome.'),
  ).toBeVisible();
  await shown(page, 'calls-filter-message').click();
  await expect(shown(page, `call-outcome-${callId}`)).toBeVisible();

  // The call: the message, the conversation, and blocking its caller.
  await shown(page, `call-link-${callId}`).click();
  await expect(shown(page, 'call-message')).toHaveText(message);
  await expect(shown(page, 'call-turns')).toContainText('Are you open on Sundays?');
  await expect(shown(page, 'call-recording')).toHaveAttribute('data-recording', 'none');
  await expectAccessible(page);

  await shown(page, 'receptionist-block').click();
  await expect(shown(page, 'call-blocked')).toBeVisible();
  await expect(shown(page, 'receptionist-unblock')).toBeVisible();
  expect(await blockedIn(owner, businessId, callId)).toBe(true);

  const again = await ringVoiceWebhook('incoming', {
    CallSid: callSid(),
    From: CALLER,
    To: number,
  });
  expect(again.texml).toContain('<Reject');

  await shown(page, 'receptionist-unblock').click();
  await expect(shown(page, 'receptionist-block')).toBeVisible();
  expect(await blockedIn(owner, businessId, callId)).toBe(false);
});

test('without the add-on a call is refused, and the log, the call and blocking still work', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(180_000);
  const { owner, businessId } = seeded;

  await setDefaultPlanCell('receptionist', null, [owner.userId]);
  const number = (await stored(owner, businessId)).number?.number ?? '';
  const refused = await ringVoiceWebhook('incoming', {
    CallSid: callSid(),
    From: OTHER_CALLER,
    To: number,
  });
  expect(refused.texml).toContain('not taking calls');

  const rows = await receptionistCallRows(businessId);
  expect(rows.map((row) => row.outcome)).toEqual(['message', 'spam', 'refused']);
  const messageCall = rows[0]?.id ?? '';

  await useSession(page, seeded.cookies);
  await page.goto(`/b/${businessId}/receptionist/calls`);
  await expect(shown(page, `call-outcome-${rows[2]?.id ?? ''}`)).toHaveText('Not taking calls');
  await page.goto(`/b/${businessId}/receptionist/calls/${messageCall}`);
  await expect(shown(page, 'call-message')).toBeVisible();
  await shown(page, 'receptionist-block').click();
  await expect(shown(page, 'call-blocked')).toBeVisible();
  expect(await blockedIn(owner, businessId, messageCall)).toBe(true);

  await setDefaultPlanCell('receptionist', true, [owner.userId]);
});

test('figures by outcome for the week', async ({ page }) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  const seeded = fixtures;
  if (seeded === undefined) return;
  const { businessId } = seeded;

  await useSession(page, seeded.cookies);
  await page.goto(`/b/${businessId}/receptionist/analytics?days=7`);
  await expect(shown(page, 'receptionist-total-calls')).toHaveText('3');
  await expect(shown(page, 'receptionist-total-minutes')).toHaveText('1');
  await expect(shown(page, 'analytics-outcome-message')).toHaveText('1');
  await expect(shown(page, 'analytics-outcome-spam')).toHaveText('1');
  await expect(shown(page, 'analytics-outcome-refused')).toHaveText('1');
  await expect(shown(page, 'analytics-outcome-lead')).toHaveText('0');
  await expectAccessible(page);
});
