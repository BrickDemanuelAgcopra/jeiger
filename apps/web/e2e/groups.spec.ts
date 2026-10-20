/**
 * Group pages as a visitor sees them (P51 · `GRP-1`, `GRP-2`, feature map §10
 * "Public vs private groups (hide member list/descriptions/locations/
 * discussions/albums)").
 *
 * The claim under test is **privacy-aware rendering**: a private group that
 * keeps its member list, description and discussions to members shows a
 * stranger that it does — a notice, a withheld member count — and never an
 * empty list that reads as "nobody is here". A public group shows the same
 * sections in full. Both are unauthenticated visits, because the privacy rule
 * is about strangers.
 *
 * The join → discussion flow is the business spec's acceptance criterion
 * (`apps/business/e2e/groups-flow.spec.ts`), which drives this app too.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp } from './support/api';
import {
  DATABASE_REQUIRED,
  cleanUpGroups,
  databaseIsLocal,
  deleteEvents,
  plantGroupEvent,
  seedGroup,
} from './support/fixtures';

const PREFIX = 'p51web';

let ready = false;
const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PRIVATE_SLUG = `${PREFIX}-private-${unique}`;
const PUBLIC_SLUG = `${PREFIX}-public-${unique}`;
const CALENDAR_SLUG = `${PREFIX}-calendar-${unique}`;
const planted: string[] = [];

test.beforeAll(async () => {
  if (!(await apiIsUp()) || !(await databaseIsLocal())) return;
  await cleanUpGroups(PREFIX);
  await seedGroup({
    name: `P51 Quiet Readers ${unique}`,
    slug: PRIVATE_SLUG,
    visibility: 'private',
    hidden: ['member_list', 'descriptions', 'discussions'],
  });
  await seedGroup({ name: `P51 Open Walkers ${unique}`, slug: PUBLIC_SLUG, visibility: 'public' });
  // TASK-117j · a third group, so the public group's empty calendar stays empty.
  const calendar = await seedGroup({
    name: `P51 Calendar Club ${unique}`,
    slug: CALENDAR_SLUG,
    visibility: 'public',
  });
  planted.push(
    await plantGroupEvent({
      groupId: calendar.id,
      title: `P51 card meetup ${unique}`,
      type: 'meetup',
      status: 'published',
      format: 'in_person',
      isPaid: true,
    }),
    await plantGroupEvent({
      groupId: calendar.id,
      title: `P51 card standard ${unique}`,
      type: 'standard',
      status: 'cancelled',
      format: 'online',
      isPaid: false,
    }),
  );
  ready = true;
});

test.afterAll(async () => {
  await deleteEvents(planted);
  if (ready) await cleanUpGroups(PREFIX);
});

test.describe('group pages for a visitor', () => {
  test.beforeEach(() => {
    test.skip(!ready, `${API_REQUIRED}\n${DATABASE_REQUIRED}`);
  });

  test('a private group says what it keeps to members instead of showing empty sections', async ({
    page,
  }) => {
    await page.goto(`/groups/${PRIVATE_SLUG}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Quiet Readers');
    await expect(page.getByText('Private group')).toBeVisible();
    // Withheld, not zero.
    await expect(page.getByText('Members are private')).toBeVisible();
    await expect(page.getByText(/No members yet/u)).toHaveCount(0);
    await expect(
      page.getByText('The organizers keep this group’s description to members.'),
    ).toBeVisible();
    await expect(page.getByText('A group for the P51 privacy spec.')).toHaveCount(0);
    // Joining needs an account, and the page says so rather than offering a dead form.
    await expect(page.getByRole('link', { name: 'Sign in to join' })).toBeVisible();

    await page.getByRole('link', { name: 'Members' }).click();
    await expect(page).toHaveURL(new RegExp(`/groups/${PRIVATE_SLUG}/members$`, 'u'));
    await expect(
      page.getByText('The organizers keep this group’s member list to members.'),
    ).toBeVisible();
    // No directory heading, and so no list pretending to be one.
    await expect(page.getByRole('heading', { level: 2, name: /member/iu })).toHaveCount(0);

    await page.goto(`/groups/${PRIVATE_SLUG}/discussions`);
    await expect(
      page.getByText('The organizers keep this group’s discussions to members.'),
    ).toBeVisible();
    await expect(page.getByRole('form', { name: 'Start a discussion' })).toHaveCount(0);
  });

  test('a public group shows its sections, and a visitor cannot post', async ({ page }) => {
    await page.goto(`/groups/${PUBLIC_SLUG}`);
    await expect(page.getByText('Public group')).toBeVisible();
    await expect(page.getByText('3 members')).toBeVisible();
    await expect(page.getByText('A group for the P51 privacy spec.')).toBeVisible();

    // The directory needs an account whatever the group's privacy; a visitor is asked to sign in.
    await page.goto(`/groups/${PUBLIC_SLUG}/members`);
    await expect(
      page.getByRole('link', { name: 'Sign in to see who belongs to this group.' }),
    ).toBeVisible();

    await page.goto(`/groups/${PUBLIC_SLUG}/discussions`);
    await expect(page.getByText('No discussions yet.')).toBeVisible();
    await expect(page.getByText('Sign in and join the group to take part.')).toBeVisible();
    await expect(page.getByRole('form', { name: 'Start a discussion' })).toHaveCount(0);

    await page.goto(`/groups/${PUBLIC_SLUG}/events`);
    await expect(page.getByText('No upcoming events.')).toBeVisible();
  });

  test('the events tab draws each event as the kit’s card, with what the summary carries (TASK-117j)', async ({
    page,
  }) => {
    await page.goto(`/groups/${CALENDAR_SLUG}/events`);
    const list = page.getByTestId('group-events');
    const meetup = list.getByRole('listitem').filter({ hasText: `P51 card meetup ${unique}` });
    const standard = list.getByRole('listitem').filter({ hasText: `P51 card standard ${unique}` });
    await expect(meetup.locator('[data-slot="event-card"]')).toBeVisible();
    await expect(meetup.getByText('Meetup Event', { exact: true })).toBeVisible();
    await expect(meetup.getByText('In person', { exact: true })).toBeVisible();
    await expect(meetup.getByText('Paid', { exact: true })).toBeVisible();
    await expect(standard.getByText('Cancelled', { exact: true })).toBeVisible();
    await expect(standard.getByText('Online', { exact: true })).toBeVisible();
    await expect(standard.getByText('Paid', { exact: true })).toHaveCount(0);
    // The title is the card's one link, and it opens the event page.
    await expect(meetup.getByRole('link', { name: `P51 card meetup ${unique}` })).toHaveAttribute(
      'href',
      new RegExp(`^/events/${planted[0]}$`, 'u'),
    );

    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .disableRules(['color-contrast'])
      .analyze();
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });

  test('a group that is not approved, or does not exist, is the same not-found page', async ({
    page,
  }) => {
    // Asserted on the page rather than the status: a streamed App Router render has
    // sent its 200 before `notFound()` runs, which is true of every route here (`/biz` too).
    await page.goto(`/groups/${PREFIX}-nope-${unique}`);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  });

  for (const [path, name] of [
    ['', 'about'],
    ['/members', 'members'],
    ['/discussions', 'discussions'],
  ] as const) {
    test(`the private group's ${name} tab has no axe violations`, async ({ page }) => {
      await page.goto(`/groups/${PRIVATE_SLUG}${path}`, { waitUntil: 'networkidle' });
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .disableRules(['color-contrast'])
        .analyze();
      expect(violations.map((violation) => violation.id)).toEqual([]);
    });
  }
});
