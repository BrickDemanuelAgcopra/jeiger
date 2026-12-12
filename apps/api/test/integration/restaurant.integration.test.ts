/* oxlint-disable no-await-in-loop -- steps here run in the order the assertions depend on. */
/**
 * The Restaurant Suite against a real PostgreSQL (P81 · `RST-1`; feature map
 * §22; ADR-089).
 *
 * The store's SQL and the database's own rules are what these prove: two
 * guests racing for the last covers end as one booking and one refusal under
 * the venue's advisory lock; a venue booking's acceptance and a reservation
 * draw on the same room in both directions; the waitlist's partial unique
 * indexes allow one live entry per account and per number; the line's order
 * and the claim window's no-show are what the fake store's tests said they
 * were; a guest's record at a restaurant is one query over the real rows; the
 * CHECKs refuse the rows the schemas refuse; and erasure cancels what is ahead,
 * forgets the person and deletes their place in a line.
 *
 * What is faked is what belongs to other modules: the listing facts
 * (`SERVICE_PROVIDERS`), `can()`, the vault, the queue, notifications, the
 * event bus and the config ladder.
 */

import { DEFAULT_GUEST_SURVEY_TEMPLATE } from '@jeiger/contracts';
import { ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateVenueBookings1789002600000 } from '../../src/migrations/1789002600000-CreateVenueBookings.js';
import { VenueCellHolds1789013010000 } from '../../src/migrations/1789013010000-VenueCellHolds.js';
import { VenueBookingHolds1789013030000 } from '../../src/migrations/1789013030000-VenueBookingHolds.js';
import { VenueBookingPayments1789013050000 } from '../../src/migrations/1789013050000-VenueBookingPayments.js';
import { VenuePaymentPolicy1789017900000 } from '../../src/migrations/1789017900000-VenuePaymentPolicy.js';
import { VenueManualPayments1789017920000 } from '../../src/migrations/1789017920000-VenueManualPayments.js';
import { VenueBlocks1789017950000 } from '../../src/migrations/1789017950000-VenueBlocks.js';
import { VenueUnitDetails1789017960000 } from '../../src/migrations/1789017960000-VenueUnitDetails.js';
import { VenueRuleConsents1789017970000 } from '../../src/migrations/1789017970000-VenueRuleConsents.js';
import { VenuePromoCodes1789017980000 } from '../../src/migrations/1789017980000-VenuePromoCodes.js';
import { WidenVenueLeagueRefusals1789017990000 } from '../../src/migrations/1789017990000-WidenVenueLeagueRefusals.js';
import { VenueTeePlaces1789013110000 } from '../../src/migrations/1789013110000-VenueTeePlaces.js';
import { VenueTeePlacesRoute1789013190000 } from '../../src/migrations/1789013190000-VenueTeePlacesRoute.js';
import { VenueBookingExtras1789013130000 } from '../../src/migrations/1789013130000-VenueBookingExtras.js';
import { VenueBookingQuotes1789013140000 } from '../../src/migrations/1789013140000-VenueBookingQuotes.js';
import { VenueQuoteShotgun1789013220000 } from '../../src/migrations/1789013220000-VenueQuoteShotgun.js';
import { VenueRainChecks1789013150000 } from '../../src/migrations/1789013150000-VenueRainChecks.js';
import { VenueLeagues1789013230000 } from '../../src/migrations/1789013230000-VenueLeagues.js';
import { VenueTournamentBookings1789015110000 } from '../../src/migrations/1789015110000-VenueTournamentBookings.js';
import { VenueTournamentLanes1789015210000 } from '../../src/migrations/1789015210000-VenueTournamentLanes.js';
import { CreateRestaurantSuite1789006200000 } from '../../src/migrations/1789006200000-CreateRestaurantSuite.js';
import { CreateGuestSurveys1789007000000 } from '../../src/migrations/1789007000000-CreateGuestSurveys.js';
import { CreateGuestManager1789008950000 } from '../../src/migrations/1789008950000-CreateGuestManager.js';
import { GuestManagerOperations1789009000000 } from '../../src/migrations/1789009000000-GuestManagerOperations.js';
import { CreateMenusAndOrdering1789009100000 } from '../../src/migrations/1789009100000-CreateMenusAndOrdering.js';
import { HostModeSources1789009300000 } from '../../src/migrations/1789009300000-HostModeSources.js';
import { FloorService } from '../../src/modules/restaurant/guest-manager/floor.service.js';
import { GuestManagerStore } from '../../src/modules/restaurant/guest-manager/guest-manager.store.js';
import {
  GuestOperationsStore,
  guestIdOf,
} from '../../src/modules/restaurant/guest-manager/guest-operations.store.js';
import { PosRegistry } from '../../src/modules/restaurant/guest-manager/pos.port.js';
import { GuestbookService } from '../../src/modules/restaurant/guest-manager/guestbook.service.js';
import { GuestManagerReportsService } from '../../src/modules/restaurant/guest-manager/guest-manager-reports.service.js';
import { GuestManagerSettingsService } from '../../src/modules/restaurant/guest-manager/guest-manager-settings.service.js';
import { GuestTextsService } from '../../src/modules/restaurant/guest-manager/guest-texts.service.js';
import { ToGoService } from '../../src/modules/restaurant/guest-manager/to-go.service.js';
import { KioskService } from '../../src/modules/restaurant/kiosk/kiosk.service.js';
import { ReservationSettingsService } from '../../src/modules/restaurant/reservations/reservation-settings.service.js';
import { RestaurantAnalyticsSource } from '../../src/modules/restaurant/analytics/restaurant-analytics.source.js';
import { InboundSmsRegistry } from '../../src/modules/notification/inbound/inbound-sms.registry.js';
import { TelnyxInboundController } from '../../src/modules/notification/inbound/telnyx-inbound.controller.js';
import { inboundMessageBody, telnyxHeaders, telnyxTestKey } from '../support/telnyx-signing.js';
import { SeatingService } from '../../src/modules/restaurant/guest-manager/seating.service.js';
import { TableCommitments } from '../../src/modules/restaurant/guest-manager/table-commitments.service.js';
import { RestaurantAnnouncer } from '../../src/modules/restaurant/restaurant.announcer.js';
import { MenuStore } from '../../src/modules/restaurant/menus/menu.store.js';
import { OrderingStore } from '../../src/modules/restaurant/ordering/ordering.store.js';
import { RestaurantDataRightsContributor } from '../../src/modules/restaurant/restaurant-data-rights.contributor.js';
import { RestaurantRejectedError } from '../../src/modules/restaurant/restaurant.errors.js';
import { RestaurantStore } from '../../src/modules/restaurant/restaurant.store.js';
import { ReservationAvailabilityService } from '../../src/modules/restaurant/reservations/reservation-availability.service.js';
import { ReservationInventoryService } from '../../src/modules/restaurant/reservations/reservation-inventory.service.js';
import { ReservationPartnerRegistry } from '../../src/modules/restaurant/reservations/reservation-partners.js';
import { ReservationService } from '../../src/modules/restaurant/reservations/reservation.service.js';
import { VenueBookingEvents } from '../../src/modules/restaurant/venue-booking.events.js';
import { VenueBookingService } from '../../src/modules/restaurant/venue-booking.service.js';
import { VenueBookingStore } from '../../src/modules/restaurant/venue-booking.store.js';
import { WaitEstimator } from '../../src/modules/restaurant/waitlist/wait-estimator.service.js';
import { SurveyAnalyser } from '../../src/modules/restaurant/surveys/survey-analyser.service.js';
import { SurveyService } from '../../src/modules/restaurant/surveys/survey.service.js';
import { SurveyStore } from '../../src/modules/restaurant/surveys/survey.store.js';
import { WaitlistService } from '../../src/modules/restaurant/waitlist/waitlist.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const BUSINESS = '81818181-aaaa-4aaa-8aaa-000000000001';
const OTHER_BUSINESS = '81818181-aaaa-4aaa-8aaa-000000000002';
const GUEST = '81818181-bbbb-4bbb-8bbb-000000000001';
const OTHER_GUEST = '81818181-bbbb-4bbb-8bbb-000000000002';
const HOST = '81818181-bbbb-4bbb-8bbb-000000000003';
const EVENT = '81818181-cccc-4ccc-8ccc-000000000001';
const ZONE = 'Europe/London';

/** Monday 2026-06-15, 09:00 London. */
const NOW = new Date('2026-06-15T08:00:00Z');
const DAY_START = new Date('2026-06-15T23:00:00Z').getTime();
const at = (hhmm: string): Date => {
  const [hours, minutes] = hhmm.split(':').map(Number) as [number, number];
  return new Date(DAY_START + (hours * 60 + minutes) * 60_000);
};

const CONFIG: Record<string, unknown> = {
  'reservation.booking_rules': {
    minNoticeMinutes: 30,
    maxDaysAhead: 60,
    maxLiveHoldsPerUser: 5,
    maxUpcomingPerUser: 20,
  },
  'reservation.interval_minutes': 15,
  'reservation.max_party_size': 12,
  'reservation.hold_minutes': 5,
  'reservation.reminder_offsets_minutes': [120],
  'reservation.no_show_grace_minutes': 15,
  'reservation.partner_providers': [],
  'waitlist.max_parties': 50,
  'waitlist.claim_window_minutes': 10,
  'waitlist.status_link_hours': 12,
  'waitlist.estimate_rules': {
    defaultMinutesPerParty: 10,
    lookbackMinutes: 120,
    minSamples: 3,
    maxMinutes: 240,
  },
  'waitlist.estimate_prompt_key': 'restaurant.wait_estimate',
  'waitlist.estimate_timeout_ms': 200,
  'notification.web_base_url': 'https://jeiger.test',
  'venue.request_on_send': false,
  // P85d · `REV-3`.
  'survey.template': DEFAULT_GUEST_SURVEY_TEMPLATE,
  'survey.delay_minutes': 120,
  'survey.expiry_hours': 168,
  'survey.sentiment_prompt_key': 'restaurant.survey_sentiment',
  'survey.summary_prompt_key': 'restaurant.survey_summary',
  'survey.ai_timeout_ms': 200,
  'survey.summary_window_days': 30,
  'survey.summary_min_responses': 5,
  'survey.summary_min_interval_minutes': 360,
  // P97a · `RST-2`.
  'guest_manager.course_statuses': ['ordered', 'mains', 'paid'],
  // P97b · `RST-2`.
  'guest_manager.texting': { windowHours: 12, replyWindowHours: 24, dailyCap: 2 },
  'guest_manager.pos_providers': ['none'],
  'kiosk.request_options': ['high_chair', 'outdoor_seating'],
  'kiosk.free_table_horizon_minutes': 30,
};

let dataSource: DataSource;
let store: RestaurantStore;
let bookings: VenueBookingStore;
let reservations: ReservationService;
let waitlist: WaitlistService;
let availability: ReservationAvailabilityService;
let venueBookings: VenueBookingService;
let erasure: RestaurantDataRightsContributor;
let surveyStore: SurveyStore;
let surveys: SurveyService;
let floorStore: GuestManagerStore;
let operationsStore: GuestOperationsStore;
let notifications: { trigger: ReturnType<typeof vi.fn> };
/** Covers a venue declares beyond its areas, or null for "the areas are the room". */
let venueCapacity: number | null;

const caller = (userId = GUEST) => ({ userId, flags: {} });
const facts = (businessId = BUSINESS) => ({
  businessId,
  name: 'The Old Hall',
  published: true,
  ownerUserId: HOST,
  categoryIds: ['restaurants'],
  coordinates: null,
  country: 'GB',
  timezone: ZONE,
});

/**
 * A store whose `reservationHoldings` pauses the first caller *inside* its
 * transaction, so two holds genuinely overlap. `Promise.all` makes requests
 * concurrent, not simultaneous (the P57 rule); this makes them simultaneous.
 */
class PausingStore extends RestaurantStore {
  pauses = 0;
  private release: (() => void) | null = null;

  override async reservationHoldings(
    ...args: Parameters<RestaurantStore['reservationHoldings']>
  ): ReturnType<RestaurantStore['reservationHoldings']> {
    const holdings = await super.reservationHoldings(...args);
    if (this.pauses > 0) {
      this.pauses -= 1;
      await new Promise<void>((resolve) => {
        this.release = resolve;
        setTimeout(resolve, 400);
      });
    } else this.release?.();
    return holdings;
  }
}

function services(withStore: RestaurantStore) {
  const config = {
    get: async (key: string) => {
      if (!(key in CONFIG)) throw new Error(`no config for ${key}`);
      return CONFIG[key];
    },
  };
  const capabilities = {
    flagOn: async () => true,
    facts: async (businessId: string) => facts(businessId),
    describe: async (ids: readonly string[]) => new Map(ids.map((id) => [id, facts(id)])),
    allows: async () => true,
    worksBook: async () => false,
  };
  const venues = {
    bookingProfile: async () => ({
      id: BUSINESS,
      name: 'The Old Hall',
      bookable: true,
      capacity: venueCapacity,
      availability: null,
      timezone: ZONE,
    }),
  };
  const vault = {
    seal: (field: string, value: string) => ({
      envelope: Buffer.from(`${field}:${value}`),
      index: `idx:${value}`,
    }),
    open: (_field: string, envelope: Buffer) => envelope.toString().split(':').slice(1).join(':'),
  };
  notifications = { trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })) };
  const announcer = new RestaurantAnnouncer(
    { publish: async () => ({ id: 'e' }) } as never,
    notifications as never,
    config as never,
  );
  const timers = {
    scheduleReminders: async () => 1,
    cancelReminders: async () => undefined,
    scheduleClaimExpiry: async () => undefined,
    cancelClaimExpiry: async () => undefined,
    scheduleSurvey: async () => true,
    scheduleSurveyAnalysis: async () => undefined,
  };
  const inventory = new ReservationInventoryService(
    withStore,
    bookings,
    venues as never,
    config as never,
    floorStore,
  );
  const partners = new ReservationPartnerRegistry(config as never);
  const estimator = new WaitEstimator(
    withStore,
    config as never,
    {
      isEnabled: async () => false,
      run: async () => ({ text: '' }),
    } as never,
  );

  return {
    reservations: new ReservationService(
      withStore,
      inventory,
      capabilities as never,
      announcer,
      timers as never,
      partners,
      config as never,
      vault as never,
      { describe: async () => null } as never,
      floorStore,
    ),
    waitlist: new WaitlistService(
      withStore,
      capabilities as never,
      estimator,
      announcer,
      timers as never,
      config as never,
      vault as never,
    ),
    availability: new ReservationAvailabilityService(inventory, capabilities as never),
    venueBookings: new VenueBookingService(
      dataSource,
      bookings,
      new VenueBookingEvents({ publish: async () => ({}) } as never),
      { factsFor: async () => undefined, titlesFor: async () => new Map() } as never,
      {
        openSystemThread: async () => ({ conversationId: null, created: false }),
        postSystemLine: async () => undefined,
        businessTeam: async () => [],
      } as never,
      venues as never,
      { getPublic: async () => undefined } as never,
      { trigger: async () => ({}) } as never,
      config as never,
      { notify: async () => 0 } as never,
      { assignmentsAt: async () => [], can: async () => false } as never,
      withStore,
      floorStore,
      // TASK-241a: courts and the venue_units flag, off unless a test says otherwise.
      { unitsOf: async () => [] } as never,
      { isOn: async () => false } as never,
    ),
    surveys: new SurveyService(
      surveyStore,
      withStore,
      { ...capabilities, surveyFlagOn: async () => true } as never,
      announcer,
      new SurveyAnalyser(config as never, null),
      timers as never,
      config as never,
      vault as never,
    ),
  };
}

async function settings(overrides: Record<string, unknown> = {}): Promise<void> {
  await store.putSettings(
    BUSINESS,
    {
      accepting: true,
      waitlistOpen: true,
      intervalMinutes: null,
      minParty: 1,
      maxParty: 8,
      durations: [{ maxParty: 8, minutes: 120 }],
      minNoticeMinutes: null,
      maxDaysAhead: null,
      policy: {
        freeCancelMinutes: 24 * 60,
        lateCancelFeeMinorPerPerson: 1000,
        noShowFeeMinorPerPerson: 2000,
        currency: 'GBP',
        cardRequired: 'never',
        cardRequiredFromParty: null,
      },
      ...overrides,
    } as never,
    HOST,
  );
}

async function area(name: string, covers: number, sortOrder = 0): Promise<string> {
  const rows = await dataSource.query<{ id: string }[]>(
    `INSERT INTO reservation_areas (business_id, name, covers, sort_order)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [BUSINESS, name, covers, sortOrder],
  );
  return rows[0]?.id as string;
}

async function dinnerShift(): Promise<void> {
  await dataSource.query(
    `INSERT INTO reservation_shifts (business_id, name, windows)
     VALUES ($1, 'Dinner', $2::jsonb)`,
    [BUSINESS, JSON.stringify({ '2': [{ opens: '18:00', closes: '22:00' }] })],
  );
}

function hold(overrides: Record<string, unknown> = {}) {
  return {
    startsAt: at('19:00').toISOString(),
    partySize: 2,
    areaId: null,
    guaranteeArea: false,
    linkCode: null,
    ...overrides,
  };
}

function confirm(overrides: Record<string, unknown> = {}) {
  return {
    guestName: 'Ada Lovelace',
    phone: '+447700900123',
    email: null,
    specialRequests: null,
    paymentMethodId: null,
    ...overrides,
  };
}

function join(overrides: Record<string, unknown> = {}) {
  return { partySize: 2, guestName: 'Ada', phone: '+447700900123', note: null, ...overrides };
}

const appJoin = (userId: string | null = GUEST) => ({
  userId,
  flags: {},
  source: userId === null ? ('kiosk' as const) : ('app' as const),
  actor:
    userId === null
      ? { type: 'business' as const, id: BUSINESS }
      : { type: 'user' as const, id: userId },
});

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  for (const Migration of [
    CreateVenueBookings1789002600000,
    CreateRestaurantSuite1789006200000,
    CreateGuestSurveys1789007000000,
    // P97a: its seatings count in the room (q535), so the holdings read them.
    CreateGuestManager1789008950000,
    // P97b: guestbook, texts, to-go, settings; the kiosk's languages and requests.
    GuestManagerOperations1789009000000,
    // P98a: the menus and ordering links erasure now forgets staff on.
    CreateMenusAndOrdering1789009100000,
    // P99b: a booking, a party and a referral made on a call say `phone`.
    HostModeSources1789009300000,
    // TASK-241a: a booking read now carries the units it holds.
    VenueCellHolds1789013010000,
    // TASK-241c: the hold's deadline and the instant marker on every booking.
    VenueBookingHolds1789013030000,
    // TASK-241d: erasure forgets the payer on court payments.
    VenueBookingPayments1789013050000,
    // TASK-243c: a booking's lifecycle frees and keeps its tee-time places.
    VenueTeePlaces1789013110000,
    // TASK-243j: which nine a booking starts on, and its turn.
    VenueTeePlacesRoute1789013190000,
    // TASK-243d: a booking's extras are lines of its court payment.
    VenueBookingExtras1789013130000,
    // TASK-243e: a request's quotes.
    VenueBookingQuotes1789013140000,
    // TASK-243l: a quote's shotgun start.
    VenueQuoteShotgun1789013220000,
    // TASK-243f: erasure deletes the account's rain checks and forgets the staff.
    VenueRainChecks1789013150000,
    // TASK-243m: erasure stops the account's leagues and export lists them.
    VenueLeagues1789013230000,
    // TASK-247b: a booking's subject is an event or a tournament.
    VenueTournamentBookings1789015110000,
    // TASK-247c: erasure forgets who asked for a tournament's hold.
    VenueTournamentLanes1789015210000,
    // TASK-279: a court payment copies the offer's cancellation policy.
    VenuePaymentPolicy1789017900000,
    // TASK-282: the QR rail and its proof on court payments.
    VenueManualPayments1789017920000,
    // TASK-284: the venue's own hours (blocks) take cells as bookings do.
    VenueBlocks1789017950000,
    // TASK-285: what each court says about itself.
    VenueUnitDetails1789017960000,
    // TASK-286: the court rules an organizer agreed to.
    VenueRuleConsents1789017970000,
    // TASK-287: promo codes and the discount a booking took.
    VenuePromoCodes1789017980000,
    // TASK-286/287: a league week may record the hold's two new refusals.
    WidenVenueLeagueRefusals1789017990000,
  ]) {
    await new Migration().up(runner);
  }
  await runner.release();
}, 120_000);

afterAll(async () => {
  if (dataSource?.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await dataSource.query(
    `TRUNCATE reservations, waitlist_parties, reservation_links, reservation_areas,
              reservation_shifts, reservation_settings, restaurant_kiosks, venue_bookings,
              guest_surveys, guest_survey_summaries, table_assignments, table_seating_tables,
              table_seatings, restaurant_tables, table_sections, floor_plans,
              restaurant_guests, guest_texts, to_go_orders, guest_manager_settings CASCADE`,
  );
  venueCapacity = null;
  store = new RestaurantStore(dataSource);
  bookings = new VenueBookingStore(dataSource);
  surveyStore = new SurveyStore(dataSource);
  floorStore = new GuestManagerStore(dataSource);
  const built = services(store);
  reservations = built.reservations;
  waitlist = built.waitlist;
  availability = built.availability;
  venueBookings = built.venueBookings;
  surveys = built.surveys;
  operationsStore = new GuestOperationsStore(dataSource);
  erasure = new RestaurantDataRightsContributor(
    { register: () => undefined } as never,
    dataSource,
    bookings,
    store,
    surveyStore,
    floorStore,
    operationsStore,
    new MenuStore(dataSource),
    new OrderingStore(dataSource),
  );
});

describe('the last covers', () => {
  it('go to exactly one of two guests who ask at the same instant', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 2);

    const pausing = new PausingStore(dataSource);
    pausing.pauses = 1;
    const racing = services(pausing).reservations;

    const outcomes = await Promise.allSettled([
      racing.hold(caller(GUEST), BUSINESS, hold(), NOW),
      racing.hold(caller(OTHER_GUEST), BUSINESS, hold(), NOW),
    ]);
    const held = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const refused = outcomes.find((outcome) => outcome.status === 'rejected');

    expect(held).toHaveLength(1);
    expect((refused as PromiseRejectedResult).reason).toMatchObject({
      reason: 'slot_refused',
      details: { slot: 'full' },
    });
    const rows = await dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM reservations WHERE status = 'held'`,
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('come back when a hold runs out, without a sweep', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 2);

    await reservations.hold(caller(GUEST), BUSINESS, hold(), NOW);
    const later = new Date(NOW.getTime() + 6 * 60_000);
    await expect(
      reservations.hold(caller(OTHER_GUEST), BUSINESS, hold(), later),
    ).resolves.toMatchObject({ status: 'held' });
  });
});

describe('one room, two books', () => {
  it('refuses a venue booking the restaurant’s tables have filled', async () => {
    venueCapacity = 10;
    await settings();
    await dinnerShift();
    await area('Dining room', 10);
    const held = await reservations.hold(caller(GUEST), BUSINESS, hold({ partySize: 8 }), NOW);
    await reservations.confirm(caller(GUEST), held.id, confirm(), NOW);

    const booking = await bookings.insert({
      eventId: EVENT,
      businessId: BUSINESS,
      slotStart: at('19:30'),
      slotEnd: at('21:00'),
      partySize: 4,
      preorder: [],
    });

    await expect(
      venueBookings.decide(BUSINESS, booking.id, 'accept', {}, HOST, NOW),
    ).rejects.toMatchObject({ reason: 'capacity', details: { reserved: 8 } });
  });

  it('refuses a table the accepted venue booking has filled', async () => {
    venueCapacity = 10;
    await settings();
    await dinnerShift();
    await area('Dining room', 10);

    const booking = await bookings.insert({
      eventId: EVENT,
      businessId: BUSINESS,
      slotStart: at('18:30'),
      slotEnd: at('21:30'),
      partySize: 9,
      preorder: [],
    });
    await venueBookings.decide(BUSINESS, booking.id, 'accept', {}, HOST, NOW);

    await expect(
      reservations.hold(caller(GUEST), BUSINESS, hold({ partySize: 2 }), NOW),
    ).rejects.toMatchObject({ reason: 'slot_refused', details: { slot: 'full' } });
    await expect(
      reservations.hold(caller(GUEST), BUSINESS, hold({ partySize: 1 }), NOW),
    ).resolves.toMatchObject({ status: 'held' });
    // And the page offers nothing it would then refuse.
    const slots = await availability.availability(BUSINESS, '2026-06-16', 2, {}, NOW);
    expect(slots.slots.map((slot) => slot.startsAt)).not.toContain(at('19:00').toISOString());
    expect(slots.slots.map((slot) => slot.startsAt)).toContain(at('21:30').toISOString());
  });
});

describe('the book', () => {
  it('keeps a guest’s record at this restaurant, by account and by number', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 20);

    // A visit, a no-show and a late cancellation, all the same guest.
    const first = await reservations.hold(
      caller(GUEST),
      BUSINESS,
      hold({ startsAt: at('18:00').toISOString() }),
      NOW,
    );
    await reservations.confirm(caller(GUEST), first.id, confirm(), NOW);
    await reservations.hostAction(BUSINESS, first.id, 'seat', null, HOST, at('18:05'));
    await reservations.hostAction(BUSINESS, first.id, 'complete', null, HOST, at('20:00'));

    const second = await reservations.hold(
      caller(GUEST),
      BUSINESS,
      hold({ startsAt: at('18:15').toISOString() }),
      NOW,
    );
    await reservations.confirm(caller(GUEST), second.id, confirm(), NOW);
    await reservations.hostAction(BUSINESS, second.id, 'no_show', null, HOST, at('18:40'));

    const third = await reservations.hold(
      caller(GUEST),
      BUSINESS,
      hold({ startsAt: at('18:30').toISOString() }),
      NOW,
    );
    await reservations.confirm(caller(GUEST), third.id, confirm(), NOW);
    await reservations.cancelOwn(GUEST, third.id, at('18:00'));

    const book = await reservations.listForBusiness(BUSINESS, {}, { limit: 20, offset: 0 });
    expect(book.items[0]?.guestHistory).toEqual({ visits: 1, noShows: 1, lateCancels: 1 });
    expect(book.items[0]?.guestPhone).toBe('+447700900123');
    // The fee the policy fixed on the row, recorded and not charged.
    expect(book.items.map((row) => row.feeDueMinor).toSorted()).toEqual([0, 2000, 4000]);
  });

  it('counts a booking link’s bookings', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 20);
    const link = await store.insertLink({
      businessId: BUSINESS,
      code: 'AbCdEfGhIj',
      label: 'Instagram',
      source: 'instagram',
      createdBy: HOST,
    });

    const held = await reservations.hold(
      caller(GUEST),
      BUSINESS,
      hold({ linkCode: link.code }),
      NOW,
    );
    expect((await store.linksOf(BUSINESS))[0]?.reservations).toBe(0);
    await reservations.confirm(caller(GUEST), held.id, confirm(), NOW);
    expect((await store.linksOf(BUSINESS))[0]?.reservations).toBe(1);
  });
});

describe('the line', () => {
  it('allows one live entry per account and per number, by index', async () => {
    await settings();
    await waitlist.join(appJoin(GUEST), BUSINESS, join(), NOW);

    await expect(waitlist.join(appJoin(GUEST), BUSINESS, join(), NOW)).rejects.toMatchObject({
      reason: 'already_waiting',
    });
    // The index is the last word, whatever the service checked.
    await expect(
      dataSource.query(
        `INSERT INTO waitlist_parties (business_id, user_id, source, party_size, guest_name,
                                       guest_phone_encrypted, guest_phone_index, joined_at)
         VALUES ($1, $2, 'app', 2, 'Ada', '\\x00'::bytea, 'idx:+447700900123', now())`,
        [BUSINESS, GUEST],
      ),
    ).rejects.toThrow(/waitlist_parties_live_user_key/u);

    // The same number with no account is refused by the other index.
    await expect(
      dataSource.query(
        `INSERT INTO waitlist_parties (business_id, source, party_size, guest_name,
                                       guest_phone_encrypted, guest_phone_index, joined_at)
         VALUES ($1, 'kiosk', 2, 'Ada', '\\x00'::bytea, 'idx:+447700900123', now())`,
        [BUSINESS],
      ),
    ).rejects.toThrow(/waitlist_parties_live_phone_key/u);

    // A party that left makes room for the next.
    const live = (await store.activeParties(BUSINESS))[0];
    await waitlist.hostAction(BUSINESS, live?.id as string, 'seat', HOST, at('19:00'));
    await expect(waitlist.join(appJoin(GUEST), BUSINESS, join(), NOW)).resolves.toMatchObject({
      party: { position: 1 },
    });
  });

  it('keeps its order, tells the new head once, and times a table out', async () => {
    await settings();
    const first = await waitlist.join(appJoin(GUEST), BUSINESS, join(), NOW);
    const second = await waitlist.join(
      appJoin(null),
      BUSINESS,
      join({ phone: '+447700900456' }),
      new Date(NOW.getTime() + 60_000),
    );
    expect(second.party.position).toBe(2);
    notifications.trigger.mockClear();

    const notified = await waitlist.notifyNext(BUSINESS, null, HOST, at('19:00'));
    expect(notified.id).toBe(first.party.id);
    const told = notifications.trigger.mock.calls.map(
      ([trigger]) => (trigger as { templateKey: string }).templateKey,
    );
    expect(told).toEqual(['business.table_ready', 'business.waitlist_ready']);

    await expect(
      waitlist.expireClaim(
        { partyId: first.party.id, notifiedAt: at('19:00').toISOString() },
        at('19:11'),
      ),
    ).resolves.toBe('no_show');
    const row = await store.findParty(first.party.id);
    expect(row).toMatchObject({ status: 'no_show' });
    expect(row?.closedAt).not.toBeNull();

    // The second party is now first, and the pace is measured from real seatings.
    const line = await waitlist.listForBusiness(BUSINESS, at('19:12'));
    expect(line.find((party) => party.id === second.party.id)).toMatchObject({ position: 1 });
  });
});

describe('the database’s own rules', () => {
  it.each([
    [
      'a held booking with no expiry',
      `INSERT INTO reservations (business_id, code, status, source, starts_at, ends_at, party_size, policy)
       VALUES ($1, 'ABC2D3', 'held', 'app', now(), now() + interval '1 hour', 2, '{}'::jsonb)`,
      /reservations_hold_check/u,
    ],
    [
      'a cancelled booking with nobody cancelling it',
      `INSERT INTO reservations (business_id, code, status, source, starts_at, ends_at, party_size, policy)
       VALUES ($1, 'ABC2D4', 'cancelled', 'app', now(), now() + interval '1 hour', 2, '{}'::jsonb)`,
      /reservations_cancelled_check/u,
    ],
    [
      'a fee with no currency',
      `INSERT INTO reservations (business_id, code, status, source, starts_at, ends_at, party_size, policy, fee_due_minor)
       VALUES ($1, 'ABC2D5', 'completed', 'app', now(), now() + interval '1 hour', 2, '{}'::jsonb, 500)`,
      /reservations_fee_check/u,
    ],
    [
      'a booking that ends before it starts',
      `INSERT INTO reservations (business_id, code, status, source, starts_at, ends_at, party_size, policy)
       VALUES ($1, 'ABC2D6', 'completed', 'app', now(), now() - interval '1 hour', 2, '{}'::jsonb)`,
      /reservations_slot_check/u,
    ],
    [
      'a status nothing catalogues',
      `INSERT INTO reservations (business_id, code, status, source, starts_at, ends_at, party_size, policy)
       VALUES ($1, 'ABC2D7', 'pencilled', 'app', now(), now() + interval '1 hour', 2, '{}'::jsonb)`,
      /reservations_status_check/u,
    ],
    [
      'a waitlist party closed while still waiting',
      `INSERT INTO waitlist_parties (business_id, source, status, party_size, guest_name, joined_at, closed_at)
       VALUES ($1, 'host', 'waiting', 2, 'Ada', now(), now())`,
      /waitlist_parties_closed_check/u,
    ],
  ])('refuses %s', async (_case, sql, constraint) => {
    await expect(dataSource.query(sql, [BUSINESS])).rejects.toThrow(constraint);
  });

  it('allows one code per business, and the same code at another', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 20);
    const held = await reservations.hold(caller(GUEST), BUSINESS, hold(), NOW);
    const row = await store.findReservation(held.id);

    await expect(
      dataSource.query(
        `INSERT INTO reservations (business_id, code, status, source, starts_at, ends_at, party_size, policy)
         VALUES ($1, $2, 'completed', 'app', now(), now() + interval '1 hour', 2, '{}'::jsonb)`,
        [BUSINESS, row?.code],
      ),
    ).rejects.toThrow(/reservations_code_key/u);
    await expect(
      dataSource.query(
        `INSERT INTO reservations (business_id, code, status, source, starts_at, ends_at, party_size, policy)
         VALUES ($1, $2, 'completed', 'app', now(), now() + interval '1 hour', 2, '{}'::jsonb)`,
        [OTHER_BUSINESS, row?.code],
      ),
    ).resolves.toBeDefined();
  });
});

describe('the store’s own SQL', () => {
  it('filters and pages the book, and answers one code per business', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 40);
    for (const time of ['18:00', '19:00', '20:00']) {
      const held = await reservations.hold(
        caller(GUEST),
        BUSINESS,
        hold({ startsAt: at(time).toISOString() }),
        NOW,
      );
      if (time !== '20:00') await reservations.confirm(caller(GUEST), held.id, confirm(), NOW);
    }

    await expect(
      store.listReservations({ businessId: BUSINESS }, { limit: 2, offset: 0 }),
    ).resolves.toMatchObject({ total: 3 });
    const page = await store.listReservations({ businessId: BUSINESS }, { limit: 2, offset: 2 });
    expect(page.items).toHaveLength(1);
    await expect(
      store.listReservations({ businessId: BUSINESS, status: 'held' }, { limit: 10, offset: 0 }),
    ).resolves.toMatchObject({ total: 1 });
    // A range is an overlap, not a containment: every booking running through
    // it counts (the 18:00 and the 19:00 both still have the table at 19:30)…
    await expect(
      store.listReservations(
        { businessId: BUSINESS, from: at('19:30'), to: at('19:45') },
        { limit: 10, offset: 0 },
      ),
    ).resolves.toMatchObject({ total: 2 });
    // …and one that has finished, or has not started, does not.
    await expect(
      store.listReservations(
        { businessId: BUSINESS, from: at('21:30'), to: at('21:45') },
        { limit: 10, offset: 0 },
      ),
    ).resolves.toMatchObject({ total: 1 });
    await expect(store.reservationsOfUser(GUEST, { limit: 10, offset: 0 })).resolves.toMatchObject({
      total: 3,
    });

    const first = (await store.listReservations({}, { limit: 1, offset: 0 })).items[0];
    await expect(store.findByCode(BUSINESS, first?.code as string)).resolves.toMatchObject({
      id: first?.id,
    });
    await expect(store.findByCode(OTHER_BUSINESS, first?.code as string)).resolves.toBeNull();
    await store.transaction(async (manager) => {
      await expect(store.isCodeTaken(BUSINESS, first?.code as string, manager)).resolves.toBe(true);
      await expect(store.isCodeTaken(BUSINESS, 'ZZZZZZ', manager)).resolves.toBe(false);
    });
    // The sweep's page is bounded and ordered by what lapsed first.
    await expect(store.lapsedHolds(new Date(NOW.getTime() + 60 * 60_000), 1)).resolves.toHaveLength(
      1,
    );
  });

  it('replaces shifts and areas the way each is meant to be replaced', async () => {
    await settings();
    const mainId = await area('Dining room', 20);
    await store.transaction(async (manager) => {
      await store.replaceShifts(
        BUSINESS,
        [
          {
            name: 'Lunch',
            windows: { '2': [{ opens: '12:00', closes: '15:00' }] },
            intervalMinutes: 30,
            maxParty: 4,
            active: true,
          },
          {
            name: 'Dinner',
            windows: { '2': [{ opens: '18:00', closes: '22:00' }] },
            intervalMinutes: null,
            maxParty: null,
            active: true,
          },
        ],
        manager,
      );
    });
    const shifts = await store.shiftsOf(BUSINESS);
    expect(shifts.map((shift) => shift.name)).toEqual(['Lunch', 'Dinner']);

    await store.transaction(async (manager) => {
      await store.replaceShifts(
        BUSINESS,
        [
          {
            id: shifts[0]?.id,
            name: 'Brunch',
            windows: {},
            intervalMinutes: null,
            maxParty: null,
            active: false,
          },
        ],
        manager,
      );
    });
    // The one kept was updated in place; the other is gone — nothing points at a shift.
    await expect(store.shiftsOf(BUSINESS)).resolves.toMatchObject([
      { id: shifts[0]?.id, name: 'Brunch', active: false },
    ]);

    await store.transaction(async (manager) => {
      await store.replaceAreas(
        BUSINESS,
        [
          {
            id: mainId,
            name: 'Dining room',
            covers: 30,
            minParty: 2,
            maxParty: 8,
            sortOrder: 1,
            active: true,
          },
        ],
        manager,
      );
      await store.replaceAreas(
        BUSINESS,
        [{ name: 'Patio', covers: 6, minParty: 1, maxParty: 4, sortOrder: 0, active: true }],
        manager,
      );
    });
    const areas = await store.areasOf(BUSINESS);
    // The area left out was retired, not deleted: a booking still names it.
    expect(areas.map((row) => [row.name, row.active])).toEqual([
      ['Patio', true],
      ['Dining room', false],
    ]);
  });

  it('keeps a kiosk’s token, its last-seen and its revocation', async () => {
    const kiosk = await store.insertKiosk({
      businessId: BUSINESS,
      name: 'Front desk',
      locale: 'en',
      languages: ['es'],
      tokenHash: 'hash-1',
      createdBy: HOST,
    });
    await expect(store.kioskByTokenHash('hash-1')).resolves.toMatchObject({ id: kiosk.id });
    await store.touchKiosk(kiosk.id, NOW);
    await expect(store.kiosksOf(BUSINESS)).resolves.toMatchObject([{ lastSeenAt: NOW }]);
    await expect(store.listKiosks({ limit: 10, offset: 0 })).resolves.toMatchObject({ total: 1 });

    await expect(store.revokeKiosk(BUSINESS, kiosk.id, NOW)).resolves.toBe(true);
    // Revoking twice, or another business revoking it, changes nothing.
    await expect(store.revokeKiosk(BUSINESS, kiosk.id, NOW)).resolves.toBe(false);
    await expect(store.revokeKiosk(OTHER_BUSINESS, kiosk.id, NOW)).resolves.toBe(false);
  });

  it('stops intake, filters the line and replaces only a link a party was given', async () => {
    await settings();
    await store.closeIntake(BUSINESS, { accepting: false, waitlistOpen: false }, HOST);
    await expect(store.settingsOf(BUSINESS)).resolves.toMatchObject({
      accepting: false,
      waitlistOpen: false,
      updatedBy: HOST,
    });
    const saved = await store.settingsOf(BUSINESS);
    await store.putSettings(BUSINESS, { ...(saved as object), waitlistOpen: true } as never, HOST);

    const account = await waitlist.join(appJoin(GUEST), BUSINESS, join(), NOW);
    const walkIn = await waitlist.join(
      appJoin(null),
      BUSINESS,
      join({ phone: '+447700900456' }),
      new Date(NOW.getTime() + 60_000),
    );
    await waitlist.hostAction(BUSINESS, account.party.id, 'remove', HOST, at('19:00'));

    await expect(
      store.listParties({ businessId: BUSINESS, status: 'waiting' }, { limit: 10, offset: 0 }),
    ).resolves.toMatchObject({ total: 1 });
    // Closed a while ago, so the front of house's window leaves it out.
    await expect(
      store.listParties(
        { businessId: BUSINESS, closedSince: at('20:00') },
        { limit: 10, offset: 0 },
      ),
    ).resolves.toMatchObject({ total: 1 });
    await expect(store.partiesOfUser(GUEST)).resolves.toHaveLength(1);

    // An account's party never had a bearer link, so nothing replaces one.
    await store.updatePartyToken(account.party.id, 'hash-new');
    expect((await store.findParty(account.party.id))?.statusTokenHash).toBeNull();
    await store.updatePartyToken(walkIn.party.id, 'hash-new');
    expect((await store.findParty(walkIn.party.id))?.statusTokenHash).toBe('hash-new');
  });
});

describe('erasure (AUTH-6)', () => {
  it('cancels what is ahead, forgets the person and deletes their place in a line', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 20);

    const past = await reservations.hold(
      caller(GUEST),
      BUSINESS,
      hold({ startsAt: at('18:00').toISOString() }),
      NOW,
    );
    await reservations.confirm(caller(GUEST), past.id, confirm(), NOW);
    await reservations.hostAction(BUSINESS, past.id, 'seat', null, HOST, at('18:05'));
    await reservations.hostAction(BUSINESS, past.id, 'complete', null, HOST, at('20:00'));

    const ahead = await reservations.hold(
      caller(GUEST),
      BUSINESS,
      hold({ startsAt: at('20:30').toISOString() }),
      NOW,
    );
    await reservations.confirm(caller(GUEST), ahead.id, confirm(), NOW);
    await waitlist.join(appJoin(GUEST), BUSINESS, join(), NOW);
    await store.insertLink({
      businessId: BUSINESS,
      code: 'ZzZzZzZzZz',
      label: 'Site',
      source: 'website',
      createdBy: GUEST,
    });

    const exported = await erasure.exportFor(GUEST);
    expect(exported.reservations).toHaveLength(2);
    expect(exported.waitlistParties).toHaveLength(1);

    const outcome = await erasure.erase(GUEST, at('21:00'));
    expect(outcome).toEqual({ removed: { postgres: 1 }, retained: { postgres: 3 } });

    const rows = await dataSource.query<
      {
        status: string;
        user_id: string | null;
        guest_name: string | null;
        guest_phone_index: string | null;
      }[]
    >(`SELECT status, user_id, guest_name, guest_phone_index FROM reservations ORDER BY starts_at`);
    expect(rows).toEqual([
      { status: 'completed', user_id: null, guest_name: null, guest_phone_index: null },
      { status: 'cancelled', user_id: null, guest_name: null, guest_phone_index: null },
    ]);
    expect(await store.waitlistRowsOfUser(GUEST)).toEqual([]);
    const link = (await store.linksOf(BUSINESS))[0];
    expect(link?.row.createdBy).toBeNull();
  });
});

describe('a refusal is not a rollback', () => {
  it('keeps the expiry it settled before refusing a lapsed hold (the P58 rule)', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 20);
    const held = await reservations.hold(caller(GUEST), BUSINESS, hold(), NOW);

    const later = new Date(NOW.getTime() + 10 * 60_000);
    await expect(
      reservations.confirm(caller(GUEST), held.id, confirm(), later),
    ).rejects.toBeInstanceOf(RestaurantRejectedError);

    const rows = await dataSource.query<{ status: string }[]>(
      `SELECT status FROM reservations WHERE id = $1`,
      [held.id],
    );
    expect(rows[0]?.status).toBe('expired');
  });
});

describe('the guest experience survey (P85d · `REV-3`)', () => {
  /** Book, confirm and work a table through to a completed visit. */
  async function visit(): Promise<string> {
    await settings();
    await dinnerShift();
    await area('Dining room', 20);
    const held = await reservations.hold(caller(GUEST), BUSINESS, hold(), NOW);
    await reservations.confirm(caller(GUEST), held.id, confirm(), NOW);
    for (const action of ['arrive', 'seat', 'complete'] as const) {
      await reservations.hostAction(BUSINESS, held.id, action, null, HOST, at('21:00'));
    }
    return held.id;
  }

  function job(reservationId: string) {
    return { reservationId, closedAt: at('21:00').toISOString() };
  }

  it('sends one survey per visit, and a redelivered job inserts nothing (the UNIQUE)', async () => {
    const reservationId = await visit();
    await expect(surveys.send(job(reservationId), at('23:00'))).resolves.toBe('sent');
    await expect(surveys.send(job(reservationId), at('23:00'))).resolves.toBe('already');

    const rows = await dataSource.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM guest_surveys WHERE reservation_id = $1`,
      [reservationId],
    );
    expect(rows[0]?.count).toBe('1');
    // One SMS, with the link; a second job texts nothing.
    const sent = notifications.trigger.mock.calls.filter(
      ([trigger]) => (trigger as { templateKey: string }).templateKey === 'business.guest_survey',
    );
    expect(sent).toHaveLength(1);
  });

  it('records the answer, then refuses a second one and a lapsed link', async () => {
    const reservationId = await visit();
    await surveys.send(job(reservationId), at('21:30'));
    const url = notifications.trigger.mock.calls
      .map(([trigger]) => trigger as { templateKey: string; variables: Record<string, string> })
      .findLast((trigger) => trigger.templateKey === 'business.guest_survey')?.variables[
      'surveyUrl'
    ] as string;
    const token = new URL(url).searchParams.get('t') ?? '';

    const answer = {
      ratings: { food: 5, drinks: 4, service: 3, staff: 5 },
      nps: 10,
      answers: [],
      comment: 'Lovely evening.',
    };
    await expect(surveys.answerByToken(token, answer, at('22:00'))).resolves.toMatchObject({
      status: 'answered',
    });
    await expect(surveys.answerByToken(token, answer, at('22:00'))).rejects.toMatchObject({
      reason: 'survey_answered',
    });

    const dashboard = await surveys.dashboardFor(BUSINESS, at('22:00'));
    expect(dashboard.figures.responses).toBe(1);
    expect(dashboard.figures.nps).toMatchObject({ promoters: 1, score: 100 });
    expect(dashboard.figures.aspects.find((a) => a.aspect === 'service')?.average).toBe(3);
    // No prompt is registered, so the comment is counted but never labelled.
    expect(dashboard.figures.sentiment).toEqual({
      positive: 0,
      neutral: 0,
      negative: 0,
      unscored: 1,
    });
    expect(dashboard.summary).toBeNull();
  });

  it('refuses the three rows the schema refuses, in the database', async () => {
    const reservationId = await visit();
    await surveys.send(job(reservationId), at('21:30'));
    const [row] = await dataSource.query<{ id: string }[]>(`SELECT id FROM guest_surveys`);
    const id = row?.id as string;

    // An unanswered survey may not carry answers.
    await expect(
      dataSource.query(`UPDATE guest_surveys SET nps = 8 WHERE id = $1`, [id]),
    ).rejects.toThrow(/guest_surveys_unanswered_check/u);
    // `answered` and `answered_at` are one fact.
    await expect(
      dataSource.query(`UPDATE guest_surveys SET status = 'answered' WHERE id = $1`, [id]),
    ).rejects.toThrow(/guest_surveys_answered_check/u);
    // A sentiment outside the catalogue, and one with nothing to be about.
    await dataSource.query(
      `UPDATE guest_surveys
          SET status = 'answered', answered_at = now(), comment = 'ok' WHERE id = $1`,
      [id],
    );
    await expect(
      dataSource.query(`UPDATE guest_surveys SET sentiment = 'delighted' WHERE id = $1`, [id]),
    ).rejects.toThrow(/guest_surveys_sentiment_check/u);
    await expect(
      dataSource.query(
        `UPDATE guest_surveys SET sentiment = 'positive', comment = NULL WHERE id = $1`,
        [id],
      ),
    ).rejects.toThrow(/guest_surveys_sentiment_comment_check/u);
  });

  it('takes its survey with the booking it was about', async () => {
    const reservationId = await visit();
    await surveys.send(job(reservationId), at('21:30'));
    await dataSource.query(`DELETE FROM reservations WHERE id = $1`, [reservationId]);
    const rows = await dataSource.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM guest_surveys`,
    );
    expect(rows[0]?.count).toBe('0');
  });

  it('erasure keeps the venue’s ratings and takes the guest’s words', async () => {
    const reservationId = await visit();
    await surveys.send(job(reservationId), at('21:30'));
    await dataSource.query(
      `UPDATE guest_surveys
          SET status = 'answered', answered_at = now(), ratings = '{"food": 5}'::jsonb,
              nps = 9, comment = 'Wonderful.', sentiment = 'positive', sentiment_score = 0.9`,
    );

    await erasure.erase(GUEST);
    const rows = await dataSource.query<
      { user_id: string | null; comment: string | null; sentiment: string | null; nps: number }[]
    >(`SELECT user_id, comment, sentiment, nps FROM guest_surveys`);
    expect(rows[0]).toMatchObject({ user_id: null, comment: null, sentiment: null, nps: 9 });
  });
});

/*
 * ---------------------------------------------------------------------------
 * P97a · `RST-2` — the Guest Manager's floor (ADR-130)
 * ---------------------------------------------------------------------------
 */

/** A floor store whose read of a table's commitments pauses once — a forced overlap. */
class PausingFloorStore extends GuestManagerStore {
  pauses = 0;

  override async assignmentsOfTables(
    ...args: Parameters<GuestManagerStore['assignmentsOfTables']>
  ): ReturnType<GuestManagerStore['assignmentsOfTables']> {
    const rows = await super.assignmentsOfTables(...args);
    if (this.pauses > 0) {
      this.pauses -= 1;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return rows;
  }
}

function floorServices(withFloor: GuestManagerStore = floorStore) {
  const config = {
    get: async (key: string) => {
      if (!(key in CONFIG)) throw new Error(`no config for ${key}`);
      return CONFIG[key];
    },
  };
  const capabilities = {
    facts: async (businessId: string) => facts(businessId),
    allows: async () => true,
    assertGuestManager: async () => undefined,
  };
  const commitments = new TableCommitments(withFloor, store, bookings);
  return {
    floor: new FloorService(
      withFloor,
      store,
      commitments,
      capabilities as never,
      { can: async (userId: string) => userId === HOST } as never,
      config as never,
    ),
    seating: new SeatingService(
      withFloor,
      store,
      commitments,
      reservations,
      waitlist,
      capabilities as never,
      config as never,
      operationsStore,
      new PosRegistry(config as never),
    ),
  };
}

describe('the Guest Manager’s floor (P97a · RST-2)', () => {
  async function room(covers = 10) {
    await settings({ durations: [{ maxParty: 8, minutes: 120 }] });
    await dinnerShift();
    const areaId = await area('Dining room', covers);
    const { floor } = floorServices();
    const plan = await floor.createPlan(BUSINESS, { name: 'Main', width: 1000, height: 600 }, HOST);
    const table = (label: string, maxCovers: number, x: number) =>
      floor.createTable(BUSINESS, {
        floorPlanId: plan.id,
        label,
        maxCovers,
        shape: 'square',
        x,
        y: 0,
        width: 60,
        height: 60,
        areaId,
      });
    return { areaId, plan, table };
  }

  async function phoneBooking(partySize: number, startsAt: Date) {
    return reservations.hostCreate(
      BUSINESS,
      {
        startsAt: startsAt.toISOString(),
        partySize,
        areaId: null,
        guaranteeArea: false,
        guestName: 'Grace',
        phone: '+447700900777',
        email: null,
        specialRequests: null,
      },
      HOST,
      NOW,
    );
  }

  it('reads the floor back from the real rows: a seating, its tables, their status', async () => {
    const { table } = await room();
    const t1 = await table('T1', 4, 0);
    const t2 = await table('T2', 4, 100);
    const { floor, seating } = floorServices();

    const seated = await seating.seat(
      BUSINESS,
      { tableIds: [t1.id, t2.id], party: { kind: 'walk_in', partySize: 6 } },
      HOST,
      at('18:00'),
    );
    const state = await floor.floor(BUSINESS, at('18:00'));
    expect(state.seatings).toEqual([
      expect.objectContaining({
        id: seated.id,
        partyKind: 'walk_in',
        tableIds: [t1.id, t2.id].toSorted(),
        expectedEndAt: at('20:00').toISOString(),
      }),
    ]);
    expect(state.tables.map((row) => [row.status, row.seatingId])).toEqual([
      ['seated', seated.id],
      ['seated', seated.id],
    ]);
    expect(state.courseStatuses).toEqual(['ordered', 'mains', 'paid']);

    await seating.course(BUSINESS, seated.id, { courseStatus: 'mains' });
    const cleared = await seating.clear(BUSINESS, seated.id, {}, HOST, at('19:30'));
    expect(cleared).toMatchObject({ courseStatus: 'mains', clearedAt: at('19:30').toISOString() });
    const after = await floor.floor(BUSINESS, at('19:30'));
    expect(after.tables.map((row) => [row.status, row.seatingId])).toEqual([
      ['cleaning', null],
      ['cleaning', null],
    ]);
  });

  it('takes a seated walk-in’s covers from its area until it is expected to leave (q535)', async () => {
    const { areaId, table } = await room(10);
    const big = await table('T1', 8, 0);
    const { seating } = floorServices();

    const walkIn = await seating.seat(
      BUSINESS,
      { tableIds: [big.id], party: { kind: 'walk_in', partySize: 8 } },
      HOST,
      at('18:00'),
    );
    // Real holdings through real SQL: eight of the ten covers are sitting down.
    const fourAt = () =>
      reservations.hostCreate(
        BUSINESS,
        {
          startsAt: at('18:15').toISOString(),
          partySize: 4,
          areaId,
          guaranteeArea: true,
          guestName: 'Late',
          phone: '+447700900555',
          email: null,
          specialRequests: null,
        },
        HOST,
        at('18:00'),
      );
    await expect(fourAt()).rejects.toBeInstanceOf(RestaurantRejectedError);
    await seating.clear(BUSINESS, walkIn.id, {}, HOST, at('18:05'));
    await expect(fourAt()).resolves.toMatchObject({ areaId });
  });

  it('seats a booking and completes it on clearing, in the rows', async () => {
    const { table } = await room();
    const t1 = await table('T1', 4, 0);
    const booking = await phoneBooking(2, at('19:00'));
    const { seating } = floorServices();

    const seated = await seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'reservation', reservationId: booking.id } },
      HOST,
      at('19:00'),
    );
    let rows = await dataSource.query<{ status: string }[]>(
      `SELECT status FROM reservations WHERE id = $1`,
      [booking.id],
    );
    expect(rows[0]?.status).toBe('seated');
    await seating.clear(BUSINESS, seated.id, { nextStatus: 'available' }, HOST, at('20:30'));
    rows = await dataSource.query(`SELECT status FROM reservations WHERE id = $1`, [booking.id]);
    expect(rows[0]?.status).toBe('completed');
  });

  it('sets a table aside for exactly one of two overlapping bookings asking at once', async () => {
    const { table } = await room();
    const t1 = await table('T1', 4, 0);
    const seven = await phoneBooking(2, at('19:00'));
    const quarterPast = await phoneBooking(2, at('19:15'));

    const pausing = new PausingFloorStore(dataSource);
    pausing.pauses = 1;
    const racing = floorServices(pausing).seating;
    const outcomes = await Promise.allSettled([
      racing.assign(
        BUSINESS,
        { subjectType: 'reservation', subjectId: seven.id, tableIds: [t1.id] },
        HOST,
        NOW,
      ),
      (async () => {
        // Start the second while the first is inside its paused read.
        await new Promise((resolve) => setTimeout(resolve, 100));
        return racing.assign(
          BUSINESS,
          { subjectType: 'reservation', subjectId: quarterPast.id, tableIds: [t1.id] },
          HOST,
          NOW,
        );
      })(),
    ]);

    // The invariant, not the scheduler: the table is set aside for one booking.
    const rows = await dataSource.query<{ subject_id: string }[]>(
      `SELECT subject_id FROM table_assignments WHERE table_id = $1`,
      [t1.id],
    );
    expect(rows).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.find((outcome) => outcome.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason).toMatchObject({
      reason: 'table_refused',
      details: { refusal: 'overlap' },
    });
  });

  it('sets a room aside for an accepted venue booking, and frees it when the booking is declined', async () => {
    const { plan, table } = await room();
    await table('P1', 4, 0);
    await table('P2', 4, 100);
    const [booking] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO venue_bookings (event_id, business_id, slot_start, slot_end, party_size, status,
                                   capacity_blocked, decided_by, decided_at)
       VALUES ($1, $2, $3, $4, 30, 'accepted', true, $5, now()) RETURNING id`,
      [EVENT, BUSINESS, at('18:00'), at('23:00'), HOST],
    );
    const { seating } = floorServices();

    const assigned = await seating.assign(
      BUSINESS,
      { subjectType: 'venue_booking', subjectId: booking!.id, floorPlanId: plan.id },
      HOST,
      NOW,
    );
    expect(assigned).toHaveLength(2);
    expect(assigned[0]).toMatchObject({
      startsAt: at('18:00').toISOString(),
      endsAt: at('23:00').toISOString(),
      partySize: 30,
    });

    await dataSource.query(
      `UPDATE venue_bookings SET status = 'declined', capacity_blocked = false WHERE id = $1`,
      [booking!.id],
    );
    // Nothing deleted the links; the owner simply no longer answers for them.
    expect(await seating.assignments(BUSINESS, {}, NOW)).toEqual([]);
  });

  it('refuses the rows the schemas refuse', async () => {
    const { plan, table } = await room();
    const t1 = await table('T1', 4, 0);
    await expect(
      dataSource.query(`UPDATE restaurant_tables SET status = 'reserved' WHERE id = $1`, [t1.id]),
    ).rejects.toThrow(/restaurant_tables_status_check/u);
    await expect(
      dataSource.query(
        `UPDATE restaurant_tables SET status = 'seated', archived_at = now() WHERE id = $1`,
        [t1.id],
      ),
    ).rejects.toThrow(/restaurant_tables_archived_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO table_seatings (business_id, party_kind, waitlist_party_id, party_size, seated_at)
         VALUES ($1, 'walk_in', NULL, 0, now())`,
        [BUSINESS],
      ),
    ).rejects.toThrow(/table_seatings_party_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO restaurant_tables (business_id, floor_plan_id, label, max_covers, shape, x, y, width, height)
         VALUES ($1, $2, 't1', 2, 'round', 0, 0, 10, 10)`,
        [BUSINESS, plan.id],
      ),
    ).rejects.toThrow(/restaurant_tables_live_label_key/u);

    // One open seating per table, whatever the services do.
    const { seating } = floorServices();
    await seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      NOW,
    );
    const [other] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO table_seatings (business_id, party_kind, party_size, seated_at)
       VALUES ($1, 'walk_in', 2, now()) RETURNING id`,
      [BUSINESS],
    );
    await expect(
      dataSource.query(`INSERT INTO table_seating_tables (seating_id, table_id) VALUES ($1, $2)`, [
        other!.id,
        t1.id,
      ]),
    ).rejects.toThrow(/table_seating_tables_open_key/u);
  });

  it('erasure forgets who worked the floor and keeps a seated waitlist party as a count', async () => {
    const { table } = await room();
    const t1 = await table('T1', 4, 0);
    const { floor, seating } = floorServices();
    await floor.createSection(BUSINESS, { name: 'Window', colour: '#112233', staffUserId: HOST });
    const joined = await waitlist.join(appJoin(GUEST), BUSINESS, join(), NOW);
    const seated = await seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'waitlist', partyId: joined.party.id } },
      HOST,
      NOW,
    );

    await erasure.erase(HOST);
    const sections = await dataSource.query<{ staff_user_id: string | null }[]>(
      `SELECT staff_user_id FROM table_sections`,
    );
    expect(sections).toEqual([{ staff_user_id: null }]);
    const seatedBy = await dataSource.query<{ seated_by: string | null }[]>(
      `SELECT seated_by FROM table_seatings WHERE id = $1`,
      [seated.id],
    );
    expect(seatedBy).toEqual([{ seated_by: null }]);

    await erasure.erase(GUEST);
    const kept = await dataSource.query<{ waitlist_party_id: string | null; party_size: number }[]>(
      `SELECT waitlist_party_id, party_size FROM table_seatings WHERE id = $1`,
      [seated.id],
    );
    expect(kept).toEqual([{ waitlist_party_id: null, party_size: 2 }]);
  });
});

/*
 * ---------------------------------------------------------------------------
 * P97b · RST-2 — everything around the floor, over the rows P97a's floor writes
 * ---------------------------------------------------------------------------
 */

const PHONE = '+447700900777';

function aroundFloor() {
  const config = {
    get: async (key: string) => {
      if (!(key in CONFIG)) throw new Error(`no config for ${key}`);
      return CONFIG[key];
    },
  };
  const capabilities = {
    flagOn: async () => true,
    facts: async (businessId: string) => facts(businessId),
    allows: async () => true,
    assertGuestManager: async () => undefined,
  };
  const vault = {
    seal: (field: string, value: string) => ({
      envelope: Buffer.from(`${field}:${value}`),
      index: `idx:${value}`,
    }),
    open: (_field: string, envelope: Buffer) => envelope.toString().split(':').slice(1).join(':'),
  };
  const announcer = new RestaurantAnnouncer(
    { publish: async () => ({ id: 'e' }) } as never,
    notifications as never,
    config as never,
  );
  const inbound = new InboundSmsRegistry();
  const pos = new PosRegistry(config as never);
  const guestbook = new GuestbookService(
    operationsStore,
    floorStore,
    store,
    capabilities as never,
    vault as never,
  );
  const texts = new GuestTextsService(
    operationsStore,
    store,
    capabilities as never,
    announcer,
    config as never,
    inbound,
    vault as never,
  );
  texts.onModuleInit();
  const commitments = new TableCommitments(floorStore, store, bookings);
  return {
    guestbook,
    texts,
    inbound,
    toGo: new ToGoService(operationsStore, capabilities as never, announcer, vault as never),
    settings: new GuestManagerSettingsService(
      operationsStore,
      store,
      reservations,
      capabilities as never,
      pos,
      config as never,
    ),
    reports: new GuestManagerReportsService(operationsStore, capabilities as never),
    kiosks: new KioskService(
      store,
      capabilities as never,
      waitlist,
      reservations,
      config as never,
      floorStore,
      commitments,
      guestbook,
    ),
    shifts: new ReservationSettingsService(store, capabilities as never, config as never),
  };
}

describe('around the Guest Manager’s floor (P97b · RST-2)', () => {
  async function room() {
    await settings({ durations: [{ maxParty: 8, minutes: 120 }] });
    await dinnerShift();
    const areaId = await area('Dining room', 12);
    const { floor } = floorServices();
    const plan = await floor.createPlan(BUSINESS, { name: 'Main', width: 1000, height: 600 }, HOST);
    const window = await floor.createSection(BUSINESS, {
      name: 'Window',
      colour: '#112233',
      staffUserId: null,
    });
    const table = (label: string, maxCovers: number, x: number, sectionId: string | null = null) =>
      floor.createTable(BUSINESS, {
        floorPlanId: plan.id,
        label,
        maxCovers,
        shape: 'square',
        x,
        y: 0,
        width: 60,
        height: 60,
        areaId,
        sectionId,
      });
    return { areaId, plan, window, table };
  }

  const byPhone = (
    partySize: number,
    startsAt: Date,
    guestName = 'Grace',
    phone: string | null = PHONE,
  ) =>
    reservations.hostCreate(
      BUSINESS,
      {
        startsAt: startsAt.toISOString(),
        partySize,
        areaId: null,
        guaranteeArea: false,
        guestName,
        phone,
        email: null,
        specialRequests: null,
      },
      HOST,
      NOW,
    );

  it('finds every guest the book has seen, by the same id SQL and TypeScript derive', async () => {
    const { table } = await room();
    const t1 = await table('T1', 4, 0);
    const t2 = await table('T2', 4, 100);
    const { seating } = floorServices();
    const { guestbook } = aroundFloor();

    // Grace, by number: a booking seated at T1 with a visit note, then a walk-up in the line.
    const graceBooking = await byPhone(2, at('19:00'));
    const graceSeat = await seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'reservation', reservationId: graceBooking.id } },
      HOST,
      at('19:00'),
    );
    await guestbook.setVisitNote(BUSINESS, graceSeat.id, { note: 'Prefers the window' });
    await seating.clear(BUSINESS, graceSeat.id, { nextStatus: 'available' }, HOST, at('20:30'));
    const line = await waitlist.join(
      appJoin(null),
      BUSINESS,
      join({ guestName: 'Grace H', phone: PHONE }),
      at('20:40'),
    );
    await seating.seat(
      BUSINESS,
      { tableIds: [t2.id], party: { kind: 'waitlist', partyId: line.party.id } },
      HOST,
      at('20:45'),
    );
    // Ada, by account: a booking she never came to.
    const held = await reservations.hold(
      caller(GUEST),
      BUSINESS,
      hold({ startsAt: at('18:00').toISOString() }),
      NOW,
    );
    const ada = await reservations.confirm(caller(GUEST), held.id, confirm(), NOW);
    await reservations.hostAction(BUSINESS, ada.id, 'no_show', null, HOST, at('18:30'));
    // A hold nobody confirmed is not a guest.
    await reservations.hold(caller(OTHER_GUEST), BUSINESS, hold(), NOW);

    const graceId = guestIdOf(BUSINESS, `phone:idx:${PHONE}`);
    const adaId = guestIdOf(BUSINESS, `user:${GUEST}`);
    const book = await guestbook.list(BUSINESS, {});
    expect(book.total).toBe(2);
    expect(book.items).toEqual([
      expect.objectContaining({
        guestId: graceId,
        name: 'Grace H',
        hasAccount: false,
        history: { visits: 1, noShows: 0, lateCancels: 0 },
        lastSeenAt: at('20:40').toISOString(),
        tags: [],
      }),
      expect.objectContaining({
        guestId: adaId,
        name: 'Ada Lovelace',
        hasAccount: true,
        history: { visits: 0, noShows: 1, lateCancels: 0 },
      }),
    ]);
    expect(
      (await guestbook.list(BUSINESS, { search: 'lovel' })).items.map((g) => g.guestId),
    ).toEqual([adaId]);
    expect((await guestbook.list(BUSINESS, { limit: 1, offset: 1 })).items).toHaveLength(1);

    const grace = await guestbook.get(BUSINESS, graceId);
    expect(grace.visits.map((visit) => [visit.kind, visit.status, visit.visitNote])).toEqual([
      ['waitlist', 'seated', null],
      ['reservation', 'completed', 'Prefers the window'],
    ]);
    await expect(guestbook.get(OTHER_BUSINESS, graceId)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(guestbook.get(BUSINESS, 'f'.repeat(32))).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('keeps tags, a note and a consented address on a real row, and forgets the address', async () => {
    await room();
    const { guestbook } = aroundFloor();
    await byPhone(2, at('19:00'));
    const guestId = guestIdOf(BUSINESS, `phone:idx:${PHONE}`);

    await guestbook.saveProfile(
      BUSINESS,
      guestId,
      { tags: ['VIP', 'Nut allergy'], note: 'Birthday in June' },
      HOST,
    );
    const captured = await guestbook.captureEmail(
      BUSINESS,
      guestId,
      { email: 'grace@example.test', consent: true },
      HOST,
      at('10:00'),
    );
    expect(captured).toMatchObject({
      tags: ['VIP', 'Nut allergy'],
      note: 'Birthday in June',
      email: 'grace@example.test',
      emailConsentAt: at('10:00').toISOString(),
      hasNote: true,
      emailCaptured: true,
    });
    const rows = await dataSource.query<
      { phone_index: string; user_id: string | null; email_encrypted: Buffer }[]
    >(
      `SELECT phone_index, user_id, email_encrypted FROM restaurant_guests WHERE business_id = $1`,
      [BUSINESS],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phone_index: `idx:${PHONE}`, user_id: null });
    // Sealed, never the address in clear.
    expect(rows[0]?.email_encrypted.toString()).toBe('restaurant_guests.email:grace@example.test');

    await expect(guestbook.forgetEmail(BUSINESS, guestId, HOST)).resolves.toMatchObject({
      email: null,
      emailConsentAt: null,
      emailCaptured: false,
      tags: ['VIP', 'Nut allergy'],
    });
    await expect(
      dataSource.query(
        `UPDATE restaurant_guests SET email_consent_at = now() WHERE business_id = $1`,
        [BUSINESS],
      ),
    ).rejects.toMatchObject({ constraint: 'restaurant_guests_email_check' });
  });

  it('threads a reply onto the last text to its number, once per provider message, under a daily cap', async () => {
    await room();
    const { texts, inbound } = aroundFloor();
    const booking = await byPhone(2, at('19:00'));
    const other = await byPhone(4, at('19:30'), 'Hal', '+447700900888');

    await texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: booking.id, body: 'Table by the window?' },
      HOST,
      at('10:00'),
    );
    await texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: other.id, body: 'See you at 19:30' },
      HOST,
      at('10:01'),
    );
    // `dailyCap` is 2 in this suite.
    await expect(
      texts.send(
        BUSINESS,
        { subjectType: 'reservation', subjectId: booking.id, body: 'Third' },
        HOST,
        at('10:02'),
      ),
    ).rejects.toMatchObject({ reason: 'text_limit' });

    const reply = {
      from: PHONE,
      body: 'Yes please',
      providerMessageId: 'SM-grace-1',
      receivedAt: at('10:05'),
    };
    await expect(inbound.dispatch(reply)).resolves.toBe('restaurant.guest_texts');
    await expect(inbound.dispatch(reply)).resolves.toBe('restaurant.guest_texts');
    await expect(
      inbound.dispatch({ ...reply, from: '+447700900999', providerMessageId: 'SM-stranger' }),
    ).resolves.toBeNull();

    const thread = await texts.thread(BUSINESS, {
      subjectType: 'reservation',
      subjectId: booking.id,
    });
    expect(thread.map((row) => [row.direction, row.body])).toEqual([
      ['out', 'Table by the window?'],
      ['in', 'Yes please'],
    ]);
    expect(
      await texts.thread(BUSINESS, { subjectType: 'reservation', subjectId: other.id }),
    ).toHaveLength(1);
    await expect(
      dataSource.query(
        `INSERT INTO guest_texts (business_id, subject_type, subject_id, direction, body, sent_by)
         VALUES ($1, 'reservation', $2, 'in', 'x', $3)`,
        [BUSINESS, booking.id, HOST],
      ),
    ).rejects.toMatchObject({ constraint: 'guest_texts_sender_check' });
    await expect(
      dataSource.query(
        `INSERT INTO guest_texts (business_id, subject_type, subject_id, direction, body)
         VALUES ($1, 'email', $2, 'out', 'x')`,
        [BUSINESS, booking.id],
      ),
    ).rejects.toMatchObject({ constraint: 'guest_texts_subject_check' });
  });

  it('threads a Telnyx-signed reply delivered twice as one text, and refuses a forged or stale one (TASK-111)', async () => {
    await room();
    const { texts, inbound } = aroundFloor();
    const booking = await byPhone(2, at('19:00'));
    await texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: booking.id, body: 'Table by the window?' },
      HOST,
      at('10:00'),
    );

    const key = telnyxTestKey();
    const now = at('10:05').getTime();
    const controller = new TelnyxInboundController(
      {
        optional: (name: string) =>
          name === 'TELNYX_PUBLIC_KEY' ? key.publicKeyBase64 : undefined,
      } as never,
      inbound,
      () => now,
    );
    const body = inboundMessageBody({ id: 'telnyx-msg-1', from: PHONE, text: 'Yes please' });
    const signedAt = Math.floor(now / 1000);

    // Telnyx retries a delivery it did not see answered: the same event twice.
    for (let delivery = 0; delivery < 2; delivery += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one delivery, then its redelivery.
      await expect(
        controller.telnyx({ rawBody: body }, telnyxHeaders(key, body, signedAt)),
      ).resolves.toEqual({ received: true });
    }
    await expect(
      controller.telnyx({ rawBody: body }, telnyxHeaders(telnyxTestKey(), body, signedAt)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.telnyx({ rawBody: body }, telnyxHeaders(key, body, signedAt - 301)),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const thread = await texts.thread(BUSINESS, {
      subjectType: 'reservation',
      subjectId: booking.id,
    });
    expect(thread.map((row) => [row.direction, row.body])).toEqual([
      ['out', 'Table by the window?'],
      ['in', 'Yes please'],
    ]);
  });

  it('keeps a to-go order’s day in the listing’s zone, and its times with its status', async () => {
    await room();
    const { toGo, texts } = aroundFloor();
    // 23:30 London on the 16th is 22:30 UTC — still the 16th here.
    const late = await toGo.create(
      BUSINESS,
      { guestName: 'Owl', phone: PHONE, items: 'Chips', pickupAt: at('23:30').toISOString() },
      HOST,
    );
    await toGo.create(
      BUSINESS,
      { guestName: 'Lark', items: 'Tea', pickupAt: at('08:00').toISOString() },
      HOST,
    );
    expect(
      (await toGo.list(BUSINESS, { date: '2026-06-16' }, NOW)).map((o) => o.guestName),
    ).toEqual(['Lark', 'Owl']);
    expect(await toGo.list(BUSINESS, { date: '2026-06-17' }, NOW)).toEqual([]);

    await toGo.act(BUSINESS, late.id, { action: 'ready' }, at('23:20'));
    await toGo.act(BUSINESS, late.id, { action: 'pick_up' }, at('23:31'));
    const rows = await dataSource.query<{ status: string; ready_at: Date; closed_at: Date }[]>(
      `SELECT status, ready_at, closed_at FROM to_go_orders WHERE id = $1`,
      [late.id],
    );
    expect(rows).toEqual([{ status: 'picked_up', ready_at: at('23:20'), closed_at: at('23:31') }]);
    // A to-go order is a thread subject of its own.
    await expect(
      texts.send(
        BUSINESS,
        { subjectType: 'to_go', subjectId: late.id, body: 'Thanks!' },
        HOST,
        at('23:40'),
      ),
    ).resolves.toMatchObject({ subjectType: 'to_go' });
    await expect(
      dataSource.query(`UPDATE to_go_orders SET status = 'eaten' WHERE id = $1`, [late.id]),
    ).rejects.toMatchObject({ constraint: 'to_go_orders_status_check' });
  });

  it('reports one day from the book, the line and the floor, and draws the calendar in the zone', async () => {
    const { window, table } = await room();
    const t1 = await table('T1', 4, 0, window.id);
    const t2 = await table('T2', 4, 100);
    const { seating } = floorServices();
    const { reports, toGo, texts } = aroundFloor();

    const booking = await byPhone(2, at('19:00'));
    await byPhone(4, at('21:00'), 'Hal', '+447700900888');
    const walkIn = await seating.seat(
      BUSINESS,
      { tableIds: [t1.id, t2.id], party: { kind: 'walk_in', partySize: 6 } },
      HOST,
      at('18:00'),
    );
    await seating.clear(BUSINESS, walkIn.id, { nextStatus: 'available' }, HOST, at('18:50'));
    const seated = await seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'reservation', reservationId: booking.id } },
      HOST,
      at('19:00'),
    );
    const party = await waitlist.join(
      appJoin(null),
      BUSINESS,
      join({ phone: '+447700900555' }),
      at('19:05'),
    );
    await waitlist.hostAction(BUSINESS, party.party.id, 'remove', HOST, at('19:20'));
    await toGo.create(
      BUSINESS,
      { guestName: 'Owl', items: 'Chips', pickupAt: at('20:00').toISOString() },
      HOST,
    );
    await texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: booking.id, body: 'Hi' },
      HOST,
      at('12:00'),
    );

    const report = await reports.daily(BUSINESS, { date: '2026-06-16' });
    expect(report).toMatchObject({
      date: '2026-06-16',
      timezone: ZONE,
      reservations: { booked: 2, covers: 6, byStatus: { confirmed: 1, seated: 1 } },
      waitlist: { joined: 1, byStatus: { removed: 1 }, averageWaitedMinutes: null },
      seatings: {
        count: 2,
        covers: 8,
        byKind: { walk_in: 1, reservation: 1 },
        averageTurnMinutes: 50,
        bySection: [
          { sectionId: window.id, name: 'Window', seatings: 2, covers: 8 },
          { sectionId: null, name: null, seatings: 1, covers: 6 },
        ],
      },
      toGo: { orders: 1, byStatus: { placed: 1 } },
      texts: { sent: 1, received: 0 },
    });
    expect(seated.clearedAt).toBeNull();
    expect((await reports.daily(BUSINESS, { date: '2026-06-17' })).reservations.booked).toBe(0);

    const calendar = await reports.calendar(BUSINESS, { from: '2026-06-15', to: '2026-06-17' });
    expect(calendar).toEqual({
      timezone: ZONE,
      days: [
        { date: '2026-06-15', reservations: 0, covers: 0, byStatus: {}, venueBookings: 0 },
        {
          date: '2026-06-16',
          reservations: 2,
          covers: 6,
          byStatus: { confirmed: 1, seated: 1 },
          venueBookings: 0,
        },
        { date: '2026-06-17', reservations: 0, covers: 0, byStatus: {}, venueBookings: 0 },
      ],
    });
    await expect(
      reports.calendar(BUSINESS, { from: '2026-06-01', to: '2026-08-31' }),
    ).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('auto-removes a confirmed booking nobody arrived for, recording the policy’s fee', async () => {
    await room();
    const { settings: gm } = aroundFloor();
    const absent = await byPhone(2, at('19:00'));
    const arrived = await byPhone(2, at('19:00'), 'Here', '+447700900888');
    await reservations.hostAction(BUSINESS, arrived.id, 'arrive', null, HOST, at('18:55'));

    await expect(operationsStore.autoNoShowDue(at('23:00'), 10)).resolves.toEqual([]);
    await gm.put(BUSINESS, { autoNoShowMinutes: 30, posProvider: 'none' }, HOST);
    await expect(operationsStore.autoNoShowDue(at('19:29'), 10)).resolves.toEqual([]);
    await expect(operationsStore.autoNoShowDue(at('19:30'), 10)).resolves.toEqual([
      { id: absent.id, businessId: BUSINESS },
    ]);
    await expect(gm.autoRemoveNoShows(at('19:30'), 10)).resolves.toBe(1);
    const rows = await dataSource.query<{ id: string; status: string; fee_due_minor: number }[]>(
      `SELECT id, status, fee_due_minor FROM reservations WHERE id = ANY($1::uuid[]) ORDER BY guest_name`,
      [[absent.id, arrived.id]],
    );
    expect(rows).toEqual([
      { id: absent.id, status: 'no_show', fee_due_minor: 4000 },
      { id: arrived.id, status: 'arrived', fee_due_minor: 0 },
    ]);
    await expect(gm.get(BUSINESS)).resolves.toEqual({ autoNoShowMinutes: 30, posProvider: 'none' });
  });

  it('copies a shift, inactive, beside the others', async () => {
    await room();
    const { shifts } = aroundFloor();
    const [dinner] = await shifts.shifts(BUSINESS);
    const after = await shifts.copyShift(BUSINESS, dinner?.id as string, { name: 'Late dinner' });
    expect(after.map((shift) => [shift.name, shift.active, shift.windows])).toEqual([
      ['Dinner', true, { '2': [{ opens: '18:00', closes: '22:00' }] }],
      ['Late dinner', false, { '2': [{ opens: '18:00', closes: '22:00' }] }],
    ]);
    await expect(shifts.copyShift(BUSINESS, OTHER_GUEST, { name: 'x' })).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('keeps a kiosk party’s language and requests, a check-in’s requests, and counts the floor', async () => {
    const { table } = await room();
    const t1 = await table('T1', 4, 0);
    await table('T2', 6, 100);
    const { seating } = floorServices();
    const { kiosks } = aroundFloor();
    const kiosk = await store.insertKiosk({
      businessId: BUSINESS,
      name: 'Door',
      locale: 'en',
      languages: ['es'],
      tokenHash: 'kiosk-hash',
      createdBy: HOST,
    });

    const joined = await kiosks.joinWaitlist(
      kiosk,
      { partySize: 2, guestName: 'Lucía', phone: PHONE, locale: 'es', requests: ['high_chair'] },
      {},
      at('18:00'),
    );
    const party = await dataSource.query<{ locale: string; requests: string[] }[]>(
      `SELECT locale, requests FROM waitlist_parties WHERE id = $1`,
      [joined.partyId],
    );
    expect(party).toEqual([{ locale: 'es', requests: ['high_chair'] }]);

    const booking = await byPhone(2, at('19:00'), 'Grace', null);
    await kiosks.checkIn(
      kiosk,
      { code: booking.code, requests: ['outdoor_seating'] },
      {},
      at('18:50'),
    );
    const checked = await dataSource.query<{ status: string; guest_requests: string[] }[]>(
      `SELECT status, guest_requests FROM reservations WHERE id = $1`,
      [booking.id],
    );
    expect(checked).toEqual([{ status: 'arrived', guest_requests: ['outdoor_seating'] }]);

    await seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      at('18:55'),
    );
    await expect(kiosks.session(kiosk, {}, at('18:55'))).resolves.toMatchObject({
      languages: ['en', 'es'],
      floor: { tablesFree: 1, largestFreeCovers: 6 },
    });
  });

  it('exports and erases what the guestbook kept about an account, and forgets the host', async () => {
    const { table } = await room();
    const t1 = await table('T1', 4, 0);
    const { seating } = floorServices();
    const { guestbook, texts, toGo } = aroundFloor();
    const held = await reservations.hold(caller(GUEST), BUSINESS, hold(), NOW);
    const ada = await reservations.confirm(caller(GUEST), held.id, confirm(), NOW);
    const adaId = guestIdOf(BUSINESS, `user:${GUEST}`);
    await guestbook.saveProfile(BUSINESS, adaId, { tags: ['Regular'], note: 'Likes jazz' }, HOST);
    await guestbook.captureEmail(
      BUSINESS,
      adaId,
      { email: 'ada@example.test', consent: true },
      HOST,
      NOW,
    );
    await texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: ada.id, body: 'See you soon' },
      HOST,
      NOW,
    );
    const seat = await seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'reservation', reservationId: ada.id } },
      HOST,
      at('19:00'),
    );
    await guestbook.setVisitNote(BUSINESS, seat.id, { note: 'Proposed tonight' });
    await toGo.create(
      BUSINESS,
      { guestName: 'Someone', items: 'Tea', pickupAt: at('20:00').toISOString() },
      HOST,
    );

    const exported = await erasure.exportFor(GUEST);
    expect(exported.guestProfiles).toEqual([
      {
        businessId: BUSINESS,
        tags: ['Regular'],
        note: 'Likes jazz',
        emailCaptured: true,
        emailConsentAt: NOW.toISOString(),
      },
    ]);
    expect(exported.guestTexts).toEqual([
      expect.objectContaining({ subjectId: ada.id, direction: 'out', body: 'See you soon' }),
    ]);

    await erasure.erase(GUEST);
    expect(await dataSource.query(`SELECT id FROM restaurant_guests`)).toEqual([]);
    expect(await dataSource.query(`SELECT id FROM guest_texts`)).toEqual([]);
    const notes = await dataSource.query<{ visit_note: string | null }[]>(
      `SELECT visit_note FROM table_seatings WHERE id = $1`,
      [seat.id],
    );
    expect(notes).toEqual([{ visit_note: null }]);

    await erasure.erase(HOST);
    const created = await dataSource.query<{ created_by: string | null }[]>(
      `SELECT created_by FROM to_go_orders`,
    );
    expect(created).toEqual([{ created_by: null }]);
  });

  it('counts the floor’s usage and the booking links’ channels for §34', async () => {
    const { table } = await room();
    const t1 = await table('T1', 4, 0);
    const { seating } = floorServices();
    const { toGo, texts } = aroundFloor();
    const link = await store.insertLink({
      businessId: BUSINESS,
      code: 'InstaBio01',
      label: 'Bio',
      source: 'instagram',
      createdBy: HOST,
    });
    const held = await reservations.hold(
      caller(GUEST),
      BUSINESS,
      hold({ linkCode: link.code }),
      NOW,
    );
    await reservations.confirm(caller(GUEST), held.id, confirm(), NOW);
    const booking = await byPhone(2, at('19:30'), 'Hal', '+447700900888');
    await seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'walk_in', partySize: 3 } },
      HOST,
      NOW,
    );
    await toGo.create(
      BUSINESS,
      { guestName: 'Owl', items: 'Chips', pickupAt: at('20:00').toISOString() },
      HOST,
    );
    await texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: booking.id, body: 'Hi' },
      HOST,
      NOW,
    );

    const source = new RestaurantAnalyticsSource(
      { register: () => undefined } as never,
      dataSource,
    );
    const drafts = await source.factsFor(new Date(0), new Date(Date.now() + 86_400_000));
    const value = (metric: string, dimKey = '', dimValue = '') =>
      drafts.find(
        (fact) =>
          fact.metric === metric &&
          fact.subjectType === 'business' &&
          fact.dimKey === dimKey &&
          fact.dimValue === dimValue,
      )?.value;
    expect(value('restaurant.link_reservations', 'source', 'instagram')).toBe(1);
    expect(value('restaurant.seatings', 'type', 'walk_in')).toBe(1);
    expect(value('restaurant.seated_covers')).toBe(3);
    expect(value('restaurant.to_go_orders')).toBe(1);
    expect(value('restaurant.guest_texts', 'type', 'out')).toBe(1);
  });
});

describe('a booking and a party made on a call (P99b · AIP-1, RST-1)', () => {
  const onTheLine = { businessId: BUSINESS, phone: '+14155551234', flags: {} };
  const table = {
    startsAt: at('19:00'),
    partySize: 2,
    guestName: 'Ada',
    areaId: null,
    guaranteeArea: false,
    specialRequests: null,
  };

  it('is a `phone` row, booked once for a repeated ask, and moved or cancelled only on its number', async () => {
    await settings();
    await dinnerShift();
    await area('Dining room', 20);

    const first = await reservations.bookByPhone(onTheLine, table, NOW);
    const again = await reservations.bookByPhone(onTheLine, table, NOW);
    expect(again).toMatchObject({ already: true, row: { id: first.row.id } });
    expect(
      await dataSource.query(`SELECT source, status, user_id, guest_phone_index FROM reservations`),
    ).toEqual([
      {
        source: 'phone',
        status: 'confirmed',
        user_id: null,
        guest_phone_index: 'idx:+14155551234',
      },
    ]);
    expect(await store.upcomingByPhone(BUSINESS, 'idx:+14155551234', NOW)).toHaveLength(1);
    expect(await store.upcomingByPhone(BUSINESS, 'idx:+14155557777', NOW)).toEqual([]);

    await expect(
      reservations.modifyByPhone(
        { ...onTheLine, phone: '+14155557777' },
        first.row.code,
        { partySize: 3 },
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
    const moved = await reservations.modifyByPhone(
      onTheLine,
      first.row.code.toLowerCase(),
      { startsAt: at('20:00').toISOString() },
      NOW,
    );
    expect(moved.row.startsAt).toEqual(at('20:00'));

    const cancelled = await reservations.cancelByPhone(onTheLine, first.row.code, NOW);
    expect(cancelled.row).toMatchObject({ status: 'cancelled', cancelledBy: 'guest' });
    expect(await store.upcomingByPhone(BUSINESS, 'idx:+14155551234', NOW)).toEqual([]);
  });

  it('takes a waitlist party from a call, in the call’s language', async () => {
    await settings();
    await waitlist.join(
      {
        userId: null,
        flags: {},
        source: 'phone',
        actor: { type: 'system', id: null },
        locale: 'es-US',
      },
      BUSINESS,
      join({ phone: '+14155551234' }),
      NOW,
    );
    expect(
      await dataSource.query(`SELECT source, locale, quoted_source FROM waitlist_parties`),
    ).toEqual([{ source: 'phone', locale: 'es-US', quoted_source: 'heuristic' }]);
  });
});
