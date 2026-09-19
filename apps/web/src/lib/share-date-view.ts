/**
 * How the Share Date page writes a moment (P72 · `DATE-6`; fixed at P75).
 *
 * The page draws times **in the date's own zone, with the zone named**,
 * because the friend reading it may be somewhere else. P72 wrote that as
 * `{ dateStyle, timeStyle, timeZoneName }`, which ECMA-402 forbids — a style
 * option may not be combined with an explicit component — so every render
 * threw `TypeError: Invalid option` and every trusted contact saw an error
 * page. Found by the Phase 3 gate's journey, the first run to open a link.
 *
 * The same output from components, which may be combined with `timeZoneName`.
 */

const FULL: Intl.DateTimeFormatOptions = {
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
};

const MEDIUM: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
};

/** `iso` in `zone`, the zone named; `full` for the date itself, `medium` for the link's expiry. */
export function formatZonedMoment(
  iso: string,
  zone: string,
  locale: string,
  detail: 'full' | 'medium',
): string {
  return new Intl.DateTimeFormat(locale, {
    ...(detail === 'full' ? FULL : MEDIUM),
    timeZone: zone,
  }).format(new Date(iso));
}
