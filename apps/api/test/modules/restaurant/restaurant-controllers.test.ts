/**
 * The Restaurant Suite's routers (P81 · `RST-1`): each handler reaches its
 * service with what the request said and nothing it did not, the literal
 * routes are declared before the parameterised one, and §40's explained view
 * resolves every figure through the config ladder rather than restating it.
 *
 * What the routes are *gated* by is the `@Requires` sweep's and
 * `admin-routes.e2e`'s business; what they *do* is here.
 */

import { describe, expect, it, vi } from 'vitest';

import { AdminRestaurantController } from '../../../src/modules/restaurant/admin-restaurant.controller.js';
import { OrderingRegistry } from '../../../src/modules/restaurant/ordering/ordering.port.js';
import {
  BusinessKiosksController,
  BusinessReservationsController,
  BusinessWaitlistController,
} from '../../../src/modules/restaurant/business-reservations.controller.js';
import { KioskController } from '../../../src/modules/restaurant/kiosk/kiosk.controller.js';
import {
  MeReservationsController,
  MeWaitlistController,
  WaitlistStatusController,
} from '../../../src/modules/restaurant/me-restaurant.controller.js';
import { RestaurantsController } from '../../../src/modules/restaurant/restaurants.controller.js';
import { BUSINESS, GUEST, HOST, NOW, harness } from './support/restaurant-suite-harness.js';

const principal = { id: GUEST } as never;
const request = { geo: { country: 'GB' } } as never;
const RESERVATION = 'aaaaaaaa-0000-4000-8000-00000000aaaa';
const PARTY = 'bbbbbbbb-0000-4000-8000-00000000bbbb';
const KIOSK = 'cccccccc-0000-4000-8000-00000000cccc';

describe('the guest’s router', () => {
  it('passes the caller, the business and the body to the service', async () => {
    const reservations = { hold: vi.fn(async () => ({ id: RESERVATION })) };
    const waitlist = {
      summary: vi.fn(async () => ({ open: true })),
      join: vi.fn(async () => ({})),
    };
    const availability = {
      options: vi.fn(async () => ({ accepting: true })),
      availability: vi.fn(async () => ({ slots: [] })),
    };
    const settings = { linkTarget: vi.fn(async () => ({ businessId: BUSINESS })) };
    const controller = new RestaurantsController(
      availability as never,
      reservations as never,
      settings as never,
      waitlist as never,
    );

    await controller.options(BUSINESS, request);
    expect(availability.options).toHaveBeenCalledWith(
      BUSINESS,
      expect.objectContaining({ country: 'GB' }),
    );

    await controller.slots(BUSINESS, { date: '2026-06-16', partySize: 2 }, request);
    expect(availability.availability).toHaveBeenCalledWith(
      BUSINESS,
      '2026-06-16',
      2,
      expect.any(Object),
    );

    await controller.hold(BUSINESS, principal, request, { startsAt: 'x', partySize: 2 } as never);
    expect(reservations.hold).toHaveBeenCalledWith(
      { userId: GUEST, flags: expect.any(Object) },
      BUSINESS,
      { startsAt: 'x', partySize: 2 },
    );

    await controller.join(BUSINESS, principal, request, {
      partySize: 2,
      guestName: 'Ada',
    } as never);
    expect(waitlist.join).toHaveBeenCalledWith(
      expect.objectContaining({ userId: GUEST, source: 'app', actor: { type: 'user', id: GUEST } }),
      BUSINESS,
      { partySize: 2, guestName: 'Ada' },
    );

    await controller.waitlistSummary(BUSINESS, request);
    await controller.link('ABCDEFGHIJ');
    expect(settings.linkTarget).toHaveBeenCalledWith('ABCDEFGHIJ');
  });

  it('maps a refusal to its status', async () => {
    const h = harness({ flagOn: false });
    const controller = new RestaurantsController(
      h.availability as never,
      h.reservations as never,
      h.settings as never,
      h.waitlist as never,
    );
    await expect(
      controller.hold(BUSINESS, principal, request, {
        startsAt: NOW.toISOString(),
        partySize: 2,
      } as never),
    ).rejects.toMatchObject({ status: 403 });
    await expect(controller.link('ZZZZZZZZZZ')).rejects.toMatchObject({ status: 404 });
  });
});

describe('the account’s router', () => {
  it('serves my reservations and my place in line', async () => {
    const reservations = {
      listOwn: vi.fn(async () => ({ items: [], total: 0 })),
      getOwn: vi.fn(async () => ({ id: RESERVATION })),
      confirm: vi.fn(async () => ({ id: RESERVATION })),
      modify: vi.fn(async () => ({ id: RESERVATION })),
      cancelOwn: vi.fn(async () => ({ id: RESERVATION })),
    };
    const controller = new MeReservationsController(reservations as never);

    await controller.list(principal, {});
    expect(reservations.listOwn).toHaveBeenCalledWith(GUEST, { limit: 50, offset: 0 });
    await controller.list(principal, { limit: 5, offset: 10 });
    expect(reservations.listOwn).toHaveBeenLastCalledWith(GUEST, { limit: 5, offset: 10 });

    await controller.get(principal, RESERVATION);
    await controller.confirm(principal, RESERVATION, request, { guestName: 'Ada' } as never);
    expect(reservations.confirm).toHaveBeenCalledWith(
      { userId: GUEST, flags: expect.any(Object) },
      RESERVATION,
      { guestName: 'Ada' },
    );
    await controller.modify(principal, RESERVATION, request, { partySize: 3 } as never);
    await controller.cancel(principal, RESERVATION);
    expect(reservations.cancelOwn).toHaveBeenCalledWith(GUEST, RESERVATION);

    const waitlist = {
      listOwn: vi.fn(async () => []),
      statusOwn: vi.fn(async () => ({ id: PARTY })),
      cancelOwn: vi.fn(async () => ({ id: PARTY })),
    };
    const line = new MeWaitlistController(waitlist as never);
    await expect(line.list(principal)).resolves.toEqual({ items: [] });
    await line.get(principal, PARTY);
    await line.cancel(principal, PARTY);
    expect(waitlist.cancelOwn).toHaveBeenCalledWith(GUEST, PARTY);
  });

  it('answers the status link by its token, and nothing else', async () => {
    const waitlist = {
      statusByToken: vi.fn(async () => ({ id: PARTY })),
      cancelByToken: vi.fn(async () => ({ id: PARTY })),
    };
    const controller = new WaitlistStatusController(waitlist as never);
    await controller.get({ t: 'token' });
    expect(waitlist.statusByToken).toHaveBeenCalledWith('token');
    await controller.cancel({ t: 'token' });
    expect(waitlist.cancelByToken).toHaveBeenCalledWith('token');
  });
});

describe('the dashboard’s router', () => {
  /**
   * Nest matches in declaration order, so `settings`, `shifts`, `areas` and
   * `links` added below `:reservationId` would never be reached: each would be
   * parsed as a booking id and refused as a malformed uuid — a 400 that looks
   * like a missing feature (the P54 rule).
   */
  it('declares every literal route before the parameterised one', () => {
    const order = Object.getOwnPropertyNames(BusinessReservationsController.prototype);
    const parameterised = order.indexOf('get');
    for (const literal of [
      'getSettings',
      'putSettings',
      'pause',
      'shifts',
      'putShifts',
      'areas',
      'putAreas',
      'links',
      'createLink',
    ]) {
      expect(order.indexOf(literal), literal).toBeGreaterThan(-1);
      expect(order.indexOf(literal), literal).toBeLessThan(parameterised);
    }
  });

  it('reads the book with the range the query asked for', async () => {
    const reservations = {
      listForBusiness: vi.fn(async () => ({ items: [], total: 0 })),
      getForBusiness: vi.fn(async () => ({ id: RESERVATION })),
      hostCreate: vi.fn(async () => ({ id: RESERVATION })),
      hostAction: vi.fn(async () => ({ id: RESERVATION })),
    };
    const settings = {
      get: vi.fn(async () => ({})),
      put: vi.fn(async () => ({})),
      pause: vi.fn(async () => ({})),
      shifts: vi.fn(async () => []),
      putShifts: vi.fn(async () => []),
      areas: vi.fn(async () => []),
      putAreas: vi.fn(async () => []),
      links: vi.fn(async () => []),
      createLink: vi.fn(async () => ({})),
      setLinkActive: vi.fn(async () => []),
    };
    const controller = new BusinessReservationsController(settings as never, reservations as never);
    const from = '2026-06-16T00:00:00.000Z';

    await controller.list(BUSINESS, { status: 'confirmed', from, limit: 10 });
    expect(reservations.listForBusiness).toHaveBeenCalledWith(
      BUSINESS,
      { status: 'confirmed', from: new Date(from), to: undefined },
      { limit: 10, offset: 0 },
    );

    await controller.act(
      BUSINESS,
      RESERVATION,
      { id: HOST } as never,
      {
        action: 'seat',
        note: null,
      } as never,
    );
    expect(reservations.hostAction).toHaveBeenCalledWith(BUSINESS, RESERVATION, 'seat', null, HOST);

    await controller.create(BUSINESS, { id: HOST } as never, { partySize: 2 } as never);
    await controller.get(BUSINESS, RESERVATION);
    await controller.getSettings(BUSINESS);
    await controller.putSettings(BUSINESS, { id: HOST } as never, { accepting: true } as never);
    await controller.pause(BUSINESS, { id: HOST } as never);
    await controller.shifts(BUSINESS);
    await controller.putShifts(BUSINESS, { shifts: [] } as never);
    await controller.areas(BUSINESS);
    await controller.putAreas(BUSINESS, { areas: [] } as never);
    await controller.links(BUSINESS);
    await controller.createLink(
      BUSINESS,
      { id: HOST } as never,
      { label: 'x', source: 'website' } as never,
    );
    await controller.setLink(BUSINESS, KIOSK, { active: false });
    expect(settings.setLinkActive).toHaveBeenCalledWith(BUSINESS, KIOSK, false);
  });

  it('works the line and the kiosks', async () => {
    const waitlist = {
      listForBusiness: vi.fn(async () => []),
      hostAdd: vi.fn(async () => ({ id: PARTY })),
      notifyNext: vi.fn(async () => ({ id: PARTY })),
      hostAction: vi.fn(async () => ({ id: PARTY })),
    };
    const line = new BusinessWaitlistController(waitlist as never);
    await expect(line.list(BUSINESS)).resolves.toEqual({ items: [] });
    await line.add(BUSINESS, { id: HOST } as never, { partySize: 2 } as never);
    expect(waitlist.hostAdd).toHaveBeenCalledWith(BUSINESS, { partySize: 2 }, HOST);
    await line.notifyNext(BUSINESS, { id: HOST } as never, { tableSize: 4 });
    expect(waitlist.notifyNext).toHaveBeenCalledWith(BUSINESS, 4, HOST);
    await line.notifyNext(BUSINESS, { id: HOST } as never, {});
    expect(waitlist.notifyNext).toHaveBeenLastCalledWith(BUSINESS, null, HOST);
    await line.act(BUSINESS, PARTY, { id: HOST } as never, { action: 'notify' });
    expect(waitlist.hostAction).toHaveBeenCalledWith(BUSINESS, PARTY, 'notify', HOST);

    const kiosks = {
      list: vi.fn(async () => []),
      create: vi.fn(async () => ({ kiosk: {}, token: 't' })),
      revoke: vi.fn(async () => []),
    };
    const devices = new BusinessKiosksController(kiosks as never);
    await devices.list(BUSINESS);
    await devices.create(BUSINESS, { id: HOST } as never, { name: 'Front desk' } as never);
    expect(kiosks.create).toHaveBeenCalledWith(BUSINESS, { name: 'Front desk' }, HOST);
    await devices.revoke(BUSINESS, KIOSK);
    expect(kiosks.revoke).toHaveBeenCalledWith(BUSINESS, KIOSK);
  });
});

describe('the kiosk’s router', () => {
  it('hands the authenticated kiosk to the service with the request’s flags', async () => {
    const kiosks = {
      session: vi.fn(async () => ({ kioskId: KIOSK })),
      joinWaitlist: vi.fn(async () => ({ partyId: PARTY })),
      checkIn: vi.fn(async () => ({ reservationId: RESERVATION })),
    };
    const controller = new KioskController(kiosks as never);
    const kiosk = { id: KIOSK } as never;

    await controller.session(kiosk, request);
    expect(kiosks.session).toHaveBeenCalledWith(kiosk, expect.objectContaining({ country: 'GB' }));
    await controller.join(kiosk, request, { partySize: 2, guestName: 'Walk-in' } as never);
    expect(kiosks.joinWaitlist).toHaveBeenCalledWith(
      kiosk,
      { partySize: 2, guestName: 'Walk-in' },
      expect.any(Object),
    );
    await controller.checkIn(kiosk, request, { code: 'ABC2D3' });
    expect(kiosks.checkIn).toHaveBeenCalledWith(kiosk, { code: 'ABC2D3' }, expect.any(Object));
  });
});

describe('§40’s Restaurants console', () => {
  it('explains every rule through the config ladder, and lists without contact', async () => {
    const h = harness({
      config: {
        'menu.vision_prompt_key': 'restaurant.menu_vision',
        'menu.vision_timeout_ms': 20_000,
        'menu.vision_image': { maxWidth: 2048, maxBytes: 4_000_000 },
        // P98c: `ghost` is configured and registered nowhere, so no restaurant
        // may link it — the console must say so rather than list it as offered.
        'ordering.providers': ['direct', 'ghost'],
        'ordering.attribution_window_hours': 24,
      },
    });
    const config = { get: async (key: string) => h.config[key] };
    const controller = new AdminRestaurantController(
      h.reservations,
      h.waitlist,
      h.store as never,
      config as never,
      new OrderingRegistry(config as never),
    );

    await expect(controller.rules()).resolves.toEqual({
      bookingRules: h.config['reservation.booking_rules'],
      holdMinutes: 5,
      intervalMinutes: 15,
      maxPartySize: 12,
      reminderOffsetsMinutes: [1440, 120],
      noShowGraceMinutes: 15,
      partnerProviders: [],
      waitlist: {
        maxParties: 3,
        claimWindowMinutes: 10,
        statusLinkHours: 12,
        estimateRules: h.config['waitlist.estimate_rules'],
        estimatePromptKey: 'restaurant.wait_estimate',
        estimateTimeoutMs: 1500,
      },
      // P85d: the survey's rules are explained on the same screen, behind
      // their own flag and with no feature key at all.
      survey: {
        template: h.config['survey.template'],
        delayMinutes: 120,
        expiryHours: 168,
        sentimentPromptKey: 'restaurant.survey_sentiment',
        summaryPromptKey: 'restaurant.survey_summary',
        aiTimeoutMs: 10_000,
        summaryWindowDays: 30,
        summaryMinResponses: 5,
        summaryMinIntervalMinutes: 360,
        flagKey: 'guest_survey',
      },
      guestManager: {
        courseStatuses: ['ordered', 'starters', 'mains', 'dessert', 'check', 'paid'],
        texting: { windowHours: 12, replyWindowHours: 24, dailyCap: 200 },
        posProviders: ['none'],
      },
      kiosk: {
        requestOptions: ['high_chair', 'booster_seat', 'wheelchair_access', 'outdoor_seating'],
        freeTableHorizonMinutes: 30,
      },
      menus: {
        visionPromptKey: 'restaurant.menu_vision',
        visionTimeoutMs: 20_000,
        visionImage: { maxWidth: 2048, maxBytes: 4_000_000 },
        configuredProviders: ['direct', 'ghost'],
        availableProviders: [
          { key: 'direct', modes: ['delivery', 'takeout', 'catering'], reportsOrders: false },
        ],
        attributionWindowHours: 24,
        limits: { menus: 20, sections: 60, items: 800 },
        featureKey: 'menu_vision',
        permission: 'permission.menu.manage',
        feeStream: 'commission_ordering',
      },
      flagKey: 'restaurant',
      featureKeys: ['reservations', 'kiosk', 'guest_manager'],
      permission: 'permission.reservation.manage',
    });

    await h.waitlist.join(
      { userId: GUEST, flags: {}, source: 'app', actor: { type: 'user', id: GUEST } },
      BUSINESS,
      { partySize: 2, guestName: 'Ada', phone: '+447700900123', note: null },
      NOW,
    );
    const parties = await controller.listWaitlists({ businessId: BUSINESS });
    expect(parties.total).toBe(1);
    expect(JSON.stringify(parties)).not.toContain('447700900123');

    await expect(controller.listReservations({})).resolves.toMatchObject({ total: 0 });
    await expect(controller.listKiosks({})).resolves.toMatchObject({ total: 0, items: [] });
  });
});
