/**
 * What the business's booking screens say (TASK-311): the dashboard's English
 * (`apps/business/messages/en.json`), since the phone has no message catalogue.
 * Each table is total, so a new status is a compile error rather than a raw key.
 */

import type {
  ReservationHostActionName,
  ReservationSource,
  ReservationStatus,
  VenueBookingStatus,
  WaitlistHostActionName,
  WaitlistStatus,
} from '@jeiger/contracts';
import type { BadgeTone } from '@jeiger/ui-native';

interface Status {
  readonly label: string;
  readonly tone: BadgeTone;
}

export const VENUE_BOOKING_STATUS = {
  requested: { label: 'Requested', tone: 'warning' },
  proposed_time: { label: 'Time proposed', tone: 'warning' },
  accepted: { label: 'Accepted', tone: 'success' },
  declined: { label: 'Declined', tone: 'danger' },
  cancelled: { label: 'Withdrawn', tone: 'neutral' },
  held: { label: 'Held (instant)', tone: 'warning' },
  expired: { label: 'Hold expired', tone: 'neutral' },
} as const satisfies Record<VenueBookingStatus, Status>;

export const BOOK_STATUS = {
  held: { label: 'Held', tone: 'warning' },
  confirmed: { label: 'Confirmed', tone: 'success' },
  arrived: { label: 'Arrived', tone: 'uv' },
  seated: { label: 'Seated', tone: 'uv' },
  completed: { label: 'Finished', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  no_show: { label: 'No-show', tone: 'danger' },
  expired: { label: 'Hold expired', tone: 'neutral' },
} as const satisfies Record<ReservationStatus, Status>;

export const LINE_STATUS = {
  waiting: { label: 'Waiting', tone: 'uv' },
  notified: { label: 'Table ready', tone: 'warning' },
  seated: { label: 'Seated', tone: 'neutral' },
  no_show: { label: 'No-show', tone: 'neutral' },
  cancelled: { label: 'Left the line', tone: 'neutral' },
  removed: { label: 'Removed', tone: 'neutral' },
} as const satisfies Record<WaitlistStatus, Status>;

export const RESERVATION_SOURCE_LABEL = {
  app: 'Booked in the app',
  link: 'Booking link',
  host: 'Taken by you',
  kiosk: 'Kiosk',
  partner: 'Partner',
  phone: 'AI receptionist',
} as const satisfies Record<ReservationSource, string>;

/** `confirm`: asked before an act that ends a booking and cannot be undone. */
export interface HostAction {
  readonly label: string;
  readonly confirm?: string;
}

export const RESERVATION_ACTION: Readonly<Record<ReservationHostActionName, HostAction>> = {
  arrive: { label: 'Arrived' },
  seat: { label: 'Seat' },
  complete: { label: 'Finished' },
  no_show: {
    label: 'No-show',
    confirm: 'Record a no-show? The guest is told, and it cannot be undone.',
  },
  cancel: { label: 'Cancel', confirm: 'Cancel this booking? The guest is told.' },
};

export const WAITLIST_ACTION: Readonly<Record<WaitlistHostActionName, HostAction>> = {
  notify: { label: 'Tell them' },
  seat: { label: 'Seat' },
  remove: { label: 'Remove', confirm: 'Take this party out of the line?' },
  no_show: { label: 'No-show', confirm: 'Record a no-show? This cannot be undone.' },
};

/** "high_chair" as "High chair": the config's own key, readable. */
export function requestLabel(key: string): string {
  const words = key.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}
