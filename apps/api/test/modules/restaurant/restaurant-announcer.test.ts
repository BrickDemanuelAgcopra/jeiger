/**
 * Every notice the Restaurant Suite sends carries the variables its catalogue
 * entry requires (P81a).
 *
 * This exists because of the defect the P81a review found: three of the seven
 * notices were missing a variable the catalogue declares (`reservationId`,
 * `partyId`, added with the push deep links of q541). `NotificationsService`
 * asserts the variables and throws; `RestaurantAnnouncer.notify` wraps every
 * send in `safely()`, which logs and carries on — correctly, because a notice
 * is best-effort after commit, and disastrously for a caller that is simply
 * wrong. The reminder, every "your reservation changed" and every "you left
 * the line" were never enqueued, and no test noticed, because a `vi.fn()`
 * records the call whether or not the engine would have accepted it.
 *
 * So this file bypasses `safely()` entirely: it calls each announcer method,
 * reads what it handed the engine, and runs the engine's **own**
 * `assertVariables` against the catalogue. A missing variable fails here
 * loudly, where nothing can swallow it.
 */

import { NOTIFICATION_TEMPLATES } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { assertVariables } from '../../../src/modules/notification/notifications.service.js';
import {
  RestaurantAnnouncer,
  type GuestContact,
} from '../../../src/modules/restaurant/restaurant.announcer.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const GUEST = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-06-16T18:00:00Z');

const RESERVATION = {
  id: 'aaaaaaaa-0000-4000-8000-00000000aaaa',
  businessId: BUSINESS,
  userId: GUEST,
  status: 'confirmed' as const,
  source: 'app' as const,
  partySize: 2,
  startsAt: NOW,
  code: 'ABC2D3',
};

const PARTY = {
  id: 'bbbbbbbb-0000-4000-8000-00000000bbbb',
  businessId: BUSINESS,
  userId: null,
  status: 'waiting' as const,
  source: 'kiosk' as const,
  partySize: 2,
};

const CONTACT: GuestContact = { userId: GUEST, phone: '+447700900123', email: null };

function announcer(rbac?: { assignmentsAt: unknown; can: unknown }) {
  const trigger = vi.fn(
    async (_trigger: {
      templateKey: string;
      variables?: Record<string, unknown>;
      idempotencyKey?: string;
    }) => ({ notificationId: 'n', enqueued: 1 }),
  );
  const instance = new RestaurantAnnouncer(
    { publish: vi.fn(async () => ({ id: 'e' })) } as never,
    { trigger } as never,
    { get: async () => 'https://jeiger.test' } as never,
    rbac as never,
  );
  return { instance, trigger };
}

/** What the engine would have demanded of this send. */
function requiredOf(templateKey: string): readonly string[] {
  const definition = NOTIFICATION_TEMPLATES.find((candidate) => candidate.key === templateKey);
  expect(definition, `${templateKey} is not catalogued`).toBeDefined();
  return definition?.variables ?? [];
}

describe('the venue’s own members (TASK-309)', () => {
  const rbac = {
    assignmentsAt: async () => [
      { userId: 'host' },
      { userId: 'host' },
      { userId: GUEST },
      { userId: 'marketing' },
    ],
    can: async (userId: string, permission: string) =>
      permission === 'permission.reservation.manage' && userId !== 'marketing',
  };

  it('hear of a guest’s booking once each, and never of their own', async () => {
    const { instance, trigger } = announcer(rbac);
    const own = { ...RESERVATION, userId: GUEST };
    await instance.staffReservation(own, 'The Old Hall', 'cancelled', 'cancelled');

    const [sent] = trigger.mock.calls[0] ?? [];
    expect(sent).toMatchObject({
      templateKey: 'business.guest_reservation',
      recipients: [{ userId: 'host' }],
      variables: { change: 'Reservation cancelled', businessId: BUSINESS },
    });
    expect(() =>
      assertVariables(
        'business.guest_reservation',
        requiredOf('business.guest_reservation'),
        sent?.variables,
      ),
    ).not.toThrow();
  });

  it('hear of a new party, and nobody is asked when no one works there', async () => {
    const { instance, trigger } = announcer(rbac);
    await instance.staffWaitlist(PARTY, 'The Old Hall');
    expect(trigger.mock.calls[0]?.[0]).toMatchObject({
      templateKey: 'business.guest_waitlist',
      variables: { businessName: 'The Old Hall', partySize: '2', businessId: BUSINESS },
    });

    const empty = announcer({ assignmentsAt: async () => [], can: async () => true });
    await empty.instance.staffWaitlist(PARTY, 'The Old Hall');
    expect(empty.trigger).not.toHaveBeenCalled();
  });
});

describe('every notice satisfies its catalogue entry', () => {
  it.each([
    [
      'business.reservation_confirmed',
      async (a: RestaurantAnnouncer) =>
        a.reservationConfirmed(RESERVATION, 'The Old Hall', CONTACT),
    ],
    [
      'business.reservation_reminder',
      async (a: RestaurantAnnouncer) =>
        a.reservationReminder(RESERVATION, 'The Old Hall', CONTACT, 120),
    ],
    [
      'business.reservation_update',
      async (a: RestaurantAnnouncer) =>
        a.reservationUpdate(RESERVATION, 'The Old Hall', CONTACT, 'It moved.', 'modified'),
    ],
    [
      'business.waitlist_joined',
      async (a: RestaurantAnnouncer) =>
        a.waitlistJoined(PARTY, 'The Old Hall', CONTACT, 1, 10, 'https://jeiger.test/waitlist/x'),
    ],
    [
      'business.waitlist_ready',
      async (a: RestaurantAnnouncer) =>
        a.waitlistReady(PARTY, 'The Old Hall', CONTACT, 'https://jeiger.test/waitlist/x'),
    ],
    [
      'business.table_ready',
      async (a: RestaurantAnnouncer) =>
        a.tableReady(PARTY, 'The Old Hall', CONTACT, 10, 'https://jeiger.test/waitlist/x', NOW),
    ],
    [
      'business.waitlist_update',
      async (a: RestaurantAnnouncer) =>
        a.waitlistUpdate(PARTY, 'The Old Hall', CONTACT, 'You left the line.', 'https://x/y'),
    ],
  ])('%s', async (templateKey, send) => {
    const { instance, trigger } = announcer();
    await send(instance);

    expect(trigger, `${templateKey} was never triggered`).toHaveBeenCalledOnce();
    const [sent] = trigger.mock.calls[0] ?? [];
    expect(sent?.templateKey).toBe(templateKey);
    // The engine's own assertion, unswallowed.
    expect(() =>
      assertVariables(templateKey, requiredOf(templateKey), sent?.variables),
    ).not.toThrow();
    // Every notice is idempotent under a redelivered job or a retried request.
    expect(sent?.idempotencyKey).toBeTruthy();
  });

  it('sends nothing at all to a guest with neither an account nor a number', async () => {
    const { instance, trigger } = announcer();
    await instance.reservationConfirmed({ ...RESERVATION, userId: null }, 'The Old Hall', {
      userId: null,
      phone: null,
      email: null,
    });
    expect(trigger).not.toHaveBeenCalled();
  });

  it('gives a guest with no account no page to sign in to, and no bearer link it was not handed', async () => {
    const { instance } = announcer();
    await expect(instance.reservationUrl({ id: RESERVATION.id, userId: null })).resolves.toBe('');
    await expect(instance.statusUrl({ id: PARTY.id, userId: null }, null)).resolves.toBe('');
    await expect(instance.statusUrl({ id: PARTY.id, userId: GUEST }, null)).resolves.toBe(
      `https://jeiger.test/waitlist/${PARTY.id}`,
    );
    await expect(instance.statusUrl({ id: PARTY.id, userId: null }, 'token')).resolves.toBe(
      'https://jeiger.test/waitlist/status?t=token',
    );
  });
});
