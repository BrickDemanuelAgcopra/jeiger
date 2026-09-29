/**
 * P84d's acceptance criterion: **a prompt written in the console changes what a
 * feature answers** (`AI-1`, feature map §33, §40).
 *
 * TASK-084's line says "prompts editable in admin", P27 built
 * `/admin/ai/prompts/*` to do it, and until this prompt nothing called it. So
 * the claim under test is not "the form posts" — it is that writing copy here
 * is what takes a feature from refusing to answering, which is the thing every
 * other P84 surface is waiting on.
 *
 * ## What it proves, and what it deliberately cannot
 *
 * `POST /events/ai-generate` refuses identically whether the prompt is missing
 * or a provider is not configured — one 503 `ai_unavailable`, on purpose,
 * because neither is something the organizer could do differently. So driving
 * the *consumer* route would prove nothing about the prompt, and this
 * repository has no vendor credential to make the difference visible.
 *
 * What does change observably is `POST /admin/ai/prompts/:key/preview`: with no
 * prompt it 404s, and with one it renders the active version's template with
 * the operator's values, after PII scrubbing. That is the same engine the
 * feature runs through, one gate short of the vendor — so the spec walks the
 * whole loop (unwritten → write → turn on → render → turn off) and reads the
 * `ai_prompts` row at each end rather than trusting the screen's own words.
 *
 * ## The key it writes is the one the deployment actually asks for
 *
 * `event.ai_draft_prompt_key` resolves to `event.draft` on a fresh database,
 * and the spec writes *that* key rather than an invented one — which is what
 * makes the status line on AI ▸ flip, and what makes cleanup matter: a prompt
 * left behind is a feature that would start reaching a provider.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  STACK_REQUIRED,
  activePromptVersion,
  apiIsUp,
  cleanUpAccounts,
  cleanUpPrompts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p84ai-admin';

/** What `event.ai_draft_prompt_key` resolves to with no row written. */
const PROMPT_KEY = 'event.draft';

let admin: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];

test.describe('AI console', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

    await relaxInternalMfa();
    await cleanUpPrompts(PROMPT_KEY);
    await cleanUpAccounts(PREFIX);

    admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
    // Signed in once for the file: `POST /auth/login` is throttled at twenty a
    // minute and costs an Argon2id hash, and a suite already at the ceiling
    // breaks a *different* spec with a 429 that reads as a navigation timeout.
    adminSession = await sessionCookies(browser, admin);
  });

  test.afterAll(async () => {
    if (admin === undefined) return;
    await cleanUpPrompts(PROMPT_KEY);
    await cleanUpAccounts(PREFIX);
    await restoreInternalMfa();
  });

  test.beforeEach(() => {
    test.skip(admin === undefined, STACK_REQUIRED);
  });

  test('writing a prompt takes a feature from unwritten to answering', async ({ page }) => {
    await useSession(page, adminSession);

    /* ------------------------------------------------ before: nothing exists */

    await page.goto('/ai');
    await expect(page.getByRole('heading', { level: 1, name: 'AI' })).toBeVisible();

    // The kill switch, which is the first of the five answers to "it is on and
    // nothing happens".
    await expect(page.getByTestId('ai-kill-switch')).toContainText('ai.enabled');

    // The status line resolves the *config row* to a key and then asks whether
    // that key has been written. On a fresh database it has not, and the
    // console says so rather than "AI is off" — a different remedy.
    const drafter = page.getByTestId('prompt-status-event.ai_draft_prompt_key');
    await expect(drafter).toContainText(PROMPT_KEY);
    await expect(drafter).toContainText('not written');

    // Read from the row, not the screen: a console that said "not written" and
    // was looking at the wrong table would pass every assertion about itself.
    expect(await activePromptVersion(PROMPT_KEY)).toBeUndefined();

    /* --------------------------------------------------- write a version */

    await page.goto('/ai/models-prompts');
    await expect(page.getByText('No prompt has been written on this deployment.')).toBeVisible();

    const form = page.getByTestId('prompt-version-form');
    await form.getByLabel('Prompt key').fill(PROMPT_KEY);
    await form
      .getByLabel(/^Template/u)
      .fill('Draft an event description. The organiser said: {{prompt}}');
    await form.getByLabel('What it is for').fill('P84d spec');
    /*
     * `scrubPii` defaults to **empty**, and empty means "scrub nothing" — a
     * guardrail that turned itself on is one an administrator did not choose.
     * So the redaction asserted below only happens because this line asks for
     * it, which is the half of the contract a spec using the default would
     * silently invert.
     */
    await form.getByLabel(/^guardrails/u).fill('{"scrubPii":["email"]}');
    // The feature-key question is a real decision, not an empty box: this one
    // is triggered by a person, so it names the capability §29 sells.
    await form.getByLabel('Gate on a plan capability?').selectOption('true');
    await form.getByLabel('Feature key').selectOption('event.ai_generate');
    await form.getByRole('button', { name: /Save version/u }).click();

    await expect(page.getByText(/Read it back, preview it, then turn it on/u)).toBeVisible();

    // Written, and **not** active — the API's split, which the console keeps
    // visible rather than helpfully collapsing.
    expect(await activePromptVersion(PROMPT_KEY)).toBeUndefined();

    /* ------------------------------------------------------------ turn it on */

    await page.goto(`/ai/models-prompts/${encodeURIComponent(PROMPT_KEY)}`);
    await expect(page.getByRole('heading', { level: 1, name: PROMPT_KEY })).toBeVisible();
    await page.getByRole('button', { name: 'Turn on' }).click();

    // Success navigates with a closed-list outcome, because the button that did
    // it unmounts with the row's state (P52).
    await expect(page.getByText(/Turned on\./u)).toBeVisible();
    expect(await activePromptVersion(PROMPT_KEY)).toBe(1);

    /* ---------------------------------- the feature now answers differently */

    // The same engine the feature runs through, one gate short of the vendor.
    const preview = page.getByTestId('prompt-preview-form');
    await preview
      .getByLabel(/^Values/u)
      .fill('{"prompt":"a picnic, write to me at organiser@example.test"}');
    await preview.getByRole('button', { name: 'Render it' }).click();

    const rendered = page.getByTestId('prompt-preview');
    await expect(rendered).toBeVisible();
    // The variable was substituted — this is the written template running.
    await expect(rendered).toContainText('Draft an event description.');
    await expect(rendered).toContainText('a picnic');
    // And the address was scrubbed before it would have left the building —
    // replaced by a typed placeholder rather than dropped, so the model still
    // knows an address was there.
    await expect(rendered).not.toContainText('organiser@example.test');
    await expect(rendered).toContainText('[EMAIL]');
    // Counts, never captures: the console is allowed to know a prompt carried
    // an address and is never allowed to know which.
    await expect(preview).toContainText(/1 email/u);

    /* ---------------------------------------------- and the landing agrees */

    await page.goto('/ai');
    await expect(page.getByTestId('prompt-status-event.ai_draft_prompt_key')).toContainText(
      'registered',
    );

    /* ------------------------- turning it off leaves the history standing */

    await page.goto(`/ai/models-prompts/${encodeURIComponent(PROMPT_KEY)}`);
    await page.getByRole('button', { name: 'Turn off' }).click();
    await expect(page.getByText(/Every version stands/u)).toBeVisible();
    expect(await activePromptVersion(PROMPT_KEY)).toBeUndefined();
    // The version is still there. "Stop using this" is not a delete.
    await expect(page.getByRole('heading', { name: 'Version 1' })).toBeVisible();
  });

  test('every child explains its rules and offers no second editor', async ({ page }) => {
    await useSession(page, adminSession);

    /*
     * The two screens that own no config row of their own. Each is a decision
     * recorded in `lib/ai-consoles.ts` and asserted in the unit test; what this
     * adds is that the operator is *told*, on the page, where the rows live —
     * a screen that simply omitted them would read as a feature with no rules.
     */
    await page.goto('/ai/assistant');
    await expect(
      page.getByRole('heading', { name: 'Rules this screen does not edit' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: '/content/q-a' }).first()).toBeVisible();

    await page.goto('/ai/safety-models');
    // P95 · Review Before You Send's rows are Social ▸ Messages' (PRD §12 q446).
    await expect(page.getByRole('link', { name: '/social/messages' }).first()).toBeVisible();
    // The shipped state, which is stronger than "the feature is off".
    // `.first()`: P85e's media-detector panel says it too (red since P85e; found at P95).
    await expect(page.getByText(/the model is .{0,4}never asked/u).first()).toBeVisible();

    /*
     * The two half-built children render what is real and name the task for the
     * rest, rather than an empty table (the P55 rule).
     */
    await page.goto('/ai/vision');
    // P98c built Menu Vision's line: a caller, and a link to its rows.
    await expect(page.getByTestId('vision-menu-vision')).toBeVisible();
    await expect(page.getByText('Not built yet — TASK-098c.')).toHaveCount(0);
    await expect(page.getByText(/Nothing about an image is scrubbed/u)).toBeVisible();

    // And the one child with no API at all takes the catch-all placeholder,
    // which names the task in its heading. The `getByRole` is deliberate: the
    // task id also appears in the body, and a bare `getByText` matches both.
    await page.goto('/ai/receptionist-host');
    await expect(page.getByRole('heading', { name: 'Planned in TASK-099' })).toBeVisible();
  });

  test('the cost dashboard does not present its two summary rows as accounts', async ({ page }) => {
    await useSession(page, adminSession);
    await page.goto('/ai/usage-cost');

    await expect(page.getByRole('heading', { level: 1, name: 'Usage/Cost' })).toBeVisible();

    /*
     * `(platform)` and `(other accounts)` are not account ids (PRD §12 q596).
     * On a database with no AI calls the table is empty, so what is asserted
     * here is the sentence that says so — the rows themselves are covered by
     * `accountLabel`'s unit-level contract, and a row that looked clickable and
     * 404ed would be the console teaching an operator that an account had been
     * deleted.
     */
    await expect(page.getByText(/are not account ids/u)).toBeVisible();
    await expect(page.getByRole('link', { name: '(platform)' })).toHaveCount(0);

    // A hand-edited window narrows back to the default rather than being sent
    // to the API to be refused.
    await page.goto('/ai/usage-cost?from=yesterday&to=tomorrow');
    await expect(page.getByLabel('From')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/u);
  });
});
