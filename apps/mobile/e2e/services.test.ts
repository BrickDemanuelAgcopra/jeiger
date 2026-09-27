/**
 * Request a Quote and appointments on the phone (TASK-094f · `SVC-1`).
 *
 * What a device proves, each step asserted **in the row the API stored**:
 * from a listing whose `raq` attribute draws **Request Quote** (q530), a new
 * request is written against the category's **own** questions and saved as a
 * draft whose answers are converted (`{size: 'large', rooms: 2}`) and whose
 * place is the chosen city; a photo taken with the camera is uploaded as the
 * project's own `service_project` media and the draft names it; Send delivers
 * one lead to the business it started from. The business quotes through its
 * own route; the request opened by the path its email carries
 * (`jeiger://projects/:id`) ranks the quote, and Hire makes the project
 * `hired` and the lead `won`. Book from the quote asks for one of the
 * business's slots about that lead, the appointment screen cancels it only
 * after asking, the link the appointment email carries opens it, and the
 * request is closed.
 *
 * What it cannot: `slot_refused` (two phones racing one slot — the screen's
 * re-read is `test/p94f-services.test.tsx`'s), the suggestion's model path (no
 * prompt is written locally, so the taxonomy answers), the `booking_url` mode
 * (a browser hand-off) and iOS.
 */

import { strict as assert } from 'node:assert';
import { by, device, element, waitFor } from 'detox';

import {
  closeServiceBusiness,
  freshOrganizer,
  grantAndroidPermissions,
  openServiceBusiness,
  quoteLead,
  serviceAppointmentRow,
  serviceLeadRows,
  serviceProjectRow,
  stackIsReady,
  STACK_REQUIRED,
  type Organizer,
  type ServiceBusiness,
} from './support/fixtures';

const TIMEOUT = 30_000;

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
];

/** Poll a stored row until it says what the screen said, or give up with what it did say. */
async function eventually<T>(read: () => Promise<T>, ok: (value: T) => boolean): Promise<T> {
  const until = Date.now() + TIMEOUT;
  let value = await read();
  while (!ok(value) && Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop -- a poll, one read at a time.
    await new Promise((resolve) => setTimeout(resolve, 500));
    // oxlint-disable-next-line no-await-in-loop -- see above.
    value = await read();
  }
  return value;
}

/**
 * Scroll a list until the element is on screen, then tap it. By default the
 * screen's only ScrollView; `list` names one when a screen can be stacked on
 * another (a deep link pushes a second request screen over the first).
 */
async function scrollToAndTap(testID: string, list?: string): Promise<void> {
  await waitFor(element(by.id(testID)))
    .toBeVisible()
    .whileElement(list === undefined ? by.type('android.widget.ScrollView') : by.id(list))
    .scroll(300, 'down');
  await element(by.id(testID)).tap();
}

/**
 * Open a link the way a notification does, on a fresh launch, so the stack
 * holds the one screen it names (the session survives in the keychain).
 */
async function openFresh(url: string): Promise<void> {
  await device.launchApp({ newInstance: true, url });
}

describe('TASK-094f on the phone — Request a Quote and appointments (P94f)', () => {
  let me: Organizer;
  let business: ServiceBusiness | undefined;
  let projectId = '';
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    business = await openServiceBusiness('p94fsvc', QUESTIONS);
    me = await freshOrganizer('p94fsvc-me');

    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    if (device.getPlatform() === 'android') {
      // The camera's permission sheet pauses the activity; answer it before launch.
      await device.terminateApp();
      grantAndroidPermissions(device.id, [
        'android.permission.CAMERA',
        'android.permission.POST_NOTIFICATIONS',
      ]);
      await device.launchApp({ newInstance: true });
    }
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(me.email);
    await element(by.id('login-password')).replaceText(me.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  afterAll(async () => {
    if (business !== undefined) await closeServiceBusiness(business, [me.userId]);
  });

  it('writes a request from the listing, photographs it, and sends it to that business', async () => {
    if (!ready || business === undefined) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.openURL({ url: `jeiger://biz/${business.slug}` });
    await waitFor(element(by.id('biz-request-quote')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('biz-request-quote')).tap();
    await waitFor(element(by.id('quote-start')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('quote-start')).tap();

    // The listing's primary category is preselected: the form, its own questions.
    await waitFor(element(by.id('project-form')))
      .toExist()
      .withTimeout(TIMEOUT);
    await element(by.id('project-title')).replaceText('Paint the hall');
    await element(by.id('project-description')).replaceText('Two coats of white, ceiling too.');
    await scrollToAndTap('question-size-large');
    await element(by.id('question-rooms')).replaceText('2');
    await scrollToAndTap('project-city');
    // The sheet lists every supported city; scroll its own list, not the form behind it.
    await waitFor(element(by.text(business.cityName)))
      .toBeVisible()
      .whileElement(by.id('project-city-list'))
      .scroll(200, 'down');
    await element(by.text(business.cityName)).tap();
    // Its list is a ScrollView too: scroll the form only once the sheet has gone.
    await waitFor(element(by.id('project-city-list')))
      .not.toBeVisible()
      .withTimeout(TIMEOUT);
    await scrollToAndTap('project-save');

    await waitFor(element(by.id('project-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('project-outcome')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    const saved = await serviceProjectRow(me.userId);
    assert.deepEqual(
      { status: saved?.status, answers: saved?.answers, label: saved?.locationLabel },
      { status: 'draft', answers: { size: 'large', rooms: 2 }, label: business.cityName },
    );
    projectId = saved?.id ?? '';

    // A photo of the job, from the camera, as the project's own upload.
    await scrollToAndTap('project-photo-open');
    await waitFor(element(by.id('project-camera')))
      .toExist()
      .withTimeout(TIMEOUT);
    await scrollToAndTap('project-photo-capture');
    // The preview replaces the camera once the picture is taken.
    await waitFor(element(by.id('project-photo-attach')))
      .toExist()
      .withTimeout(TIMEOUT);
    await scrollToAndTap('project-photo-attach');
    await waitFor(element(by.id('project-photo')))
      .toExist()
      .withTimeout(TIMEOUT);
    const photographed = await eventually(
      () => serviceProjectRow(me.userId),
      (row) => row?.photoCount === 1,
    );
    assert.equal(photographed?.photoCount, 1);

    // Send: the business it started from is offered and ticked.
    await waitFor(element(by.id('send-business')))
      .toBeVisible()
      .whileElement(by.type('android.widget.ScrollView'))
      .scroll(300, 'down');
    await scrollToAndTap('send-submit');
    const sent = await eventually(
      () => serviceProjectRow(me.userId),
      (row) => row?.status === 'open',
    );
    assert.equal(sent?.status, 'open');
    const leads = await serviceLeadRows(projectId);
    assert.deepEqual(
      leads.map((lead) => ({ businessId: lead.businessId, status: lead.status })),
      [{ businessId: business.businessId, status: 'new' }],
    );
  });

  it('compares the quote, hires it, books from it, cancels after asking, and closes', async () => {
    if (!ready || business === undefined) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    // Depends on the first case: fail here rather than skip, so it cannot read green.
    assert.notEqual(projectId, '', 'the first case writes and sends the request');
    const [lead] = await serviceLeadRows(projectId);
    assert.ok(lead !== undefined, 'the first case sends one lead');
    await quoteLead(business, lead.id, 45_000);

    // The path `business.quote_received` carries.
    await openFresh(`jeiger://projects/${projectId}`);
    await waitFor(element(by.id('project-details')))
      .toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('quote-1')))
      .toBeVisible()
      .whileElement(by.id('project-scroll'))
      .scroll(300, 'down');
    await scrollToAndTap('quote-hire', 'project-scroll');
    const hired = await eventually(
      () => serviceProjectRow(me.userId),
      (row) => row?.status === 'hired',
    );
    assert.deepEqual(
      { status: hired?.status, hired: hired?.hiredLeadId },
      {
        status: 'hired',
        hired: lead.id,
      },
    );
    assert.equal((await serviceLeadRows(projectId))[0]?.status, 'won');

    // Book from the quote: one of the business's slots, about that lead.
    await scrollToAndTap('quote-book', 'project-scroll');
    await waitFor(element(by.id('appointment-slot-0-0')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('appointment-slot-0-0')).tap();
    await scrollToAndTap('appointment-request', 'book-scroll');
    await waitFor(element(by.id('appointment-outcome')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    const requested = await serviceAppointmentRow(me.userId);
    assert.deepEqual(
      { status: requested?.status, lead: requested?.leadId },
      { status: 'requested', lead: lead.id },
    );

    // Cancel asks first: nothing is written until the confirmation.
    await element(by.id('appointment-cancel')).tap();
    assert.equal((await serviceAppointmentRow(me.userId))?.status, 'requested');
    await element(by.id('appointment-cancel-confirm')).tap();
    const cancelled = await eventually(
      () => serviceAppointmentRow(me.userId),
      (row) => row?.status === 'cancelled',
    );
    assert.equal(cancelled?.status, 'cancelled');

    // The path `business.appointment_update` carries opens the same appointment.
    await openFresh(`jeiger://appointments/${requested?.id ?? ''}`);
    await waitFor(element(by.text('Cancelled')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // And the request is closed.
    await openFresh(`jeiger://projects/${projectId}`);
    await waitFor(element(by.id('project-details')))
      .toExist()
      .withTimeout(TIMEOUT);
    await scrollToAndTap('project-close', 'project-scroll');
    const closed = await eventually(
      () => serviceProjectRow(me.userId),
      (row) => row?.status === 'closed',
    );
    assert.equal(closed?.status, 'closed');
  });
});
