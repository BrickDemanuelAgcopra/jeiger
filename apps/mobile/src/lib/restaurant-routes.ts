/**
 * Where the phone's restaurant screens live, and the reading of their
 * parameters (P94e · TASK-094e · `RST-1`).
 *
 * The two paths a notification carries — `/reservations/{{reservationId}}` and
 * `/waitlist/{{partyId}}` — and the texted `/waitlist/status?t=` are
 * `@jeiger/contracts`' (`reservationPath`, `waitlistPartyPath`,
 * `waitlistStatusPath`), because the seeded copy, the web's routes and these
 * screens never import each other (q541). `test/p94e-restaurant.test.tsx`
 * resolves each through `pathFromDeepLink` to a screen file. What is left here
 * is the app's own: the listing's two sub-screens, and parameter readers kept
 * out of the route files (a route file exports its screen and nothing else).
 */

import type { Href } from 'expo-router';
import { BookingLinkCodeSchema, IdSchema } from '@jeiger/contracts';

/** My bookings and my places in line — one screen, as on the web. */
export const MY_BOOKINGS_PATH = '/reservations' satisfies Href;

/** A restaurant's Reserve screen, by its listing slug. */
export function reservePath(slug: string, linkCode?: string): Href {
  const base = `/biz/${encodeURIComponent(slug)}/reserve` as const;
  return linkCode === undefined ? base : `${base}?link=${encodeURIComponent(linkCode)}`;
}

/** A restaurant's Join Waitlist screen, by its listing slug. */
export function joinWaitlistPath(slug: string): Href {
  return `/biz/${encodeURIComponent(slug)}/waitlist`;
}

/** A restaurant's menus and Order options (P98c · `RST-3`), by its listing slug. */
export function menuPath(slug: string): Href {
  return `/biz/${encodeURIComponent(slug)}/menu`;
}

/** Expo Router hands a repeated parameter over as an array; the first is the one. */
function first(value: string | string[] | undefined): string | undefined {
  const one = Array.isArray(value) ? value[0] : value;
  return one === undefined || one.length === 0 ? undefined : one;
}

/** A hold's id from `?hold=`, or nothing: a value that is not an id is a hold nobody has. */
export function readHoldParam(value: string | string[] | undefined): string | undefined {
  const raw = first(value);
  return raw !== undefined && IdSchema.safeParse(raw).success ? raw : undefined;
}

/** A booking link's code from `?link=`, kept only when it has the published shape. */
export function readLinkCodeParam(value: string | string[] | undefined): string | undefined {
  const raw = first(value);
  return raw !== undefined && BookingLinkCodeSchema.safeParse(raw).success ? raw : undefined;
}

/** The texted status token from `?t=`. Its shape is the API's to judge. */
export function readTokenParam(value: string | string[] | undefined): string | undefined {
  return first(value);
}
