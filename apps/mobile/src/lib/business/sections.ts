/**
 * What a business offers on the phone (TASK-310 · `BIZ-14`; PDD §8.16).
 *
 * The daily sections only. Each names the permission its dashboard section asks
 * for, never a role, and `native` says whether the phone has the screen yet; the
 * others open the same path on the web dashboard. TASK-311 and TASK-312 turn
 * theirs on here.
 */

import {
  BUSINESS_THREAD_SUBJECT_TYPES,
  type BusinessThreadStatus,
  type MyBusiness,
  type PermissionKey,
} from '@jeiger/contracts';
import type { IconName } from '@jeiger/ui-native';

export interface BusinessSection {
  /** The path under `/b/:businessId/`, the dashboard's own. */
  readonly segment: string;
  readonly label: string;
  readonly icon: IconName;
  readonly permission: PermissionKey;
  readonly native: boolean;
  /** Drawn only for a listing that can be booked as a venue. */
  readonly venueOnly?: boolean;
}

const SECTIONS: readonly BusinessSection[] = [
  {
    segment: 'inbox',
    label: 'Messages and leads',
    icon: 'message-circle',
    permission: 'permission.inbox.manage',
    native: true,
  },
  {
    segment: 'bookings',
    label: 'Venue bookings',
    icon: 'calendar',
    permission: 'permission.reservation.manage',
    native: false,
    venueOnly: true,
  },
  {
    segment: 'reservations',
    label: 'Reservations and waitlist',
    icon: 'clock',
    permission: 'permission.reservation.manage',
    native: false,
  },
  {
    segment: 'gifts',
    label: 'Gifts',
    icon: 'gift',
    permission: 'permission.gift.redeem',
    native: false,
  },
  {
    segment: 'reviews',
    label: 'Reviews',
    icon: 'star',
    permission: 'permission.business.edit',
    native: false,
  },
];

type Held = Pick<MyBusiness, 'permissions' | 'venueCapable'>;

export function mayHere(business: Held, permission: PermissionKey): boolean {
  return business.permissions.includes(permission);
}

/** The sections this account may work in at this listing. */
export function sectionsFor(business: Held): readonly BusinessSection[] {
  return SECTIONS.filter(
    (section) =>
      mayHere(business, section.permission) &&
      (section.venueOnly !== true || business.venueCapable),
  );
}

/** "Makati, Metro Manila", or nothing for a listing with no address yet. */
export function placeOf(business: Pick<MyBusiness, 'locality' | 'region'>): string {
  return [business.locality, business.region].filter((part) => part !== null).join(', ');
}

export const THREAD_STATUS_LABELS: Readonly<Record<BusinessThreadStatus, string>> = {
  new: 'New',
  open: 'Open',
  replied: 'Replied',
  archived: 'Archived',
  spam: 'Spam',
};

/** What a thread is about. A type this build does not know reads as a message. */
export function threadSubjectLabel(subjectType: string | null): string {
  switch (subjectType) {
    case BUSINESS_THREAD_SUBJECT_TYPES.venueBooking:
      return 'Venue request';
    case BUSINESS_THREAD_SUBJECT_TYPES.themeNotice:
      return 'Theme notice';
    case BUSINESS_THREAD_SUBJECT_TYPES.serviceLead:
      return 'Quote request';
    case BUSINESS_THREAD_SUBJECT_TYPES.tournamentHold:
      return 'Tournament request';
    default:
      return 'Message';
  }
}
