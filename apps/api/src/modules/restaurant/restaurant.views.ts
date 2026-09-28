/**
 * Rows → the contracts' wire shapes (P81 · `RST-1`). Pure: whatever a view
 * needs beyond its row (a business's name, an area's name, an opened contact,
 * a place in line) is passed in, so nothing here reads a store or a vault.
 *
 * The guest's contact appears only in the **business** shapes; a guest's own
 * shapes carry no number, and a kiosk's carry no name.
 */

import {
  DEFAULT_RESERVATION_SETTINGS,
  bookingLinkPath,
  claimDeadline,
  type BookingLink,
  type BusinessReservation,
  type BusinessWaitlistParty,
  type GuestHistory,
  type Kiosk,
  type Reservation,
  type ReservationArea,
  type ReservationSettings,
  type ReservationShift,
  type WaitlistParty,
} from '@jeiger/contracts';

import type {
  ReservationAreaRow,
  ReservationLinkRow,
  ReservationRow,
  ReservationSettingsRow,
  ReservationShiftRow,
  RestaurantKioskRow,
  WaitlistPartyRow,
} from './entities/restaurant.entities.js';

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

export function toSettings(
  businessId: string,
  row: ReservationSettingsRow | null,
): ReservationSettings {
  const source = row ?? { ...DEFAULT_RESERVATION_SETTINGS, updatedAt: null };
  return {
    businessId,
    accepting: source.accepting,
    waitlistOpen: source.waitlistOpen,
    intervalMinutes: source.intervalMinutes,
    minParty: source.minParty,
    maxParty: source.maxParty,
    durations: source.durations.map((rule) => ({ ...rule })),
    minNoticeMinutes: source.minNoticeMinutes,
    maxDaysAhead: source.maxDaysAhead,
    policy: { ...source.policy },
    updatedAt: iso(source.updatedAt),
  };
}

export function toShift(row: ReservationShiftRow): ReservationShift {
  return {
    id: row.id,
    name: row.name,
    windows: row.windows,
    intervalMinutes: row.intervalMinutes,
    maxParty: row.maxParty,
    active: row.active,
  };
}

export function toArea(row: ReservationAreaRow): ReservationArea {
  return {
    id: row.id,
    name: row.name,
    covers: row.covers,
    minParty: row.minParty,
    maxParty: row.maxParty,
    sortOrder: row.sortOrder,
    active: row.active,
  };
}

/**
 * @param webBaseUrl the consumer origin (`notification.web_base_url`), so the
 * URL a restaurant copies is the origin its guests are already texted. Passed
 * in rather than read here, because this module reads nothing.
 */
export function toLink(
  row: ReservationLinkRow,
  reservations: number,
  webBaseUrl: string,
): BookingLink {
  return {
    id: row.id,
    businessId: row.businessId,
    code: row.code,
    label: row.label,
    source: row.source,
    active: row.active,
    reservations,
    url: `${webBaseUrl.replace(/\/+$/u, '')}${bookingLinkPath(row.code)}`,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface ReservationLabels {
  readonly businessName: string | null;
  readonly areaName: string | null;
}

export function toReservation(row: ReservationRow, labels: ReservationLabels): Reservation {
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: labels.businessName,
    code: row.code,
    status: row.status,
    source: row.source,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    partySize: row.partySize,
    areaId: row.areaId,
    areaName: labels.areaName,
    requestedAreaId: row.requestedAreaId,
    areaGuaranteed: row.areaGuaranteed,
    guestName: row.guestName,
    specialRequests: row.specialRequests,
    holdExpiresAt: row.status === 'held' ? iso(row.holdExpiresAt) : null,
    cardHeld: row.cardMethodId !== null,
    policy: { ...row.policy },
    feeDueMinor: row.feeDueMinor,
    feeCurrency: row.feeCurrency,
    lateCancel: row.lateCancel,
    cancelledBy: row.cancelledBy,
    confirmedAt: iso(row.confirmedAt),
    arrivedAt: iso(row.arrivedAt),
    seatedAt: iso(row.seatedAt),
    closedAt: iso(row.closedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface BusinessReservationExtras extends ReservationLabels {
  readonly guestPhone: string | null;
  readonly guestEmail: string | null;
  readonly guestHistory: GuestHistory;
}

export const EMPTY_GUEST_HISTORY: GuestHistory = { visits: 0, noShows: 0, lateCancels: 0 };

export function toBusinessReservation(
  row: ReservationRow,
  extras: BusinessReservationExtras,
): BusinessReservation {
  return {
    ...toReservation(row, extras),
    guestPhone: extras.guestPhone,
    guestEmail: extras.guestEmail,
    hasAccount: row.userId !== null,
    linkId: row.linkId,
    partnerKey: row.partnerKey,
    hostNote: row.hostNote,
    guestRequests: [...(row.guestRequests ?? [])],
    guestHistory: { ...extras.guestHistory },
  };
}

export interface PartyPlace {
  readonly businessName: string | null;
  readonly position: number | null;
  readonly partiesAhead: number | null;
  readonly estimatedWaitMinutes: number | null;
  readonly claimWindowMinutes: number;
}

export function toParty(row: WaitlistPartyRow, place: PartyPlace): WaitlistParty {
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: place.businessName,
    status: row.status,
    source: row.source,
    partySize: row.partySize,
    guestName: row.guestName,
    position: place.position,
    partiesAhead: place.partiesAhead,
    quotedWaitMinutes: row.quotedWaitMinutes,
    quotedSource: row.quotedSource,
    estimatedWaitMinutes: place.estimatedWaitMinutes,
    joinedAt: row.joinedAt.toISOString(),
    notifiedAt: iso(row.notifiedAt),
    claimDeadline:
      row.status === 'notified' && row.notifiedAt !== null
        ? claimDeadline(row.notifiedAt, place.claimWindowMinutes).toISOString()
        : null,
    closedAt: iso(row.closedAt),
  };
}

export function toBusinessParty(
  row: WaitlistPartyRow,
  place: PartyPlace,
  guestPhone: string | null,
): BusinessWaitlistParty {
  return {
    ...toParty(row, place),
    guestPhone,
    note: row.note,
    requests: [...(row.requests ?? [])],
    hasAccount: row.userId !== null,
  };
}

export function toKiosk(row: RestaurantKioskRow): Kiosk {
  return {
    id: row.id,
    businessId: row.businessId,
    name: row.name,
    locale: row.locale,
    languages: [...(row.languages ?? [])],
    active: row.active,
    lastSeenAt: iso(row.lastSeenAt),
    createdAt: row.createdAt.toISOString(),
    revokedAt: iso(row.revokedAt),
  };
}
