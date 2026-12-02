/**
 * **The registration form builder, and answering it** (P100j · TASK-100j;
 * `NET-1`, `RSVP-1`; feature map §27 row 3; ADR-139).
 *
 * Walked in a browser against the real API and PostgreSQL:
 *
 * 1. With `registration_form_builder` **off**, the builder on the event's RSVPs
 *    section offers P48's four kinds and no condition or sensitive control.
 * 2. With it on, every §27 type is offered; a second question is a
 *    registration form, which the organizer's plan does not include until the
 *    `registration.forms` cell is granted — the builder says so and holds the
 *    save. A sensitive word in a label must be declared, beside the question.
 * 3. A form of every type — required, a condition, a consent — is saved and
 *    stored under the vocabulary ADR-139 §1 names.
 * 4. A guest answers it: a conditional question appears only once its
 *    condition is met, each refusal (`checkRegistrationAnswers` on the API)
 *    lands beside the question it names, and a value typed into a question a
 *    condition hid again is not sent.
 * 5. The organizer downloads the answers file.
 * 6. With the flag back off, the builder keeps what it cannot edit, and the
 *    organizer can still change capacity (ADR-139 §2's saved-question rule).
 *
 * axe (WCAG 2.1 AA, `color-contrast` tracked by `a11y.spec.ts` as in every spec) runs on
 * the builder and on the questions.
 *
 * ## What the fixtures do by SQL, and why
 *
 * - **The flag**, read first and restored as found: a platform switch is an
 *   administrator's decision.
 * - **`rsvp.max_questions`**, raised to fit one question of every type (the
 *   shipped ten is the console's to raise), and put back to its catalogued
 *   default afterwards — written, not deleted, because the seeded row is one
 *   the console lists.
 * - **The plan cells** every event spec writes, and `registration.forms` —
 *   granted part-way through, because the plan is what the builder words.
 */

/* oxlint-disable no-await-in-loop -- every loop here drives ONE page in
   sequence; `Promise.all` would race actions against the same tab. */

import { readFile } from 'node:fs/promises';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { configKey } from '@jeiger/contracts';

import { API_REQUIRED, apiIsUp, freshAccount, hydrated, registerThroughForm } from './support/api';
import {
  allowEventCreation,
  cleanUpAccounts,
  cleanUpEvents,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  eventIdByTitle,
  flagStateOf,
  grantConsumerCapability,
  restoreFlagState,
  revokeConsumerCapability,
  rsvpAnswersOf,
  rsvpSettingsRow,
  setConfig,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p100jform';
const TITLE = `${PREFIX} Supper club`;
const FLAG = 'registration_form_builder';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let eventId = '';
let organizerId = '';
let guestId = '';
let guestName = '';
let flagWas = 'disabled';
let organizer: Page;
let guest: Page;

function shown(page: Page, testId: string): Locator {
  return page.getByTestId(testId).filter({ visible: true });
}

/** Fill and read back: WebKit can leave a controlled input empty after `fill()`. */
async function type(field: Locator, value: string): Promise<void> {
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

async function signUp(page: Page): Promise<{ id: string; name: string }> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  return { id: await userIdByDisplayName(account.displayName), name: account.displayName };
}

const daysAhead = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** The kinds the builder offers to add. */
async function offeredKinds(page: Page): Promise<string[]> {
  return shown(page, 'builder-add-kind')
    .locator('option')
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
}

/** Add a question of one kind and write its label; returns the question's box. */
/** Each control the browser would refuse to submit, with why, so a blocked Save says so. */
async function invalidFields(form: Locator): Promise<string[]> {
  return form.evaluate((element) =>
    [...(element as HTMLFormElement).elements]
      .filter((control) => control instanceof HTMLInputElement && !control.validity.valid)
      .map((control) => {
        const { validity } = control as HTMLInputElement;
        const flags = [
          'badInput',
          'valueMissing',
          'rangeUnderflow',
          'rangeOverflow',
          'stepMismatch',
          'typeMismatch',
        ].filter((flag) => validity[flag as keyof ValidityState] === true);
        return `${(control as HTMLInputElement).name}: ${flags.join(', ')}`;
      }),
  );
}

async function addQuestion(page: Page, kind: string, id: string, label: string): Promise<Locator> {
  await shown(page, 'builder-add-kind').selectOption(kind);
  await shown(page, 'builder-add').click();
  const question = shown(page, `builder-question-${id}`);
  await type(question.getByTestId('builder-label'), label);
  return question;
}

/** WCAG 2.1 A and AA; `color-contrast` is `a11y.spec.ts`'s tracked palette defect, as in every spec. */
async function axeClean(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(AXE_TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(
    violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`,
    ),
  ).toEqual([]);
}

test.describe('NET-1 · the registration form builder and answering it (P100j)', () => {
  // WebKit filled the twelve-question form in 2.0 min with every action
  // succeeding — a limit on the engine, not the product (the RSVP spec's rule).
  test.describe.configure({ mode: 'serial', timeout: 300_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    flagWas = await flagStateOf(FLAG);
    await disableFlag(FLAG);
    await setConfig('rsvp.max_questions', 20);

    organizer = await newPerson(browser);
    guest = await newPerson(browser);
    organizerId = (await signUp(organizer)).id;
    const signedUp = await signUp(guest);
    guestId = signedUp.id;
    guestName = signedUp.name;
    await allowEventCreation(organizerId, { dateMode: false });
    // Taken away so the builder's plan sentence is reachable; granted in step 2.
    await revokeConsumerCapability('registration.forms', organizerId);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await revokeConsumerCapability('registration.forms');
    // Back to the seeded row's value, not deleted: the console lists the row.
    await setConfig('rsvp.max_questions', configKey('rsvp.max_questions')?.default);
    await restoreFlagState(FLAG, flagWas);
    await organizer?.context().close();
    await guest?.context().close();
  });

  test('an organizer publishes an event and opens RSVPs', async () => {
    await organizer.goto('/events/new');
    const choice = organizer.getByRole('radio', { name: 'Event', exact: true });
    if ((await choice.count()) > 0) await choice.check();
    else await expect(shown(organizer, 'event-kind')).toHaveText('Event');
    await organizer.getByLabel('Title').fill(TITLE);
    await organizer.getByRole('button', { name: 'Continue' }).click();
    await organizer.waitForURL(/\/events\/[0-9a-f-]+\/edit$/u);
    eventId = await eventIdByTitle(TITLE);

    await organizer.getByLabel('Date', { exact: true }).fill(daysAhead(10));
    await organizer.getByLabel('Start time').fill('19:00');
    await organizer.getByLabel('Duration (minutes)').fill('180');
    await organizer.getByRole('button', { name: 'Save details' }).click();
    await expect(organizer.getByText('Details saved.')).toBeVisible();
    await shown(organizer, 'publish-event').click();
    await organizer.waitForURL(new RegExp(`/events/${eventId}$`, 'u'));

    await organizer.goto(`/events/${eventId}/edit`);
    // Before RSVPs are open the builder says where to start rather than drawing a form.
    await expect(shown(organizer, 'builder-not-open')).toBeVisible();
    await type(shown(organizer, 'rsvp-capacity'), '20');
    await shown(organizer, 'rsvp-settings-save').click();
    await expect(shown(organizer, 'rsvp-headcount')).toContainText('counted against capacity');
    await organizer.reload();
    await expect(shown(organizer, 'registration-builder')).toBeVisible();
  });

  test('with the builder flag off, only P48’s four kinds are offered', async () => {
    expect(await offeredKinds(organizer)).toEqual(['text', 'textarea', 'dropdown', 'yes_no']);
    await addQuestion(organizer, 'yes_no', 'q1', 'Coming hungry?');
    await expect(shown(organizer, 'builder-show-when')).toHaveCount(0);
    await expect(shown(organizer, 'builder-sensitive')).toHaveCount(0);
    await axeClean(organizer);
  });

  test('with it on, every type is offered — and a form needs the plan that sells one', async () => {
    await enableFlag(FLAG);
    await organizer.reload();
    expect(await offeredKinds(organizer)).toEqual([
      'text',
      'textarea',
      'number',
      'email',
      'phone',
      'dropdown',
      'radio',
      'checkbox',
      'multi_select',
      'date',
      'consent',
    ]);

    // One optional text question is the basic RSVP question; a second is a form.
    await addQuestion(organizer, 'text', 'q1', 'Your full name');
    await expect(shown(organizer, 'builder-needs-forms')).toHaveCount(0);
    await addQuestion(organizer, 'email', 'q2', 'Email for the menu');
    await expect(shown(organizer, 'builder-needs-forms')).toContainText(
      'your plan does not include',
    );
    await expect(shown(organizer, 'builder-upgrade-link')).toHaveAttribute('href', '/plans');
    await expect(shown(organizer, 'builder-save')).toBeDisabled();

    // A sensitive word must be declared, said beside the question that uses it.
    const faith = await addQuestion(organizer, 'text', 'q3', 'Your religion, for the seating?');
    await expect(faith.getByTestId('builder-problems')).toContainText('something sensitive');
    await faith.getByTestId('builder-remove-q3').click();

    await grantConsumerCapability('registration.forms', true, organizerId);
    await organizer.reload();
    await expect(shown(organizer, 'builder-empty')).toBeVisible();
  });

  test('the organizer builds and saves a form of every type', async () => {
    await addQuestion(organizer, 'text', 'q1', 'Your full name');
    await shown(organizer, 'builder-question-q1')
      .getByRole('checkbox', { name: 'Required' })
      .click();
    await addQuestion(organizer, 'textarea', 'q2', 'Anything we should know?');
    const years = await addQuestion(organizer, 'number', 'q3', 'Years spent cooking');
    await type(years.getByTestId('builder-min'), '0');
    await type(years.getByTestId('builder-max'), '80');
    await years.getByRole('checkbox', { name: 'Whole numbers only' }).click();
    await addQuestion(organizer, 'email', 'q4', 'Email for the menu');
    await addQuestion(organizer, 'phone', 'q5', 'Phone on the night');
    const apron = await addQuestion(organizer, 'dropdown', 'q6', 'Apron size');
    await type(apron.getByTestId('builder-options'), 'S\nM\nL');
    const dish = await addQuestion(organizer, 'radio', 'q7', 'Bringing a dish?');
    await type(dish.getByTestId('builder-options'), 'Yes please\nNot this time');
    const which = await addQuestion(organizer, 'text', 'q8', 'Which dish?');
    await which.getByTestId('builder-show-when').selectOption('q7');
    await which.getByTestId('builder-show-when-equals').selectOption('Yes please');
    await addQuestion(organizer, 'checkbox', 'q9', 'Vegetarian');
    const courses = await addQuestion(organizer, 'multi_select', 'q10', 'Courses you like');
    await type(courses.getByTestId('builder-options'), 'Starters\nMains\nDesserts');
    await type(courses.getByTestId('builder-max-selections'), '2');
    await addQuestion(organizer, 'date', 'q11', 'Arrival date');
    const terms = await addQuestion(organizer, 'consent', 'q12', 'I accept the code of conduct');
    await terms.getByRole('checkbox', { name: 'Must be ticked to RSVP' }).click();

    await expect(shown(organizer, 'builder-problems')).toHaveCount(0);
    await axeClean(organizer);
    await shown(organizer, 'builder-save').click();
    await expect(shown(organizer, 'builder-saved')).toBeVisible();

    // What was stored, not what was typed (P83d's rule).
    const stored = await rsvpSettingsRow(eventId);
    // ADR-139 §1: what P48 could have asked is written in P48's names, so the
    // release before still reads it; the conditional `text` could not be.
    expect(stored?.questions.map((question) => question.type)).toEqual([
      'short_text',
      'long_text',
      'number',
      'email',
      'phone',
      'single_select',
      'radio',
      'text',
      'checkbox',
      'multi_select',
      'date',
      'consent',
    ]);
    expect(stored?.questions[7]).toMatchObject({
      id: 'q8',
      showWhen: { fieldId: 'q7', equals: 'Yes please' },
    });
    expect(stored?.capacity).toBe(20);
  });

  test('a guest answers it, and each refusal lands beside its question', async () => {
    await guest.goto(`/events/${eventId}`);
    const questions = shown(guest, 'registration-questions');
    await expect(questions).toBeVisible();
    await expect(shown(guest, 'answer-q8')).toHaveCount(0);
    // A box filled before React adopts it is emptied by hydration: the
    // refusal then named q1, not the consent (Linux WebKit, TASK-117u4).
    await hydrated(guest, '[data-testid="answer-q1"]');

    await type(shown(guest, 'answer-q1'), guestName);
    await guest.getByRole('button', { name: 'Going', exact: true }).click();
    // The consent is required: the API names it, and the sentence is beside it.
    const consent = shown(guest, 'answer-q12');
    await expect(consent).toHaveAttribute('aria-invalid', 'true');
    await expect(
      guest.getByRole('alert').filter({ hasText: 'Please answer this question.' }),
    ).toBeVisible();
    expect(await rsvpAnswersOf(eventId, guestId)).toBeUndefined();

    await consent.click();
    await type(shown(guest, 'answer-q5'), 'call me');
    await guest.getByRole('button', { name: 'Going', exact: true }).click();
    await expect(shown(guest, 'answer-q5')).toHaveAttribute('aria-invalid', 'true');
    await expect(questions.getByText('That is not a phone number.')).toBeVisible();
    // Said once, beside the question; the panel only points at it.
    await expect(guest.getByText('That is not a phone number.')).toHaveCount(1);
    await expect(shown(guest, 'answers-refused')).toBeVisible();
    // What was typed survives the refusal.
    await expect(shown(guest, 'answer-q1')).toHaveValue(guestName);

    await type(shown(guest, 'answer-q5'), '+44 20 7946 0000');
    await type(shown(guest, 'answer-q3'), '12');
    await type(shown(guest, 'answer-q4'), 'guest@example.org');
    await shown(guest, 'answer-q6').selectOption('M');
    await shown(guest, 'answer-q7').getByLabel('Yes please').check();
    await expect(shown(guest, 'answer-q8')).toBeVisible();
    await type(shown(guest, 'answer-q8'), 'Lemon tart');
    await shown(guest, 'answer-q9').click();
    await shown(guest, 'answer-q10').getByLabel('Starters').check();
    await shown(guest, 'answer-q10').getByLabel('Desserts').check();
    await type(shown(guest, 'answer-q11'), daysAhead(10));
    await axeClean(guest);
    await guest.getByRole('button', { name: 'Going', exact: true }).click();
    await expect(shown(guest, 'rsvp-status')).toContainText('going');

    const stored = await rsvpAnswersOf(eventId, guestId);
    expect(stored?.status).toBe('going');
    expect(Object.fromEntries(stored?.answers.map((a) => [a.questionId, a.value]) ?? [])).toEqual({
      q1: guestName,
      q3: '12',
      q4: 'guest@example.org',
      q5: '+44 20 7946 0000',
      q6: 'M',
      q7: 'Yes please',
      q8: 'Lemon tart',
      q9: true,
      q10: ['Starters', 'Desserts'],
      q11: daysAhead(10),
      q12: true,
    });
  });

  test('an answer to a question a condition hid again is not sent', async () => {
    await guest.reload();
    // The saved answers are the starting point.
    await expect(shown(guest, 'answer-q8')).toHaveValue('Lemon tart');
    await shown(guest, 'answer-q7').getByLabel('Not this time').check();
    await expect(shown(guest, 'answer-q8')).toHaveCount(0);
    await guest.getByRole('button', { name: 'Going', exact: true }).click();
    await expect
      .poll(async () => (await rsvpAnswersOf(eventId, guestId))?.answers.map((a) => a.questionId))
      .not.toContain('q8');
    const answers = (await rsvpAnswersOf(eventId, guestId))?.answers ?? [];
    expect(answers.find((answer) => answer.questionId === 'q7')?.value).toBe('Not this time');
  });

  test('the organizer downloads the answers', async () => {
    await organizer.goto(`/events/${eventId}/edit`);
    const [download] = await Promise.all([
      organizer.waitForEvent('download'),
      shown(organizer, 'builder-answers-export').click(),
    ]);
    expect(download.suggestedFilename()).toBe(`event-${eventId}-answers.csv`);
    const csv = await readFile(await download.path(), 'utf8');
    expect(csv).toContain('Your full name');
    expect(csv).toContain('Courses you like');
    expect(csv).toContain(guestName);
    expect(csv).toContain('Starters; Desserts');
  });

  test('with the flag back off, the builder keeps what it cannot edit, and capacity still saves', async () => {
    await disableFlag(FLAG);
    await organizer.reload();
    expect(await offeredKinds(organizer)).toEqual(['text', 'textarea', 'dropdown', 'yes_no']);
    // A number question needs the builder: kept as stored, not editable.
    await expect(
      shown(organizer, 'builder-question-q3').getByTestId('builder-locked'),
    ).toBeVisible();
    await expect(
      shown(organizer, 'builder-question-q1').getByTestId('builder-label'),
    ).toBeVisible();

    await type(shown(organizer, 'rsvp-capacity'), '30');
    // Empty window boxes keep what is stored. Re-sending them is P86c's own
    // round trip, which reads a UTC wall clock in the server's zone (q947),
    // and the server then refuses the window ("must close by the time the
    // event starts").
    await organizer.getByLabel('Answers open').fill('');
    await organizer.getByLabel('Answers close').fill('');
    // Linux WebKit draws its own date-time editor, and once a box was emptied
    // it blocked the submit on "Answers open" (focus moved there, nothing was
    // sent) although its `validity` said valid; three CI runs, by `fill('')`
    // and by value alike (TASK-108g). Every other control is checked below,
    // the server judges the window itself, and only the browser's own
    // pre-submit check is skipped. Whether Safari users can reach that state by
    // hand is an open question, not something this spec can show.
    await shown(organizer, 'rsvp-settings-form').evaluate((form) => {
      (form as HTMLFormElement).noValidate = true;
    });
    expect(await invalidFields(shown(organizer, 'rsvp-settings-form'))).toEqual([]);
    await shown(organizer, 'rsvp-settings-save').click();
    await expect.poll(async () => (await rsvpSettingsRow(eventId))?.capacity).toBe(30);
    expect((await rsvpSettingsRow(eventId))?.questions).toHaveLength(12);
  });
});
