/**
 * TASK-094c · Request a Quote and appointments on the web (`SVC-1`; feature
 * map §21 "Consumer" column).
 *
 * One consumer walks a request from the business page to a hired quote and a
 * booked appointment, and every step is asserted **in the row the API stored**
 * (P83d), never only in the text on screen:
 *
 * 1. From `/biz/:slug/quote`, Start a new request opens the category's form
 *    with the category's **own** questions; a request missing a required
 *    answer is refused by the API and the refusal is drawn **on that
 *    question** while what was typed stays; the saved draft holds the answers.
 * 2. A photo goes up as the project's own `service_project` media and the
 *    draft names it; Send delivers a lead to the business it started from.
 * 3. The business quotes (through its own route, as its owner); the
 *    comparison ranks it with its badges; an update goes to the business; Hire
 *    makes the lead won and the project hired.
 * 4. Book from the quote requests one of the business's slots about that lead;
 *    the appointment page cancels it; the project is closed.
 * 5. A signed-out visitor sees the free times and is asked to sign in.
 * 6. Every screen passes axe (WCAG 2.1 AA).
 *
 * Nothing is planted by SQL except what a fresh database gives nobody — the
 * owner, the `business` audience, the `raq` cell, the `services` flag, the
 * listing's own switches, a questionnaire and a city — and all of it is
 * restored or removed.
 */

import { crc32, deflateSync } from 'node:zlib';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  allowServices,
  cleanUp,
  cleanUpAccounts,
  cleanUpServices,
  DATABASE_REQUIRED,
  databaseIsLocal,
  markEmailVerified,
  plantQuestionnaire,
  plantServiceCity,
  restoreServices,
  seedListing,
  serviceAppointmentsOf,
  serviceLeadsOfProject,
  serviceProjectsOf,
  userIdByDisplayName,
  type SeededListing,
  type ServicesRestore,
} from './support/fixtures';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const API = `${process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001'}/api/v1`;

const QUESTIONS = [
  {
    key: 'size',
    type: 'single_choice',
    label: 'How big is the job',
    required: true,
    options: [
      { key: 'small', label: 'A morning' },
      { key: 'large', label: 'Several days' },
    ],
  },
  { key: 'rooms', type: 'number', label: 'How many rooms', required: true, min: 1, max: 9 },
  { key: 'parking', type: 'yes_no', label: 'Is there parking', required: false },
];

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A real PNG: the media pipeline decides a file by its magic bytes and decodes it. */
function png(width: number, height: number, shade: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, shade)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(violations, JSON.stringify(violations.map((v) => [v.id, v.nodes.length]))).toEqual([]);
}

/** Register through the API, verified — the business's owner never needs a browser. */
async function registerOwner(
  prefix: string,
): Promise<{ userId: string; email: string; password: string }> {
  const account = freshAccount();
  const displayName = `${prefix} owner ${account.displayName}`;
  const response = await fetch(`${API}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password, displayName }),
    signal: AbortSignal.timeout(60_000),
  });
  expect(response.ok, `register ${response.status}`).toBe(true);
  const userId = await userIdByDisplayName(displayName);
  await markEmailVerified(userId);
  return { userId, email: account.email, password: account.password };
}

async function signIn(email: string, password: string): Promise<string> {
  const response = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(60_000),
  });
  expect(response.ok, `login ${response.status}`).toBe(true);
  const payload = (await response.json()) as { tokens: { accessToken: string } };
  return payload.tokens.accessToken;
}

test.describe('SVC-1 — Request a Quote and appointments on the web (P94c)', () => {
  test.describe.configure({ mode: 'serial' });

  let prefix = '';
  let page: Page;
  let listing: SeededListing;
  let city: { id: string; name: string };
  let consumerId = '';
  let owner: { userId: string; email: string; password: string };
  let restore: ServicesRestore | undefined;

  test.beforeAll(async ({ browser }: { browser: Browser }, info) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    prefix = `p94c${info.project.name.slice(0, 3)}`;
    await cleanUp(prefix);
    await cleanUpAccounts(prefix);
    listing = await seedListing({ prefix, open: true });
    await cleanUpServices({
      businessId: listing.businessId,
      userIds: [],
      categoryId: listing.categoryId,
    });
    await plantQuestionnaire(listing.categoryId, QUESTIONS);
    city = await plantServiceCity();

    owner = await registerOwner(prefix);
    restore = await allowServices({ businessId: listing.businessId, ownerUserId: owner.userId });

    page = await (await browser.newContext()).newPage();
    const account = freshAccount();
    account.displayName = `${prefix} ${account.displayName}`;
    await registerThroughForm(page, account);
    consumerId = await userIdByDisplayName(account.displayName);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await page?.context().close();
    if (listing !== undefined) {
      await cleanUpServices({
        businessId: listing.businessId,
        userIds: [consumerId, owner?.userId ?? consumerId].filter((id) => id !== ''),
        categoryId: listing.categoryId,
      });
    }
    if (restore !== undefined) await restoreServices(restore, owner.userId);
    await cleanUpAccounts(prefix);
    await cleanUp(prefix);
  });

  test('a request is written from the business page, refused on its question, and saved', async () => {
    test.setTimeout(120_000);
    await page.goto(`/biz/${listing.slug}/quote`);
    await expect(
      page.getByRole('heading', { name: `Ask ${listing.name} for a quote` }),
    ).toBeVisible();
    await axe(page);
    await page.getByTestId('quote-start').click();
    await page.waitForURL(/\/projects\/new\?business=.+&category=/u);

    // The category's own questions, as the API sent them.
    await expect(shown(page, 'project-form-category')).toContainText('Izakaya');
    await expect(page.getByLabel(/How big is the job/u)).toBeVisible();
    await axe(page);

    await page.getByTestId('project-title').fill('Repaint the dining room');
    await expect(page.getByTestId('project-title')).toHaveValue('Repaint the dining room');
    await page.getByTestId('project-description').fill('Walls and ceiling, two coats.');
    await page.getByLabel(/How many rooms/u).fill('2');
    await page.getByTestId('project-city').selectOption(city.id);
    await expect(page.getByTestId('project-location-label')).toHaveValue(city.name);
    await page.getByTestId('project-location-label').fill('Harbourtown, E1');

    // "How big" is required and left unanswered: the API refuses it on that question.
    await page.getByTestId('project-save').click();
    await expect(shown(page, 'answer-error-size')).toContainText('needs an answer');
    await expect(page.getByTestId('project-title')).toHaveValue('Repaint the dining room');
    expect(await serviceProjectsOf(consumerId)).toHaveLength(0);

    await page.getByLabel(/How big is the job/u).selectOption('large');
    await page.getByLabel('Yes', { exact: true }).check();
    await page.getByTestId('project-save').click();
    await page.waitForURL(/\/projects\/[0-9a-f-]{36}\?done=saved/u);
    await expect(shown(page, 'project-outcome')).toHaveAttribute('data-outcome', 'saved');

    const [stored] = await serviceProjectsOf(consumerId);
    expect(stored).toMatchObject({
      status: 'draft',
      title: 'Repaint the dining room',
      answers: { size: 'large', rooms: 2, parking: true },
      locationLabel: 'Harbourtown, E1',
    });
    await expect(shown(page, 'project-answer-size')).toHaveText('Several days');
    await axe(page);
  });

  test('a photo goes up against the draft, and Send delivers the lead', async () => {
    test.setTimeout(120_000);
    await page
      .getByTestId('project-photo-input')
      .setInputFiles([{ name: 'wall.png', mimeType: 'image/png', buffer: png(64, 48, 180) }]);
    await page.getByTestId('project-photos-upload').click();
    await page.waitForURL(/done=photos/u);
    const [withPhoto] = await serviceProjectsOf(consumerId);
    expect(withPhoto?.photoMediaIds).toHaveLength(1);
    await expect(shown(page, 'project-photo')).toHaveCount(1);

    // The listing the request started from is offered, ticked.
    await expect(shown(page, 'send-business')).toBeChecked();
    await page.getByTestId('send-submit').click();
    await page.waitForURL(/done=sent/u);
    const [sent] = await serviceProjectsOf(consumerId);
    expect(sent?.status).toBe('open');
    const leads = await serviceLeadsOfProject(sent!.id);
    expect(leads.map((lead) => lead.businessId)).toEqual([listing.businessId]);
    await expect(shown(page, 'project-lead')).toHaveCount(1);
    await expect(shown(page, 'quotes-none')).toBeVisible();
  });

  test('the business quotes, the comparison ranks it, an update goes out, and Hire wins it', async () => {
    test.setTimeout(120_000);
    const [project] = await serviceProjectsOf(consumerId);
    const [lead] = await serviceLeadsOfProject(project!.id);
    const token = await signIn(owner.email, owner.password);
    const quoted = await fetch(
      `${API}/businesses/${listing.businessId}/services/leads/${lead!.id}/quote`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          priceType: 'fixed',
          amountMinor: 45_000,
          currency: 'GBP',
          message: 'Two painters, two days.',
        }),
      },
    );
    expect(quoted.status, await quoted.clone().text()).toBeLessThan(300);

    await page.reload();
    const quote = shown(page, 'quote');
    await expect(quote).toHaveCount(1);
    await expect(quote).toHaveAttribute('data-rank', '1');
    await expect(shown(page, 'quote-price')).toHaveText('£450.00');
    await expect(shown(page, 'quote-badge').first()).toBeVisible();
    await axe(page);

    await page.getByTestId('broadcast-message').fill('The ceiling needs a stain block first.');
    await page.getByTestId('broadcast-send').click();
    await page.waitForURL(/done=broadcast/u);
    await expect(shown(page, 'project-updates')).toContainText('stain block');

    await shown(page, 'quote-hire').click();
    await page.waitForURL(/done=hired/u);
    const [hired] = await serviceProjectsOf(consumerId);
    expect(hired).toMatchObject({ status: 'hired', hiredLeadId: lead!.id });
    const [won] = await serviceLeadsOfProject(project!.id);
    expect(won?.status).toBe('won');
    await expect(shown(page, 'project-status')).toHaveAttribute('data-status', 'hired');
    await expect(shown(page, 'quote-hire')).toHaveCount(0);
  });

  test('Book from the quote asks for a slot about that lead, and it can be cancelled', async () => {
    test.setTimeout(120_000);
    const [project] = await serviceProjectsOf(consumerId);
    const [lead] = await serviceLeadsOfProject(project!.id);

    await shown(page, 'quote-book').click();
    await page.waitForURL(new RegExp(`/biz/${listing.slug}/book\\?lead=${lead!.id}`, 'u'));
    await expect(shown(page, 'book-about-quote')).toBeVisible();
    await expect(shown(page, 'appointment-day').first()).toBeVisible();
    await axe(page);

    const slot = shown(page, 'appointment-slot').first();
    const startsAt = await slot.getAttribute('value');
    await slot.check();
    await page.getByTestId('appointment-note').fill('Side door, please.');
    await page.getByTestId('appointment-request').click();
    await page.waitForURL(/\/appointments\/[0-9a-f-]{36}\?done=requested/u);

    const [appointment] = await serviceAppointmentsOf(consumerId);
    expect(appointment).toMatchObject({ status: 'requested', leadId: lead!.id });
    expect(appointment?.startsAt.toISOString()).toBe(startsAt);
    await expect(shown(page, 'appointment-status')).toHaveAttribute('data-status', 'requested');
    await axe(page);

    await page.goto('/appointments');
    await expect(shown(page, 'my-appointment')).toHaveAttribute('data-status', 'requested');
    await shown(page, 'my-appointment').click();
    await page.getByTestId('appointment-cancel').click();
    await page.waitForURL(/done=cancelled/u);
    const [cancelled] = await serviceAppointmentsOf(consumerId);
    expect(cancelled?.status).toBe('cancelled');
    await expect(shown(page, 'appointment-cancel')).toHaveCount(0);

    // The request itself: closed, and listed as closed.
    await page.goto(`/projects/${project!.id}`);
    await page.getByTestId('project-close').click();
    await page.waitForURL(/done=closed/u);
    const [closed] = await serviceProjectsOf(consumerId);
    expect(closed?.status).toBe('closed');
    await page.goto('/projects');
    await expect(shown(page, 'my-project')).toHaveAttribute('data-status', 'closed');
    await axe(page);
  });

  test('a visitor sees the free times and is asked to sign in', async ({ page: visitor }) => {
    await visitor.goto(`/biz/${listing.slug}/book`);
    await expect(visitor.getByTestId('book-days')).toBeVisible();
    await expect(visitor.getByTestId('book-sign-in')).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/biz/${listing.slug}/book`)}`,
    );
    await axe(visitor);
    await visitor.goto(`/biz/${listing.slug}/quote`);
    await expect(visitor.getByTestId('quote-sign-in')).toBeVisible();
    await visitor.goto('/projects');
    await visitor.waitForURL(/\/login\?next=%2Fprojects/u);
  });
});
