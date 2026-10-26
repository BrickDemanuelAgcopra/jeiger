/**
 * TASK-174 on the phone — `/events/*` opens in the app, with its share QR
 * (`EVT-13`; PRD §12 q1282).
 *
 * The universal link `https://jeiger.com/events/<id>` is launched the way the
 * OS hands it over (`launchApp({ url })`), signed out: the event screen opens
 * on that event, and — `event_share_qr` on — draws the QR of the event's
 * public link with its share and download buttons. The flag row is saved and
 * restored; the event is cleaned up.
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  allowInstantMatch,
  cleanUpEvent,
  enableFlagUntargeted,
  flagRowOf,
  freshOrganizer,
  publishedRsvpEvent,
  restoreFlagRow,
  stackIsReady,
  STACK_REQUIRED,
  type FlagRow,
} from './support/fixtures';

const TIMEOUT = 30_000;
const PREFIX = 'p174qr';

describe('TASK-174 on the phone — an event link opens the app, with its QR', () => {
  let ready = false;
  let eventId = '';
  let flag: FlagRow | undefined;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    flag = await flagRowOf('event_share_qr');
    await enableFlagUntargeted('event_share_qr');
    const organizer = await freshOrganizer(`${PREFIX}-host`);
    await allowInstantMatch(organizer);
    eventId = await publishedRsvpEvent(organizer, `${PREFIX} picnic`);
  });

  afterAll(async () => {
    if (!ready) return;
    if (eventId !== '') await cleanUpEvent(eventId);
    if (flag !== undefined) await restoreFlagRow('event_share_qr', flag);
  });

  it('opens https://jeiger.com/events/<id> on the event, with the share QR', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.launchApp({
      delete: true,
      newInstance: true,
      url: `https://jeiger.com/events/${eventId}`,
    });
    await waitFor(element(by.id('event-summary')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.text(`${PREFIX} picnic`))).toBeVisible();
    await waitFor(element(by.id('event-share-qr-code')))
      .toBeVisible()
      .whileElement(by.id('event-screen'))
      .scroll(300, 'down');
    await detoxExpect(element(by.id('event-share-link'))).toExist();
    await detoxExpect(element(by.id('event-share-qr-png'))).toExist();
  });
});
