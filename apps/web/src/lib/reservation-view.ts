/**
 * Where the restaurant pages live, and the few things they work out (P81b ·
 * `RST-1`).
 *
 * Pure and client-importable. The *rules* — which controls a booking offers,
 * how a day's slots are grouped, where a link points — are in
 * `@jeiger/contracts`, because the phone draws the same screens at TASK-094
 * and a second copy could decide differently. What is left here is this app's
 * own: typed route helpers and the reading of its own forms.
 *
 * ## The three paths that are not free choices
 *
 * `/reservations/:id`, `/waitlist/:id` and `/waitlist/status?t=` are already
 * what `RestaurantAnnouncer` builds every reservation and waitlist message
 * from. They are re-exported through the contracts helpers rather than written
 * again, so this app cannot move one without the test that pins the seeded
 * copy failing (PRD §12 q541).
 */

import {
  bookingLinkPath,
  reservationPath,
  waitlistPartyPath,
  waitlistStatusPath,
} from '@jeiger/contracts';

/** My reservations. */
export const MY_RESERVATIONS_PATH = '/reservations';

/** My places in line. */
export const MY_WAITLIST_PATH = '/waitlist';

export { bookingLinkPath, reservationPath, waitlistPartyPath, waitlistStatusPath };

/** The Reserve page of one restaurant, by its listing slug. */
export function reservePath(slug: string): string {
  return `/biz/${encodeURIComponent(slug)}/reserve`;
}

/** The Join Waitlist page of one restaurant, by its listing slug. */
export function joinWaitlistPath(slug: string): string {
  return `/biz/${encodeURIComponent(slug)}/waitlist`;
}

/**
 * The query a Reserve page carries between its steps.
 *
 * The date, the party and — once a table is held — the booking itself. In the
 * URL rather than in component state so that a reload, a back button and a
 * link pasted to whoever is coming to dinner all mean the same thing.
 */
export interface ReserveQuery {
  readonly date: string | undefined;
  readonly partySize: number | undefined;
  readonly hold: string | undefined;
  readonly linkCode: string | undefined;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * Read the Reserve page's query, keeping only values of the right shape.
 *
 * Anything else is dropped rather than corrected: a hand-edited `?partySize=`
 * should fall back to the page's default, not become an error, and a
 * `?hold=` that is not an id is a hold this account does not have.
 */
export function readReserveQuery(
  query: Readonly<Record<string, string | string[] | undefined>>,
): ReserveQuery {
  const first = (name: string): string | undefined => {
    const value = query[name];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  };

  const rawParty = first('partySize');
  const partySize =
    rawParty !== undefined && /^\d{1,3}$/u.test(rawParty)
      ? Number.parseInt(rawParty, 10)
      : undefined;

  const date = first('date');
  const code = first('link');

  return {
    date: date !== undefined && DATE.test(date) ? date : undefined,
    partySize,
    hold: first('hold'),
    linkCode: code !== undefined && /^[A-Za-z0-9]{10}$/u.test(code) ? code : undefined,
  };
}

/** The Reserve page with a step's values in it. */
export function reserveStepPath(
  slug: string,
  values: {
    readonly date?: string | undefined;
    readonly partySize?: number | undefined;
    readonly hold?: string | undefined;
    readonly linkCode?: string | undefined;
  },
): string {
  const query = new URLSearchParams();
  if (values.date !== undefined) query.set('date', values.date);
  if (values.partySize !== undefined) query.set('partySize', String(values.partySize));
  if (values.hold !== undefined) query.set('hold', values.hold);
  if (values.linkCode !== undefined) query.set('link', values.linkCode);
  const text = query.toString();
  return text.length === 0 ? reservePath(slug) : `${reservePath(slug)}?${text}`;
}

/**
 * Whole minutes until an instant, never negative.
 *
 * Minutes rather than a clock time, for the reason P60's notices give: the
 * reader's zone is theirs, and "4 minutes left" is true everywhere. `now` is a
 * parameter so a server-painted countdown and a client tick agree on the first
 * frame.
 */
export function minutesUntil(iso: string, now: Date): number {
  const ms = Date.parse(iso) - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / 60_000);
}

/** The party sizes a restaurant's terms allow, for the picker. */
export function partySizeChoices(minParty: number, maxParty: number): readonly number[] {
  if (maxParty < minParty) return [minParty];
  return Array.from({ length: maxParty - minParty + 1 }, (_, index) => minParty + index);
}
