/**
 * The phone's analytics beacon on a device (P89 · TASK-089b · `ANA-1`; feature
 * map §34 "page views … website clicks … traffic source").
 *
 * A shared link (`?via=share`) opens a listing; the person taps Website, which
 * hands the URL to the browser and sends the app to the background — the
 * phone's page hide, where the queue is flushed. The assertion is the **stored
 * row** in `analytics_events`: the page view with `source: share` and
 * `platform: android`, and the website click — the header set by the named
 * `platform` field, and no account anywhere on the row.
 *
 * What a device proves here that the Jest test cannot: `AppState` really fires
 * on a hand-off to another app, the request really leaves a backgrounded
 * process, and the deep link's query really reaches the screen as `via`.
 */

import { deepStrictEqual, ok } from 'node:assert/strict';

import { by, device, element, waitFor } from 'detox';

import {
  cleanUpBusinesses,
  freshOrganizer,
  recordedEvents,
  seedBusiness,
  STACK_REQUIRED,
  stackIsReady,
  type Organizer,
} from './support/fixtures';

const PREFIX = 'p89beacon';
const TIMEOUT = 60_000;
const FIRST_LAUNCH = 150_000;

async function eventually<T>(read: () => T, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = read();
    if (done(value) || Date.now() > deadline) return value;
    // oxlint-disable-next-line no-await-in-loop -- a poll, by definition.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

describe('TASK-089b on the phone — the analytics beacon (P89)', () => {
  let viewer: Organizer;
  let business: { id: string; slug: string };
  let ready = false;

  beforeAll(async () => {
    ready = (await stackIsReady()) && process.env['CASSANDRA_PASSWORD'] !== undefined;
    if (!ready) return;
    viewer = await freshOrganizer(PREFIX);
    business = await seedBusiness(PREFIX);
  });

  afterAll(async () => {
    if (!ready) return;
    await cleanUpBusinesses(PREFIX);
  });

  it('a listing opened from a shared link counts a view and a website tap', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}\nand CASSANDRA_USERNAME/CASSANDRA_PASSWORD.`);
      return;
    }

    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(FIRST_LAUNCH);
    await element(by.id('login-email')).replaceText(viewer.email);
    await element(by.id('login-password')).replaceText(viewer.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    const since = new Date();
    await device.launchApp({
      newInstance: false,
      url: `jeiger://biz/${business.slug}?via=share`,
    });
    await waitFor(element(by.id('biz-website')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // Hands the URL to the browser: the app goes to the background and flushes.
    // Synchronization off for the hand-off: Detox would otherwise wait for a
    // backgrounded app to go idle, which it never reports.
    await device.disableSynchronization();
    await element(by.id('biz-website')).tap();

    const views = await eventually(
      () => recordedEvents('business.page_view', business.id, since),
      (rows) => rows.length > 0,
    );
    deepStrictEqual(views, [
      { entityId: business.id, properties: { platform: 'android', source: 'share' } },
    ]);
    const clicks = await eventually(
      () => recordedEvents('business.website_click', business.id, since),
      (rows) => rows.length > 0,
    );
    ok(clicks.length === 1, `expected one website click, got ${clicks.length}`);
    deepStrictEqual(clicks[0]?.properties, { platform: 'android' });

    await device.launchApp({ newInstance: false });
    await device.enableSynchronization();
  });
});
