/**
 * The restaurant's own configuration and its kiosks (P81 · `RST-1`): settings
 * bounded by the platform's rules, shifts and seating areas, booking links, the
 * kiosk's device token and what it may do — plus the partner abstraction, the
 * timers' keys and the Super Admin's explained view.
 */

import { bookingLinkPath } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { KioskGuard } from '../../../src/modules/restaurant/kiosk/kiosk.guard.js';
import { claimKey, reminderKey } from '../../../src/modules/restaurant/restaurant.jobs.js';
import { RestaurantTimers } from '../../../src/modules/restaurant/restaurant-timers.service.js';
import { jobIdFor } from '../../../src/infra/queue/job-options.js';
import {
  BUSINESS,
  DINNER,
  HOST,
  MAIN_AREA,
  NOW,
  PATIO_AREA,
  at,
  harness,
} from './support/restaurant-suite-harness.js';

const SETTINGS = {
  accepting: true,
  waitlistOpen: true,
  intervalMinutes: null,
  minParty: 1,
  maxParty: 8,
  durations: [
    { maxParty: 2, minutes: 90 },
    { maxParty: 8, minutes: 120 },
  ],
  minNoticeMinutes: null,
  maxDaysAhead: null,
  policy: {
    freeCancelMinutes: 0,
    lateCancelFeeMinorPerPerson: 0,
    noShowFeeMinorPerPerson: 0,
    currency: null,
    cardRequired: 'never' as const,
    cardRequiredFromParty: null,
  },
};

describe('a restaurant’s settings', () => {
  it('saves what the platform’s rules allow', async () => {
    const h = harness({ noSettings: true });
    const saved = await h.settings.put(BUSINESS, SETTINGS, HOST);
    expect(saved).toMatchObject({ businessId: BUSINESS, accepting: true, maxParty: 8 });
    expect(await h.settings.get(BUSINESS)).toMatchObject({ accepting: true });
  });

  it('refuses a party size or a window past the platform’s, naming the field', async () => {
    const h = harness();
    await expect(
      h.settings.put(
        BUSINESS,
        {
          ...SETTINGS,
          maxParty: 20,
          durations: [
            { maxParty: 2, minutes: 90 },
            { maxParty: 20, minutes: 150 },
          ],
        },
        HOST,
      ),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'maxParty', limit: 12 } });
    await expect(
      h.settings.put(BUSINESS, { ...SETTINGS, maxDaysAhead: 200 }, HOST),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'maxDaysAhead', limit: 60 } });
  });

  it('refuses a duration list that does not reach the largest party', async () => {
    const h = harness();
    await expect(
      h.settings.put(BUSINESS, { ...SETTINGS, durations: [{ maxParty: 2, minutes: 90 }] }, HOST),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'durations' } });
  });

  it('refuses to open with no seating area to book', async () => {
    const h = harness();
    for (const area of h.store.areas.values()) area.active = false;
    await expect(h.settings.put(BUSINESS, SETTINGS, HOST)).rejects.toMatchObject({
      reason: 'invalid',
      details: { field: 'areas' },
    });
    // The waitlist needs no seating: a line is people, not tables.
    await expect(
      h.settings.put(BUSINESS, { ...SETTINGS, accepting: false }, HOST),
    ).resolves.toMatchObject({ accepting: false, waitlistOpen: true });
  });

  it('refuses to open without a time zone, and always lets a restaurant stop', async () => {
    const h = harness({ timezone: null });
    await expect(h.settings.put(BUSINESS, SETTINGS, HOST)).rejects.toMatchObject({
      reason: 'no_timezone',
    });

    const open = harness();
    const paused = await open.settings.pause(BUSINESS, HOST);
    expect(paused).toMatchObject({ accepting: false, waitlistOpen: false });
  });

  it('answers a business that never saved settings with the default that takes nothing', async () => {
    const h = harness({ noSettings: true });
    expect(await h.settings.get(BUSINESS)).toMatchObject({
      accepting: false,
      waitlistOpen: false,
      updatedAt: null,
    });
  });
});

describe('shifts and seating areas', () => {
  it('replaces the shifts, deleting one left out', async () => {
    const h = harness();
    const shifts = await h.settings.putShifts(BUSINESS, {
      shifts: [
        {
          name: 'Lunch',
          windows: { '2': [{ opens: '12:00', closes: '15:00' }] },
          intervalMinutes: 30,
          maxParty: 4,
          active: true,
        },
        { name: 'Dinner', windows: DINNER, intervalMinutes: null, maxParty: null, active: true },
      ],
    });
    expect(shifts.map((shift) => shift.name)).toEqual(['Lunch', 'Dinner']);
    expect(h.store.locks).toContain(`venue:${BUSINESS}`);

    const fewer = await h.settings.putShifts(BUSINESS, {
      shifts: [
        {
          id: shifts[1]?.id,
          name: 'Dinner',
          windows: DINNER,
          intervalMinutes: null,
          maxParty: null,
          active: true,
        },
      ],
    });
    expect(fewer).toHaveLength(1);
  });

  it('retires an area left out rather than deleting it — a booking still names it', async () => {
    const h = harness();
    const areas = await h.settings.putAreas(BUSINESS, {
      areas: [
        {
          id: MAIN_AREA,
          name: 'Dining room',
          covers: 12,
          minParty: 1,
          maxParty: null,
          sortOrder: 0,
          active: true,
        },
      ],
    });
    expect(areas.find((area) => area.id === MAIN_AREA)).toMatchObject({ covers: 12, active: true });
    expect(areas.find((area) => area.id === PATIO_AREA)).toMatchObject({ active: false });
  });
});

describe('the rules a restaurant is bound by', () => {
  it('answers the platform figures its console explains, for its own region', () => {
    /*
     * P81b: the console explains these beside the settings it edits, and the
     * book asks `noShowGraceMinutes` to decide whether "No-show" may be
     * offered yet. Read per business rather than copied into the dashboard
     * because `reservation.booking_rules` is region-scoped — a copy would be
     * right in one country and wrong in the rest.
     */
    const h = harness();
    return expect(h.settings.rules(BUSINESS)).resolves.toEqual({
      bookingRules: {
        minNoticeMinutes: 30,
        maxDaysAhead: 60,
        maxLiveHoldsPerUser: 2,
        maxUpcomingPerUser: 3,
      },
      holdMinutes: 5,
      intervalMinutes: 15,
      maxPartySize: 12,
      reminderOffsetsMinutes: [1440, 120],
      noShowGraceMinutes: 15,
      waitlist: { maxParties: 3, claimWindowMinutes: 10, statusLinkHours: 12 },
    });
  });

  it('reads them for the listing’s own country, not the platform default', async () => {
    // A restaurant in a region whose `reservation.booking_rules` row is
    // narrower sees the narrower numbers, and its console explains those. The
    // fake resolves per scope the way `ConfigStore` does.
    const h = harness({
      config: {
        'reservation.booking_rules': {
          minNoticeMinutes: 120,
          maxDaysAhead: 30,
          maxLiveHoldsPerUser: 1,
          maxUpcomingPerUser: 4,
        },
      },
    });
    const rules = await h.settings.rules(BUSINESS);
    expect(rules.bookingRules).toEqual({
      minNoticeMinutes: 120,
      maxDaysAhead: 30,
      maxLiveHoldsPerUser: 1,
      maxUpcomingPerUser: 4,
    });
  });
});

describe('booking links', () => {
  it('mints a ten-character code, resolves it publicly and stops when switched off', async () => {
    const h = harness();
    const link = await h.settings.createLink(
      BUSINESS,
      { label: 'Google listing', source: 'google' },
      HOST,
    );
    expect(link).toMatchObject({
      label: 'Google listing',
      source: 'google',
      active: true,
      reservations: 0,
    });
    expect(link.code).toMatch(/^[A-Za-z0-9]{10}$/u);

    await expect(h.settings.linkTarget(link.code)).resolves.toEqual({
      businessId: BUSINESS,
      businessName: 'The Old Hall',
      label: 'Google listing',
      code: link.code,
    });

    await h.settings.setLinkActive(BUSINESS, link.id, false);
    await expect(h.settings.linkTarget(link.code)).rejects.toMatchObject({
      reason: 'link_inactive',
    });
    await expect(h.settings.linkTarget('AAAAAAAAAA')).rejects.toMatchObject({
      reason: 'link_inactive',
    });
    await expect(h.settings.setLinkActive(BUSINESS, MAIN_AREA, true)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('carries the URL to post, on the origin its guests are texted', async () => {
    /*
     * P81b: the dashboard shows this to be copied into a website or a map
     * listing. It is built here rather than in `apps/business` because the
     * consumer origin is already `notification.web_base_url` — the row
     * `RestaurantAnnouncer` links every reservation SMS from — and a
     * `NEXT_PUBLIC_*` twin over there would send the copied link and the
     * texted link to different places the first time a deployment moved.
     */
    const h = harness();
    const link = await h.settings.createLink(BUSINESS, { label: 'Site', source: 'website' }, HOST);
    expect(link.url).toBe(`https://jeiger.test${bookingLinkPath(link.code)}`);

    const [listed] = await h.settings.links(BUSINESS);
    expect(listed?.url).toBe(link.url);
  });

  it('hides a link whose listing is no longer published', async () => {
    const h = harness({ published: false });
    const link = await h.settings.createLink(BUSINESS, { label: 'Site', source: 'website' }, HOST);
    await expect(h.settings.linkTarget(link.code)).rejects.toMatchObject({
      reason: 'link_inactive',
    });
  });
});

describe('kiosks', () => {
  it('shows the device token once, then answers only to it', async () => {
    const h = harness();
    const created = await h.kiosks.create(BUSINESS, { name: 'Front desk', locale: 'en-GB' }, HOST);

    expect(created.kiosk).toMatchObject({ name: 'Front desk', locale: 'en-GB', active: true });
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    // The token is never stored, only its hash — a listing cannot hand it back.
    expect(JSON.stringify(await h.kiosks.list(BUSINESS))).not.toContain(created.token);

    await expect(h.kiosks.authenticate(created.token, NOW)).resolves.toMatchObject({
      id: created.kiosk.id,
    });
    expect(h.store.kiosks.get(created.kiosk.id)?.lastSeenAt).toEqual(NOW);
    await expect(h.kiosks.authenticate('nope')).resolves.toBeNull();
    await expect(h.kiosks.authenticate(undefined)).resolves.toBeNull();
  });

  it('stops answering a revoked kiosk', async () => {
    const h = harness();
    const created = await h.kiosks.create(BUSINESS, { name: 'Front desk' }, HOST);
    await h.kiosks.revoke(BUSINESS, created.kiosk.id, NOW);

    await expect(h.kiosks.authenticate(created.token)).resolves.toBeNull();
    await expect(h.kiosks.revoke(BUSINESS, created.kiosk.id, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('opens a session, joins the waitlist and checks a booking in', async () => {
    const h = harness();
    const { kiosk } = await h.kiosks.create(BUSINESS, { name: 'Front desk' }, HOST);
    const row = h.store.kiosks.get(kiosk.id) as never;

    await expect(h.kiosks.session(row, {})).resolves.toMatchObject({
      businessName: 'The Old Hall',
      locale: 'en',
      waitlist: { open: true, partiesWaiting: 0 },
    });

    const joined = await h.kiosks.joinWaitlist(
      row,
      { partySize: 2, guestName: 'Walk-in', phone: '+447700900123', note: 'By the window' },
      {},
    );
    expect(joined).toMatchObject({ position: 1, quotedSource: 'heuristic', smsUpdates: true });
    // The screen shows a place in line; the link goes by SMS.
    expect(h.sent()[0]?.key).toBe('business.waitlist_joined');

    const held = await h.reservations.hold(
      { userId: HOST, flags: {} },
      BUSINESS,
      {
        startsAt: at('19:00').toISOString(),
        partySize: 2,
        areaId: null,
        guaranteeArea: false,
        linkCode: null,
      },
      NOW,
    );
    const confirmed = await h.reservations.confirm(
      { userId: HOST, flags: {} },
      held.id,
      {
        guestName: 'Ada',
        phone: '+447700900999',
        email: null,
        specialRequests: null,
        paymentMethodId: null,
      },
      NOW,
    );
    await expect(
      h.kiosks.checkIn(row, { code: confirmed.code }, {}, at('18:30')),
    ).resolves.toMatchObject({
      status: 'arrived',
      partySize: 2,
    });
  });

  it('re-asks the plan at every request — a tablet outlives a plan', async () => {
    const h = harness({ allows: { kiosk: false } });
    const { kiosk } = await h.kiosks.create(BUSINESS, { name: 'Front desk' }, HOST);
    const row = h.store.kiosks.get(kiosk.id) as never;
    await expect(h.kiosks.session(row, {})).rejects.toMatchObject({ reason: 'not_eligible' });

    const off = harness({ flagOn: false });
    const other = await off.kiosks.create(BUSINESS, { name: 'Front desk' }, HOST);
    await expect(
      off.kiosks.session(off.store.kiosks.get(other.kiosk.id) as never, {}),
    ).rejects.toMatchObject({ reason: 'disabled' });
  });

  it('refuses a request with no device token at all', async () => {
    const kiosks = { authenticate: vi.fn(async () => null) };
    const guard = new KioskGuard(kiosks as never);
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ headers: {} }) }),
    } as never;
    await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 401 });
  });

  it('puts the authenticated kiosk on the request', async () => {
    const kiosk = { id: 'kiosk-1' };
    const guard = new KioskGuard({ authenticate: vi.fn(async () => kiosk) } as never);
    const request: Record<string, unknown> = { headers: { 'x-jeiger-kiosk-token': 'token' } };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as never;
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request['kiosk']).toBe(kiosk);
  });
});

describe('the partner abstraction', () => {
  it('tells only a partner an administrator switched on', async () => {
    const h = harness();
    const heard: string[] = [];
    h.partners.register({
      key: 'reserve_with_google',
      onReservationChanged: async (change) => {
        heard.push(change.change);
      },
    });

    const row = {
      id: 'r1',
      businessId: BUSINESS,
      status: 'confirmed' as const,
      source: 'app' as const,
      partnerKey: null,
      partnerRef: null,
      startsAt: at('19:00'),
      partySize: 2,
    };
    await h.partners.changed(row, 'confirmed');
    expect(heard).toEqual([]);
    await expect(h.partners.isEnabled('reserve_with_google')).resolves.toBe(false);

    h.config['reservation.partner_providers'] = ['reserve_with_google'];
    await h.partners.changed(row, 'cancelled');
    expect(heard).toEqual(['cancelled']);
    await expect(h.partners.isEnabled('reserve_with_google')).resolves.toBe(true);
    await expect(h.partners.isEnabled('never_registered')).resolves.toBe(false);
  });

  it('keeps a booking when a partner throws, and refuses a second adapter on one key', async () => {
    const h = harness({ config: { 'reservation.partner_providers': ['flaky'] } });
    h.partners.register({
      key: 'flaky',
      onReservationChanged: async () => {
        throw new Error('partner down');
      },
    });
    await expect(
      h.partners.changed(
        {
          id: 'r1',
          businessId: BUSINESS,
          status: 'confirmed',
          source: 'partner',
          partnerKey: 'flaky',
          partnerRef: 'ext-1',
          startsAt: at('19:00'),
          partySize: 2,
        },
        'confirmed',
      ),
    ).resolves.toBeUndefined();

    expect(() =>
      h.partners.register({ key: 'flaky', onReservationChanged: async () => undefined }),
    ).toThrow(/already registered/u);
  });

  it('refuses a booking from a partner nobody enabled', async () => {
    const h = harness();
    await expect(
      h.reservations.bookFromPartner('reserve_with_google', 'ext-1', BUSINESS, {}, NOW),
    ).rejects.toMatchObject({ reason: 'disabled' });
  });

  it('takes a booking from an enabled partner against the same inventory', async () => {
    const h = harness({ config: { 'reservation.partner_providers': ['reserve_with_google'] } });
    h.partners.register({
      key: 'reserve_with_google',
      onReservationChanged: async () => undefined,
    });

    const booked = await h.reservations.bookFromPartner(
      'reserve_with_google',
      'ext-1',
      BUSINESS,
      {
        startsAt: at('19:00').toISOString(),
        partySize: 2,
        areaId: null,
        guaranteeArea: false,
        guestName: 'Partner guest',
        phone: '+447700900321',
        email: null,
        specialRequests: null,
      },
      NOW,
    );
    expect(booked).toMatchObject({
      source: 'partner',
      partnerKey: 'reserve_with_google',
      status: 'confirmed',
    });
    expect(h.store.reservations.get(booked.id)?.partnerRef).toBe('ext-1');
  });
});

/** A queue that records what was added and removed, for the timer tests. */
function recordingQueue() {
  const added: { name: string; data: unknown; options: Record<string, unknown> }[] = [];
  const removed: string[] = [];
  return {
    added,
    removed,
    service: {
      add: async (
        _queue: string,
        name: string,
        data: unknown,
        options: Record<string, unknown>,
      ) => {
        added.push({ name, data, options });
        return {};
      },
      queueFor: () => ({
        remove: async (id: string) => {
          removed.push(id);
        },
      }),
    },
  };
}

/** The only config a timer reads: the reminder offsets. */
function offsetConfig(offsets: number[]) {
  return { get: async () => offsets };
}

describe('the timers’ keys', () => {
  it('schedules one reminder per offset still ahead, and removes them by the same key', async () => {
    const q = recordingQueue();
    const timers = new RestaurantTimers(
      q.service as never,
      offsetConfig([1440, 120, 10_080]) as never,
    );
    const reservation = { id: 'r1', startsAt: at('19:00') };

    // 10 080 minutes (a week) is already past at `NOW`.
    await expect(timers.scheduleReminders(reservation, NOW)).resolves.toBe(2);
    expect(q.added.map((job) => job.options['idempotencyKey'])).toEqual([
      reminderKey({
        reservationId: 'r1',
        startsAt: at('19:00').toISOString(),
        offsetMinutes: 1440,
      }),
      reminderKey({ reservationId: 'r1', startsAt: at('19:00').toISOString(), offsetMinutes: 120 }),
    ]);

    await timers.cancelReminders(reservation);
    expect(q.removed).toContain(
      jobIdFor(
        reminderKey({
          reservationId: 'r1',
          startsAt: at('19:00').toISOString(),
          offsetMinutes: 120,
        }),
      ),
    );
  });

  it('carries the instant a claim window was opened by', async () => {
    const q = recordingQueue();
    const timers = new RestaurantTimers(q.service as never, offsetConfig([]) as never);
    const party = { id: 'p1', notifiedAt: NOW };

    await timers.scheduleClaimExpiry(party, 10, NOW);
    expect(q.added[0]).toMatchObject({
      name: 'waitlist-claim-expiry',
      data: { partyId: 'p1', notifiedAt: NOW.toISOString() },
      options: {
        delay: 600_000,
        idempotencyKey: claimKey({ partyId: 'p1', notifiedAt: NOW.toISOString() }),
      },
    });

    await timers.cancelClaimExpiry(party);
    expect(q.removed).toEqual([
      jobIdFor(claimKey({ partyId: 'p1', notifiedAt: NOW.toISOString() })),
    ]);
  });

  it('never fails the act it follows', async () => {
    const broken = {
      add: async () => {
        throw new Error('redis down');
      },
      queueFor: () => ({
        remove: async () => {
          throw new Error('redis down');
        },
      }),
    };
    const timers = new RestaurantTimers(broken as never, offsetConfig([120]) as never);
    await expect(timers.scheduleReminders({ id: 'r1', startsAt: at('19:00') }, NOW)).resolves.toBe(
      0,
    );
    await expect(
      timers.cancelReminders({ id: 'r1', startsAt: at('19:00') }),
    ).resolves.toBeUndefined();
    await expect(
      timers.scheduleClaimExpiry({ id: 'p1', notifiedAt: NOW }, 10, NOW),
    ).resolves.toBeUndefined();
    await expect(timers.cancelClaimExpiry({ id: 'p1', notifiedAt: NOW })).resolves.toBeUndefined();
  });
});
