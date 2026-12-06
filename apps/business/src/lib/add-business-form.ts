/**
 * Turning what a business owner types into the payload `POST
 * /businesses/submissions` takes (`BIZ-2`, TASK-195b).
 *
 * ## Why this exists
 *
 * The owner's first Add a business on prod (2026-10-26) ended at "That business
 * could not be submitted." and nothing reached the API: the shared
 * `AddBusinessPayloadSchema` refused the form before it was sent, and the form
 * never said which field. The schema is right — an E.164 phone, an absolute
 * URL, an ISO country and a pin are what the listing stores — but nobody types
 * `+14155550123`, `https://` or `40.7128` from memory. So the form takes what
 * people actually have and this turns it into the strict shape:
 *
 * - a phone as written locally (`(415) 555-0123`), read for the chosen country;
 * - a website without its scheme (`example.com`);
 * - a pin as `lat, lng`, or a Google / Apple / OpenStreetMap link pasted from
 *   the address bar.
 *
 * Anything that still cannot be read is passed through unchanged, so the
 * schema refuses it and the field shows why.
 */

import { isSupportedCountry, parsePhoneNumberFromString } from 'libphonenumber-js';

export interface Pin {
  readonly latitude: number;
  readonly longitude: number;
}

/** The E.164 form of `raw` read for `country`, or `raw` as typed if it is not a number. */
export function normalisePhone(raw: string, country: string | undefined): string {
  const region = country !== undefined && isSupportedCountry(country) ? country : undefined;
  const parsed = parsePhoneNumberFromString(raw, region);
  return parsed?.isValid() === true ? parsed.number : raw;
}

/** `example.com` → `https://example.com`; anything with a scheme is left alone. */
export function normaliseWebsite(raw: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `https://${raw}`;
}

const NUMBER = String.raw`(-?\d{1,3}(?:\.\d+)?)`;

/*
 * Most specific first. A Google place link carries both the viewport (`@`) and
 * the place itself (`!3d…!4d…`), and the place is the shop.
 */
const PIN_PATTERNS: readonly RegExp[] = [
  new RegExp(String.raw`!3d${NUMBER}!4d${NUMBER}`, 'u'),
  new RegExp(
    String.raw`[?&](?:q|query|ll|sll|daddr|destination|mlat)=${NUMBER}(?:,|%2C)\s*${NUMBER}`,
    'iu',
  ),
  new RegExp(String.raw`@${NUMBER},${NUMBER}`, 'u'),
  new RegExp(String.raw`#map=\d+/${NUMBER}/${NUMBER}`, 'u'),
  new RegExp(String.raw`^\s*${NUMBER}\s*[,;\s]\s*${NUMBER}\s*$`, 'u'),
];

/**
 * The pin in `raw`, or `undefined` when there is none.
 *
 * `(0, 0)` is refused here as the API refuses it: it is what a form submits
 * when nothing was ever placed.
 */
export function parsePin(raw: string | undefined): Pin | undefined {
  if (raw === undefined) return undefined;
  const text = raw.trim();

  for (const pattern of PIN_PATTERNS) {
    const match = pattern.exec(text);
    if (match === null) continue;
    const latitude = Number(match[1]);
    const longitude = Number(match[2]);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return undefined;
    if (Math.abs(latitude) < 1e-7 && Math.abs(longitude) < 1e-7) return undefined;
    return { latitude, longitude };
  }

  return undefined;
}

/** The address as one line for a geocoder, or `undefined` with no street. */
export function addressQuery(parts: {
  readonly line1?: string | undefined;
  readonly locality?: string | undefined;
  readonly region?: string | undefined;
  readonly postalCode?: string | undefined;
  readonly country?: string | undefined;
}): string | undefined {
  if (parts.line1 === undefined) return undefined;
  const query = [parts.line1, parts.locality, parts.region, parts.postalCode, parts.country]
    .filter((part): part is string => part !== undefined)
    .join(', ');
  return query.length >= 2 ? query.slice(0, 300) : undefined;
}

/**
 * Which form control a field error belongs to.
 *
 * The schema's paths (`address.line1`, `coordinates.latitude`,
 * `categoryIds.0`) are the payload's, and the API's own 422 prefixes them with
 * `payload.`; the form's controls are flat.
 */
export function controlFor(path: string): string {
  const bare = path.replace(/^payload\./u, '');
  if (bare.startsWith('coordinates')) return 'pin';
  if (bare.startsWith('categoryIds')) return 'categoryIds';
  if (bare.startsWith('address.')) return bare.slice('address.'.length).split('.')[0] ?? bare;
  return bare.split('.')[0] ?? bare;
}

/**
 * The chosen primary category moved to the front (TASK-271): an add carries no
 * `primaryCategoryId`, and the listing it creates makes its first category
 * the primary. A primary that is not among the ticked ones changes nothing.
 */
export function primaryFirst(ids: readonly string[], primary: string | undefined): string[] {
  if (primary === undefined || !ids.includes(primary)) return [...ids];
  return [primary, ...ids.filter((id) => id !== primary)];
}
