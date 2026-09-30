/**
 * An in-memory Restaurant Suite (P81 · `RST-1`, extended for P85d's survey):
 * the tables as maps, and every seam outside the module as a small fake.
 *
 * The **engine is real** — `ReservationInventoryService`, `reservationFit` and
 * `waitlistLine` are the shipped code — and so are the services under test. What
 * is faked is PostgreSQL, the vault, the queue, the notification engine, the
 * event bus, `can()` and the model, so a test can say "this restaurant, these
 * bookings, this instant" and read the decision.
 *
 * The fake store keeps the ordering the real one guarantees (the line by
 * `joined_at` then id, the book by `starts_at`) and the one predicate the
 * correctness of a hold depends on: a `held` row counts only while
 * `hold_expires_at` is ahead of the caller's `now`.
 */

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_GUEST_SURVEY_TEMPLATE,
  DEFAULT_RESERVATION_SETTINGS,
  NOTIFICATION_TEMPLATES,
  HOLDING_RESERVATION_STATUSES,
  NO_FEE_POLICY,
  UPCOMING_RESERVATION_STATUSES,
  type CancellationPolicy,
  type PartyDurationRule,
  type ReservationHolding,
  type ReservationStatus,
  type WaitlistStatus,
  type WeeklyHours,
} from '@jeiger/contracts';
import { vi } from 'vitest';

import { assertVariables } from '../../../../src/modules/notification/notifications.service.js';
import type { ServiceProviderFacts } from '../../../../src/modules/business/service-providers/service-providers.port.js';
import type {
  ReservationAreaRow,
  ReservationLinkRow,
  ReservationRow,
  ReservationSettingsRow,
  ReservationShiftRow,
  RestaurantKioskRow,
  WaitlistPartyRow,
} from '../../../../src/modules/restaurant/entities/restaurant.entities.js';
import type {
  GuestSurveyRow,
  GuestSurveySummaryRow,
} from '../../../../src/modules/restaurant/entities/restaurant.entities.js';
import { FloorService } from '../../../../src/modules/restaurant/guest-manager/floor.service.js';
import { GuestbookService } from '../../../../src/modules/restaurant/guest-manager/guestbook.service.js';
import { GuestManagerSettingsService } from '../../../../src/modules/restaurant/guest-manager/guest-manager-settings.service.js';
import { GuestTextsService } from '../../../../src/modules/restaurant/guest-manager/guest-texts.service.js';
import { PosRegistry } from '../../../../src/modules/restaurant/guest-manager/pos.port.js';
import { ToGoService } from '../../../../src/modules/restaurant/guest-manager/to-go.service.js';
import { InboundSmsRegistry } from '../../../../src/modules/notification/inbound/inbound-sms.registry.js';
import { SeatingService } from '../../../../src/modules/restaurant/guest-manager/seating.service.js';
import { TableCommitments } from '../../../../src/modules/restaurant/guest-manager/table-commitments.service.js';
import { KioskService } from '../../../../src/modules/restaurant/kiosk/kiosk.service.js';
import { RestaurantRejectedError } from '../../../../src/modules/restaurant/restaurant.errors.js';
import { FakeGuestManagerStore } from './fake-guest-manager-store.js';
import { FakeGuestOperationsStore } from './fake-guest-operations-store.js';
import { SurveyAnalyser } from '../../../../src/modules/restaurant/surveys/survey-analyser.service.js';
import { SurveyService } from '../../../../src/modules/restaurant/surveys/survey.service.js';
import { RestaurantAnnouncer } from '../../../../src/modules/restaurant/restaurant.announcer.js';
import { RestaurantCapabilities } from '../../../../src/modules/restaurant/restaurant-capabilities.service.js';
import { ReservationAvailabilityService } from '../../../../src/modules/restaurant/reservations/reservation-availability.service.js';
import { ReservationInventoryService } from '../../../../src/modules/restaurant/reservations/reservation-inventory.service.js';
import { ReservationPartnerRegistry } from '../../../../src/modules/restaurant/reservations/reservation-partners.js';
import { ReservationSettingsService } from '../../../../src/modules/restaurant/reservations/reservation-settings.service.js';
import { ReservationService } from '../../../../src/modules/restaurant/reservations/reservation.service.js';
import { WaitEstimator } from '../../../../src/modules/restaurant/waitlist/wait-estimator.service.js';
import { WaitlistService } from '../../../../src/modules/restaurant/waitlist/waitlist.service.js';

export const BUSINESS = '11111111-1111-4111-8111-111111111111';
export const OWNER = '22222222-2222-4222-8222-222222222222';
export const GUEST = '33333333-3333-4333-8333-333333333333';
export const HOST = '44444444-4444-4444-8444-444444444444';
export const MAIN_AREA = '55555555-5555-4555-8555-555555555555';
export const PATIO_AREA = '66666666-6666-4666-8666-666666666666';
export const SHIFT = '77777777-7777-4777-8777-777777777777';

/** London, so the tests read in wall-clock time and a DST week is expressible. */
export const ZONE = 'Europe/London';
/** Monday 2026-06-15 09:00 London. */
export const NOW = new Date('2026-06-15T08:00:00Z');
/** 2026-06-16 00:00 London. */
const DAY_START = new Date('2026-06-15T23:00:00Z').getTime();

/** A London wall-clock time on 2026-06-16. */
export function at(hhmm: string): Date {
  const [hours, minutes] = hhmm.split(':').map(Number) as [number, number];
  return new Date(DAY_START + (hours * 60 + minutes) * 60_000);
}

export const DINNER: WeeklyHours = { '2': [{ opens: '18:00', closes: '22:00' }] };

export interface HarnessOptions {
  readonly accepting?: boolean;
  readonly waitlistOpen?: boolean;
  readonly policy?: CancellationPolicy;
  readonly durations?: PartyDurationRule[];
  readonly minParty?: number;
  readonly maxParty?: number;
  readonly noSettings?: boolean;
  readonly published?: boolean;
  readonly timezone?: string | null;
  readonly allows?: Partial<Record<'reservations' | 'kiosk' | 'guest_manager', boolean>>;
  readonly flagOn?: boolean;
  /** P85d: the `guest_survey` flag, separate from `restaurant`'s. */
  readonly surveyFlagOn?: boolean;
  readonly worksBook?: boolean;
  readonly venueCeiling?: number | null;
  readonly config?: Record<string, unknown>;
  /** Accepted venue bookings holding the room (P44's rows). */
  readonly venueHoldings?: ReservationHolding[];
  /** P97a: accounts that run this restaurant's front of house (a section's server). */
  readonly frontOfHouse?: readonly string[];
  /** P97a: accepted venue bookings a table may be set aside for, by id. */
  readonly acceptedVenueBookings?: readonly {
    id: string;
    start: Date;
    end: Date;
    partySize: number;
  }[];
}

const DEFAULT_CONFIG: Record<string, unknown> = {
  'reservation.booking_rules': {
    minNoticeMinutes: 30,
    maxDaysAhead: 60,
    maxLiveHoldsPerUser: 2,
    maxUpcomingPerUser: 3,
  },
  'reservation.interval_minutes': 15,
  'reservation.max_party_size': 12,
  'reservation.hold_minutes': 5,
  'reservation.reminder_offsets_minutes': [1440, 120],
  'reservation.no_show_grace_minutes': 15,
  'reservation.partner_providers': [],
  'reservation.sweep_cron': '*/10 * * * *',
  'waitlist.max_parties': 3,
  'waitlist.claim_window_minutes': 10,
  'waitlist.status_link_hours': 12,
  'waitlist.estimate_rules': {
    defaultMinutesPerParty: 10,
    lookbackMinutes: 120,
    minSamples: 3,
    maxMinutes: 240,
  },
  'waitlist.estimate_prompt_key': 'restaurant.wait_estimate',
  'waitlist.estimate_timeout_ms': 1500,
  'notification.web_base_url': 'https://jeiger.test',
  // P85d · `REV-3`. The flag is separately `surveyFlagOn` on the capabilities
  // fake, so a test can have reservations on and surveys off.
  'survey.template': DEFAULT_GUEST_SURVEY_TEMPLATE,
  'survey.delay_minutes': 120,
  'survey.expiry_hours': 168,
  'survey.sentiment_prompt_key': 'restaurant.survey_sentiment',
  'survey.summary_prompt_key': 'restaurant.survey_summary',
  'survey.ai_timeout_ms': 10_000,
  'survey.summary_window_days': 30,
  'survey.summary_min_responses': 5,
  'survey.summary_min_interval_minutes': 360,
  // P97a · `RST-2`.
  'guest_manager.course_statuses': ['ordered', 'starters', 'mains', 'dessert', 'check', 'paid'],
  // P97b · `RST-2`.
  'guest_manager.texting': { windowHours: 12, replyWindowHours: 24, dailyCap: 200 },
  'guest_manager.pos_providers': ['none'],
  'kiosk.request_options': ['high_chair', 'booster_seat', 'wheelchair_access', 'outdoor_seating'],
  'kiosk.free_table_horizon_minutes': 30,
};

/** The seven tables, as maps. Only the methods the services call. */
export class FakeRestaurantStore {
  readonly settings = new Map<string, ReservationSettingsRow>();
  readonly shifts = new Map<string, ReservationShiftRow>();
  readonly areas = new Map<string, ReservationAreaRow>();
  readonly links = new Map<string, ReservationLinkRow>();
  readonly reservations = new Map<string, ReservationRow>();
  readonly parties = new Map<string, WaitlistPartyRow>();
  readonly kiosks = new Map<string, RestaurantKioskRow>();
  readonly locks: string[] = [];
  /** Runs inside the transaction, before the body — a forced overlap. */
  beforeTransactionBody: (() => Promise<void>) | null = null;

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    const hook = this.beforeTransactionBody;
    this.beforeTransactionBody = null;
    if (hook !== null) await hook();
    return work({});
  }

  async lockVenue(businessId: string): Promise<void> {
    this.locks.push(`venue:${businessId}`);
  }

  async lockWaitlist(businessId: string): Promise<void> {
    this.locks.push(`waitlist:${businessId}`);
  }

  async lockUser(userId: string): Promise<void> {
    this.locks.push(`user:${userId}`);
  }

  /** P99b: a caller's number at one restaurant. */
  async lockGuestPhone(businessId: string, phoneIndex: string): Promise<void> {
    this.locks.push(`phone:${businessId}:${phoneIndex}`);
  }

  /** P99b: this number's upcoming bookings here, earliest first. */
  async upcomingByPhone(
    businessId: string,
    phoneIndex: string,
    now: Date,
  ): Promise<ReservationRow[]> {
    return [...this.reservations.values()]
      .filter(
        (row) =>
          row.businessId === businessId &&
          row.guestPhoneIndex === phoneIndex &&
          (UPCOMING_RESERVATION_STATUSES as readonly string[]).includes(row.status) &&
          row.endsAt.getTime() > now.getTime(),
      )
      .toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id));
  }

  /* ---------------------------------------------------------------- settings */

  async settingsOf(businessId: string): Promise<ReservationSettingsRow | null> {
    return this.settings.get(businessId) ?? null;
  }

  async putSettings(
    businessId: string,
    write: Record<string, unknown>,
    actorId: string | null,
  ): Promise<ReservationSettingsRow> {
    const row = {
      ...this.settings.get(businessId),
      ...write,
      businessId,
      updatedBy: actorId,
      createdAt: NOW,
      updatedAt: NOW,
    } as ReservationSettingsRow;
    this.settings.set(businessId, row);
    return row;
  }

  async closeIntake(
    businessId: string,
    patch: Record<string, unknown>,
    actorId: string,
  ): Promise<void> {
    const row = this.settings.get(businessId);
    if (row !== undefined) Object.assign(row, patch, { updatedBy: actorId });
  }

  async shiftsOf(businessId: string): Promise<ReservationShiftRow[]> {
    return [...this.shifts.values()]
      .filter((shift) => shift.businessId === businessId)
      .toSorted((left, right) => left.sortOrder - right.sortOrder);
  }

  async replaceShifts(
    businessId: string,
    shifts: readonly Record<string, unknown>[],
  ): Promise<void> {
    for (const [id, shift] of this.shifts)
      if (shift.businessId === businessId) this.shifts.delete(id);
    for (const [index, shift] of shifts.entries()) {
      const id = (shift['id'] as string | undefined) ?? randomUUID();
      this.shifts.set(id, {
        ...(shift as object),
        id,
        businessId,
        sortOrder: index,
      } as ReservationShiftRow);
    }
  }

  async areasOf(businessId: string): Promise<ReservationAreaRow[]> {
    return [...this.areas.values()]
      .filter((area) => area.businessId === businessId)
      .toSorted((left, right) => left.sortOrder - right.sortOrder);
  }

  async replaceAreas(businessId: string, areas: readonly Record<string, unknown>[]): Promise<void> {
    const kept = new Set<string>();
    for (const area of areas) {
      const id = (area['id'] as string | undefined) ?? randomUUID();
      kept.add(id);
      this.areas.set(id, { ...(area as object), id, businessId } as ReservationAreaRow);
    }
    for (const [id, area] of this.areas) {
      if (area.businessId === businessId && !kept.has(id)) area.active = false;
    }
  }

  /* ------------------------------------------------------------------- links */

  async insertLink(link: Record<string, unknown>): Promise<ReservationLinkRow> {
    const row = {
      id: randomUUID(),
      active: true,
      createdAt: NOW,
      ...link,
    } as ReservationLinkRow;
    this.links.set(row.id, row);
    return row;
  }

  async linksOf(businessId: string): Promise<{ row: ReservationLinkRow; reservations: number }[]> {
    return [...this.links.values()]
      .filter((link) => link.businessId === businessId)
      .map((row) => ({
        row,
        reservations: [...this.reservations.values()].filter(
          (reservation) =>
            reservation.linkId === row.id &&
            reservation.status !== 'held' &&
            reservation.status !== 'expired',
        ).length,
      }));
  }

  async linkByCode(code: string): Promise<ReservationLinkRow | null> {
    return [...this.links.values()].find((link) => link.code === code) ?? null;
  }

  async setLinkActive(businessId: string, linkId: string, active: boolean): Promise<boolean> {
    const link = this.links.get(linkId);
    if (link === undefined || link.businessId !== businessId) return false;
    link.active = active;
    return true;
  }

  /* ------------------------------------------------------------ reservations */

  async insertReservation(row: Record<string, unknown>): Promise<ReservationRow> {
    const created = {
      id: randomUUID(),
      confirmedAt: null,
      arrivedAt: null,
      seatedAt: null,
      closedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...row,
    } as ReservationRow;
    this.reservations.set(created.id, created);
    return created;
  }

  async findReservation(id: string): Promise<ReservationRow | null> {
    return this.reservations.get(id) ?? null;
  }

  async lockReservation(id: string): Promise<ReservationRow | null> {
    this.locks.push(`reservation:${id}`);
    return this.reservations.get(id) ?? null;
  }

  async reservationWindows(
    businessId: string,
    ids: readonly string[],
    now: Date,
  ): Promise<{ id: string; start: Date; end: Date; partySize: number }[]> {
    return ids.flatMap((id) => {
      const row = this.reservations.get(id);
      if (row === undefined || row.businessId !== businessId) return [];
      if (!(HOLDING_RESERVATION_STATUSES as readonly string[]).includes(row.status)) return [];
      if (row.status === 'held' && (row.holdExpiresAt?.getTime() ?? 0) <= now.getTime()) return [];
      return [{ id, start: row.startsAt, end: row.endsAt, partySize: row.partySize }];
    });
  }

  async isCodeTaken(businessId: string, code: string): Promise<boolean> {
    return [...this.reservations.values()].some(
      (row) => row.businessId === businessId && row.code === code,
    );
  }

  async findByCode(businessId: string, code: string): Promise<ReservationRow | null> {
    return (
      [...this.reservations.values()].find(
        (row) => row.businessId === businessId && row.code === code,
      ) ?? null
    );
  }

  async reservationsByIds(ids: readonly string[]): Promise<Map<string, ReservationRow>> {
    return new Map(
      ids.flatMap((id) => {
        const row = this.reservations.get(id);
        return row === undefined ? [] : [[id, row] as const];
      }),
    );
  }

  async updateReservation(id: string, patch: Record<string, unknown>): Promise<void> {
    const row = this.reservations.get(id);
    if (row !== undefined) Object.assign(row, patch, { updatedAt: new Date() });
  }

  async reservationHoldings(
    businessId: string,
    from: Date,
    to: Date,
    now: Date,
    excludeId: string | null,
  ): Promise<ReservationHolding[]> {
    return [...this.reservations.values()]
      .filter((row) => row.businessId === businessId)
      .filter((row) => (HOLDING_RESERVATION_STATUSES as readonly string[]).includes(row.status))
      .filter((row) => row.status !== 'held' || (row.holdExpiresAt?.getTime() ?? 0) > now.getTime())
      .filter((row) => row.startsAt < to && row.endsAt > from)
      .filter((row) => excludeId === null || row.id !== excludeId)
      .map((row) => ({
        start: row.startsAt,
        end: row.endsAt,
        partySize: row.partySize,
        areaId: row.areaId,
      }));
  }

  async countLiveHolds(userId: string, now: Date): Promise<number> {
    return [...this.reservations.values()].filter(
      (row) =>
        row.userId === userId &&
        row.status === 'held' &&
        (row.holdExpiresAt?.getTime() ?? 0) > now.getTime(),
    ).length;
  }

  async countUpcoming(userId: string, now: Date): Promise<number> {
    return [...this.reservations.values()].filter(
      (row) =>
        row.userId === userId &&
        (row.status === 'confirmed' || row.status === 'arrived') &&
        row.endsAt > now,
    ).length;
  }

  async listReservations(
    filter: { businessId?: string; status?: ReservationStatus; from?: Date; to?: Date },
    page: { limit: number; offset: number },
  ): Promise<{ items: ReservationRow[]; total: number }> {
    const items = [...this.reservations.values()]
      .filter((row) => filter.businessId === undefined || row.businessId === filter.businessId)
      .filter((row) => filter.status === undefined || row.status === filter.status)
      .filter((row) => filter.from === undefined || row.endsAt > filter.from)
      .filter((row) => filter.to === undefined || row.startsAt < filter.to)
      .toSorted((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
    return { items: items.slice(page.offset, page.offset + page.limit), total: items.length };
  }

  async reservationsOfUser(
    userId: string,
    page: { limit: number; offset: number },
  ): Promise<{ items: ReservationRow[]; total: number }> {
    const items = [...this.reservations.values()].filter((row) => row.userId === userId);
    return { items: items.slice(page.offset, page.offset + page.limit), total: items.length };
  }

  async guestHistories(): Promise<
    Map<string, { visits: number; noShows: number; lateCancels: number }>
  > {
    return new Map();
  }

  async lapsedHolds(now: Date, limit: number): Promise<string[]> {
    return [...this.reservations.values()]
      .filter(
        (row) => row.status === 'held' && (row.holdExpiresAt?.getTime() ?? 0) <= now.getTime(),
      )
      .slice(0, limit)
      .map((row) => row.id);
  }

  /* ---------------------------------------------------------------- waitlist */

  async insertParty(party: Record<string, unknown>): Promise<WaitlistPartyRow> {
    const row = {
      id: randomUUID(),
      status: 'waiting',
      frontNotifiedAt: null,
      notifiedAt: null,
      seatedAt: null,
      closedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...party,
    } as WaitlistPartyRow;
    this.parties.set(row.id, row);
    return row;
  }

  async findParty(id: string): Promise<WaitlistPartyRow | null> {
    return this.parties.get(id) ?? null;
  }

  async lockParty(id: string): Promise<WaitlistPartyRow | null> {
    this.locks.push(`party:${id}`);
    return this.parties.get(id) ?? null;
  }

  async partyByTokenHash(hash: string): Promise<WaitlistPartyRow | null> {
    return [...this.parties.values()].find((party) => party.statusTokenHash === hash) ?? null;
  }

  async updateParty(id: string, patch: Record<string, unknown>): Promise<void> {
    const row = this.parties.get(id);
    if (row !== undefined) Object.assign(row, patch, { updatedAt: new Date() });
  }

  async updatePartyToken(id: string, tokenHash: string): Promise<void> {
    const row = this.parties.get(id);
    if (row !== undefined && row.statusTokenHash !== null) row.statusTokenHash = tokenHash;
  }

  async activeParties(businessId: string): Promise<WaitlistPartyRow[]> {
    return [...this.parties.values()]
      .filter(
        (party) =>
          party.businessId === businessId &&
          (party.status === 'waiting' || party.status === 'notified'),
      )
      .toSorted(
        (left, right) =>
          left.joinedAt.getTime() - right.joinedAt.getTime() || left.id.localeCompare(right.id),
      );
  }

  async seatingsSince(businessId: string, since: Date): Promise<Date[]> {
    return [...this.parties.values()]
      .filter((party) => party.businessId === businessId && party.seatedAt !== null)
      .map((party) => party.seatedAt as Date)
      .filter((seated) => seated >= since)
      .toSorted((left, right) => left.getTime() - right.getTime());
  }

  async listParties(
    filter: { businessId?: string; status?: WaitlistStatus; closedSince?: Date },
    page: { limit: number; offset: number },
  ): Promise<{ items: WaitlistPartyRow[]; total: number }> {
    const items = [...this.parties.values()]
      .filter((party) => filter.businessId === undefined || party.businessId === filter.businessId)
      .filter((party) => filter.status === undefined || party.status === filter.status)
      .filter(
        (party) =>
          filter.closedSince === undefined ||
          party.closedAt === null ||
          party.closedAt >= filter.closedSince,
      )
      .toSorted(
        (left, right) =>
          left.joinedAt.getTime() - right.joinedAt.getTime() || left.id.localeCompare(right.id),
      );
    return { items: items.slice(page.offset, page.offset + page.limit), total: items.length };
  }

  async partiesOfUser(userId: string): Promise<WaitlistPartyRow[]> {
    return [...this.parties.values()].filter((party) => party.userId === userId);
  }

  /* ------------------------------------------------------------------ kiosks */

  async insertKiosk(kiosk: Record<string, unknown>): Promise<RestaurantKioskRow> {
    const row = {
      id: randomUUID(),
      active: true,
      lastSeenAt: null,
      revokedAt: null,
      createdAt: NOW,
      ...kiosk,
    } as RestaurantKioskRow;
    this.kiosks.set(row.id, row);
    return row;
  }

  async kiosksOf(businessId: string): Promise<RestaurantKioskRow[]> {
    return [...this.kiosks.values()].filter((kiosk) => kiosk.businessId === businessId);
  }

  async kioskByTokenHash(hash: string): Promise<RestaurantKioskRow | null> {
    return [...this.kiosks.values()].find((kiosk) => kiosk.tokenHash === hash) ?? null;
  }

  async revokeKiosk(businessId: string, kioskId: string, now: Date): Promise<boolean> {
    const kiosk = this.kiosks.get(kioskId);
    if (kiosk === undefined || kiosk.businessId !== businessId || !kiosk.active) return false;
    Object.assign(kiosk, { active: false, revokedAt: now });
    return true;
  }

  async touchKiosk(kioskId: string, now: Date): Promise<void> {
    const kiosk = this.kiosks.get(kioskId);
    if (kiosk !== undefined) kiosk.lastSeenAt = now;
  }

  async listKiosks(page: { limit: number; offset: number }) {
    const items = [...this.kiosks.values()];
    return { items: items.slice(page.offset, page.offset + page.limit), total: items.length };
  }
}

export interface Harness {
  readonly store: FakeRestaurantStore;
  readonly reservations: ReservationService;
  readonly waitlist: WaitlistService;
  readonly settings: ReservationSettingsService;
  readonly availability: ReservationAvailabilityService;
  readonly kiosks: KioskService;
  readonly estimator: WaitEstimator;
  readonly partners: ReservationPartnerRegistry;
  /** P85d · `REV-3`. */
  readonly surveys: SurveyService;
  readonly surveyStore: FakeSurveyStore;
  /** P97a · `RST-2`: the floor. */
  readonly floorStore: FakeGuestManagerStore;
  readonly floor: FloorService;
  readonly seating: SeatingService;
  /** P97b · `RST-2`: everything around the floor. */
  readonly operationsStore: FakeGuestOperationsStore;
  readonly pos: PosRegistry;
  readonly inbound: InboundSmsRegistry;
  readonly guestbook: GuestbookService;
  readonly texts: GuestTextsService;
  readonly toGo: ToGoService;
  readonly guestManagerSettings: GuestManagerSettingsService;
  readonly capabilities: RestaurantCapabilities;
  readonly notifications: { trigger: ReturnType<typeof vi.fn> };
  readonly bus: { publish: ReturnType<typeof vi.fn> };
  readonly queue: { add: ReturnType<typeof vi.fn>; removed: string[] };
  readonly timers: {
    scheduleReminders: ReturnType<typeof vi.fn>;
    cancelReminders: ReturnType<typeof vi.fn>;
    scheduleClaimExpiry: ReturnType<typeof vi.fn>;
    cancelClaimExpiry: ReturnType<typeof vi.fn>;
    scheduleSurvey: ReturnType<typeof vi.fn>;
    scheduleSurveyAnalysis: ReturnType<typeof vi.fn>;
  };
  readonly cards: { describe: ReturnType<typeof vi.fn> };
  readonly ai: { isEnabled: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn> };
  readonly facts: ServiceProviderFacts;
  readonly config: Record<string, unknown>;
  /** Every notification sent, as `[templateKey, variables, recipients]`. */
  sent(): { key: string; variables: Record<string, unknown>; recipients: unknown[] }[];
  /** Every domain event published, as `[name, payload]`. */
  published(): { name: string; payload: Record<string, unknown> }[];
}

/**
 * P85d's two survey tables, as maps.
 *
 * Only the three behaviours the service's correctness rests on are modelled:
 * `insertSurvey` answers `null` on a second row for one reservation (the
 * `reservation_id` UNIQUE that makes the send idempotent), the token lookup is
 * by hash, and `answeredSince` is newest first inside the window.
 */
export class FakeSurveyStore {
  readonly surveys = new Map<string, GuestSurveyRow>();
  readonly summaries = new Map<string, GuestSurveySummaryRow>();
  readonly locks: string[] = [];

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }

  async lockSurveySummary(businessId: string): Promise<void> {
    this.locks.push(`survey-summary:${businessId}`);
  }

  async insertSurvey(survey: Record<string, unknown>): Promise<GuestSurveyRow | null> {
    const reservationId = survey['reservationId'] as string;
    const clash = [...this.surveys.values()].some((row) => row.reservationId === reservationId);
    if (clash) return null;
    const row = {
      id: randomUUID(),
      status: 'sent',
      answeredAt: null,
      ratings: {},
      nps: null,
      answers: [],
      comment: null,
      sentiment: null,
      sentimentScore: null,
      analysedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...survey,
    } as unknown as GuestSurveyRow;
    this.surveys.set(row.id, row);
    return row;
  }

  async findByTokenHash(hash: string): Promise<GuestSurveyRow | null> {
    return [...this.surveys.values()].find((row) => row.tokenHash === hash) ?? null;
  }

  async findSurvey(id: string): Promise<GuestSurveyRow | null> {
    return this.surveys.get(id) ?? null;
  }

  async lockSurvey(id: string): Promise<GuestSurveyRow | null> {
    this.locks.push(`survey:${id}`);
    return this.surveys.get(id) ?? null;
  }

  async recordAnswer(id: string, write: Record<string, unknown>): Promise<void> {
    const row = this.surveys.get(id);
    if (row !== undefined) Object.assign(row, { status: 'answered' }, write);
  }

  async recordSentiment(id: string, write: Record<string, unknown>): Promise<void> {
    const row = this.surveys.get(id);
    if (row === undefined) return;
    const score = write['score'] as number | null;
    Object.assign(row, {
      sentiment: write['sentiment'],
      sentimentScore: score === null ? null : score.toFixed(3),
      analysedAt: write['analysedAt'],
    });
  }

  async answeredSince(businessId: string, since: Date, limit: number): Promise<GuestSurveyRow[]> {
    return [...this.surveys.values()]
      .filter((row) => row.businessId === businessId && row.status === 'answered')
      .filter((row) => (row.answeredAt?.getTime() ?? 0) >= since.getTime())
      .toSorted(
        (left, right) => (right.answeredAt?.getTime() ?? 0) - (left.answeredAt?.getTime() ?? 0),
      )
      .slice(0, limit);
  }

  async sentSince(businessId: string, since: Date): Promise<number> {
    return [...this.surveys.values()].filter(
      (row) => row.businessId === businessId && row.sentAt.getTime() >= since.getTime(),
    ).length;
  }

  async listSurveys(
    businessId: string,
    page: { limit: number; offset: number },
    answeredOnly: boolean,
  ): Promise<{ items: GuestSurveyRow[]; total: number }> {
    const all = [...this.surveys.values()]
      .filter((row) => row.businessId === businessId)
      .filter((row) => !answeredOnly || row.status === 'answered')
      .toSorted((left, right) => right.sentAt.getTime() - left.sentAt.getTime());
    return { items: all.slice(page.offset, page.offset + page.limit), total: all.length };
  }

  async lapsedSurveys(now: Date, limit: number): Promise<string[]> {
    return [...this.surveys.values()]
      .filter((row) => row.status === 'sent' && row.expiresAt.getTime() <= now.getTime())
      .slice(0, limit)
      .map((row) => row.id);
  }

  async deleteSurvey(id: string): Promise<void> {
    this.surveys.delete(id);
  }

  async markExpired(id: string): Promise<void> {
    const row = this.surveys.get(id);
    if (row !== undefined) row.status = 'expired';
  }

  async summaryOf(businessId: string): Promise<GuestSurveySummaryRow | null> {
    return this.summaries.get(businessId) ?? null;
  }

  async putSummary(write: Record<string, unknown>): Promise<void> {
    const businessId = write['businessId'] as string;
    this.summaries.set(businessId, {
      ...this.summaries.get(businessId),
      ...write,
      createdAt: NOW,
      updatedAt: NOW,
    } as GuestSurveySummaryRow);
  }

  async surveysOfUser(userId: string): Promise<GuestSurveyRow[]> {
    return [...this.surveys.values()].filter((row) => row.userId === userId);
  }

  async detachUser(userId: string): Promise<number> {
    let detached = 0;
    for (const row of this.surveys.values()) {
      if (row.userId !== userId) continue;
      Object.assign(row, { userId: null, comment: null, sentiment: null, sentimentScore: null });
      detached += 1;
    }
    return detached;
  }
}

export function harness(options: HarnessOptions = {}): Harness {
  const store = new FakeRestaurantStore();
  const floorStore = new FakeGuestManagerStore(store.locks);
  const operationsStore = new FakeGuestOperationsStore(store);
  const config = { ...DEFAULT_CONFIG, ...options.config };

  if (options.noSettings !== true) {
    store.settings.set(BUSINESS, {
      businessId: BUSINESS,
      accepting: options.accepting ?? true,
      waitlistOpen: options.waitlistOpen ?? true,
      intervalMinutes: null,
      minParty: options.minParty ?? 1,
      maxParty: options.maxParty ?? 8,
      durations: options.durations ?? [
        { maxParty: 2, minutes: 90 },
        { maxParty: 8, minutes: 120 },
      ],
      minNoticeMinutes: null,
      maxDaysAhead: null,
      policy: options.policy ?? NO_FEE_POLICY,
      updatedBy: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
  }
  store.shifts.set(SHIFT, {
    id: SHIFT,
    businessId: BUSINESS,
    name: 'Dinner',
    windows: DINNER,
    intervalMinutes: null,
    maxParty: null,
    sortOrder: 0,
    active: true,
    createdAt: NOW,
    updatedAt: NOW,
  });
  store.areas.set(MAIN_AREA, {
    id: MAIN_AREA,
    businessId: BUSINESS,
    name: 'Dining room',
    covers: 10,
    minParty: 1,
    maxParty: null,
    sortOrder: 0,
    active: true,
    createdAt: NOW,
    updatedAt: NOW,
  });
  store.areas.set(PATIO_AREA, {
    id: PATIO_AREA,
    businessId: BUSINESS,
    name: 'Patio',
    covers: 4,
    minParty: 1,
    maxParty: 4,
    sortOrder: 1,
    active: true,
    createdAt: NOW,
    updatedAt: NOW,
  });

  const facts: ServiceProviderFacts = {
    businessId: BUSINESS,
    name: 'The Old Hall',
    published: options.published ?? true,
    ownerUserId: OWNER,
    categoryIds: ['category-restaurants'],
    coordinates: null,
    country: 'GB',
    timezone: options.timezone === undefined ? ZONE : options.timezone,
  };

  const configStore = {
    get: async (key: string) => {
      if (!(key in config)) throw new Error(`no config for ${key}`);
      return config[key];
    },
  };
  /**
   * The engine's own front door, minus the queue: it looks the template up in
   * the catalogue and **asserts its variables**, exactly as
   * `NotificationsService.trigger` does. Without that, an announcer that
   * forgets a variable the catalogue requires passes every unit test and sends
   * nothing in production — the engine throws and the announcer's `safely()`
   * swallows it (found by the P81a review).
   */
  const notifications = {
    trigger: vi.fn(
      async (trigger: {
        templateKey: string;
        variables?: Record<string, unknown>;
        recipients: unknown[];
      }) => {
        const definition = NOTIFICATION_TEMPLATES.find(
          (candidate) => candidate.key === trigger.templateKey,
        );
        if (definition === undefined) {
          throw new Error(`no such template: ${trigger.templateKey}`);
        }
        assertVariables(definition.key, definition.variables, trigger.variables);
        return { notificationId: 'n', enqueued: 1 };
      },
    ),
  };
  const bus = {
    publish: vi.fn(async (_event: { name: string; payload: Record<string, unknown> }) => ({
      id: 'e',
    })),
  };
  const queue = {
    add: vi.fn(async () => ({ id: 'job' })),
    removed: [] as string[],
    queueFor() {
      return {
        remove: async (id: string) => {
          queue.removed.push(id);
        },
      };
    },
  };
  const timers = {
    scheduleReminders: vi.fn(async () => 2),
    cancelReminders: vi.fn(async () => undefined),
    scheduleClaimExpiry: vi.fn(async () => undefined),
    cancelClaimExpiry: vi.fn(async () => undefined),
    scheduleSurvey: vi.fn(async () => true),
    scheduleSurveyAnalysis: vi.fn(async () => undefined),
  };
  const cards = { describe: vi.fn(async () => null as unknown) };
  const ai = { isEnabled: vi.fn(async () => false), run: vi.fn(async () => ({ text: '' })) };
  const vault = {
    seal: (field: string, value: string) => ({
      envelope: Buffer.from(`${field}:${value}`),
      index: `idx:${value}`,
    }),
    open: (_field: string, envelope: Buffer) => envelope.toString().split(':').slice(1).join(':'),
  };
  const capabilities = {
    flagOn: vi.fn(async () => options.flagOn ?? true),
    facts: vi.fn(async () => facts),
    describe: vi.fn(async () => new Map([[BUSINESS, facts]])),
    allows: vi.fn(async (_facts: unknown, key: 'reservations' | 'kiosk' | 'guest_manager') =>
      facts.published ? (options.allows?.[key] ?? true) : false,
    ),
    assertGuestManager: vi.fn(async () => {
      if (!facts.published || !(options.allows?.guest_manager ?? true)) {
        throw new RestaurantRejectedError(
          'not_eligible',
          'This restaurant’s plan does not include the Guest Manager.',
          { featureKey: 'guest_manager' },
        );
      }
    }),
    worksBook: vi.fn(async () => options.worksBook ?? false),
    surveyFlagOn: vi.fn(async () => options.surveyFlagOn ?? true),
  } as unknown as RestaurantCapabilities;

  const venueBookings = {
    acceptedHoldings: async (_businessId: string, from: Date, to: Date) =>
      (options.venueHoldings ?? []).filter((holding) => holding.start < to && holding.end > from),
    acceptedWindows: async (_businessId: string, ids: readonly string[]) =>
      (options.acceptedVenueBookings ?? []).filter((booking) => ids.includes(booking.id)),
  };
  const venues = {
    bookingProfile: async () => ({
      id: BUSINESS,
      name: facts.name,
      bookable: true,
      capacity: options.venueCeiling ?? null,
      availability: null,
      timezone: facts.timezone,
    }),
  };

  const announcer = new RestaurantAnnouncer(
    bus as never,
    notifications as never,
    configStore as never,
  );
  const inventory = new ReservationInventoryService(
    store as never,
    venueBookings as never,
    venues as never,
    configStore as never,
    floorStore as never,
  );
  const partners = new ReservationPartnerRegistry(configStore as never);
  const estimator = new WaitEstimator(store as never, configStore as never, ai as never);
  const reservations = new ReservationService(
    store as never,
    inventory,
    capabilities,
    announcer,
    timers as never,
    partners,
    configStore as never,
    vault as never,
    cards as never,
    floorStore as never,
  );
  const waitlist = new WaitlistService(
    store as never,
    capabilities,
    estimator,
    announcer,
    timers as never,
    configStore as never,
    vault as never,
  );
  const settings = new ReservationSettingsService(
    store as never,
    capabilities,
    configStore as never,
  );
  const availability = new ReservationAvailabilityService(inventory, capabilities);
  const inbound = new InboundSmsRegistry();
  const pos = new PosRegistry(configStore as never);
  const rbac = {
    can: vi.fn(async (userId: string) => (options.frontOfHouse ?? []).includes(userId)),
  };
  const commitments = new TableCommitments(
    floorStore as never,
    store as never,
    venueBookings as never,
  );
  const floor = new FloorService(
    floorStore as never,
    store as never,
    commitments,
    capabilities,
    rbac as never,
    configStore as never,
  );
  const seating = new SeatingService(
    floorStore as never,
    store as never,
    commitments,
    reservations,
    waitlist,
    capabilities,
    configStore as never,
    operationsStore as never,
    pos,
  );
  // P97b · `RST-2`: everything around the floor, and the full kiosk.
  const guestbook = new GuestbookService(
    operationsStore as never,
    floorStore as never,
    store as never,
    capabilities,
    vault as never,
  );
  const texts = new GuestTextsService(
    operationsStore as never,
    store as never,
    capabilities,
    announcer,
    configStore as never,
    inbound,
    vault as never,
  );
  texts.onModuleInit();
  const toGo = new ToGoService(operationsStore as never, capabilities, announcer, vault as never);
  const guestManagerSettings = new GuestManagerSettingsService(
    operationsStore as never,
    store as never,
    reservations,
    capabilities,
    pos,
    configStore as never,
  );
  const kiosks = new KioskService(
    store as never,
    capabilities,
    waitlist,
    reservations,
    configStore as never,
    floorStore as never,
    commitments,
    guestbook,
  );

  const surveyStore = new FakeSurveyStore();
  const analyser = new SurveyAnalyser(configStore as never, ai as never);
  const surveys = new SurveyService(
    surveyStore as never,
    store as never,
    capabilities,
    announcer,
    analyser,
    timers as never,
    configStore as never,
    vault as never,
  );

  return {
    store,
    reservations,
    waitlist,
    settings,
    availability,
    kiosks,
    estimator,
    partners,
    surveys,
    surveyStore,
    floorStore,
    floor,
    seating,
    operationsStore,
    pos,
    inbound,
    guestbook,
    texts,
    toGo,
    guestManagerSettings,
    capabilities,
    notifications,
    bus,
    queue,
    timers,
    cards,
    ai,
    facts,
    config,
    sent: () =>
      notifications.trigger.mock.calls.map(([trigger]) => ({
        key: (trigger as { templateKey: string }).templateKey,
        variables: ((trigger as { variables?: Record<string, unknown> }).variables ?? {}) as Record<
          string,
          unknown
        >,
        recipients: (trigger as { recipients: unknown[] }).recipients,
      })),
    published: () =>
      bus.publish.mock.calls.map(([event]) => ({
        name: (event as { name: string }).name,
        payload: (event as { payload: Record<string, unknown> }).payload,
      })),
  };
}

/** The body a guest sends to hold a table at 19:00 on 2026-06-16. */
export function holdBody(overrides: Record<string, unknown> = {}) {
  return {
    startsAt: at('19:00').toISOString(),
    partySize: 2,
    areaId: null,
    guaranteeArea: false,
    linkCode: null,
    ...overrides,
  };
}

export function confirmBody(overrides: Record<string, unknown> = {}) {
  return {
    guestName: 'Ada Lovelace',
    phone: '+447700900123',
    email: null,
    specialRequests: null,
    paymentMethodId: null,
    ...overrides,
  };
}

export const DEFAULT_SETTINGS_WRITE = {
  ...DEFAULT_RESERVATION_SETTINGS,
  accepting: true,
  waitlistOpen: true,
};
