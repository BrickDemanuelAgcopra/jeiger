/**
 * `@jeiger/contracts/phone` — reading a phone number the way people type one
 * (`EVT-6`, TASK-130/133, PRD §12 q1236), for every surface that sends one.
 *
 * A subpath rather than the barrel, like `./crypto`: `libphonenumber-js/max`
 * carries the full numbering-plan metadata, and the browser barrel every web
 * route imports must not pull it in. The web reads with it in Server Actions
 * only; the phone app reads with it on the device, before anything is sent.
 *
 * ## The country is chosen, never guessed
 *
 * Spaces, dashes, dots and brackets are dropped, so `+1 (415) 555-0123` is
 * `+14155550123`. A number typed **with** `+` is read as written, whatever the
 * picker says (the API holds it to E.164). A number typed as it is dialled at
 * home — `0917 123 4567` — is read for the country the person picked beside
 * the box into E.164 (`+639171234567`); one not valid for that country is
 * returned as typed, so the shared schema refuses it beside the box rather
 * than a wrong pick inviting a stranger.
 */

import {
  getCountries,
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
} from 'libphonenumber-js/max';

const PHONE_PUNCTUATION = /[\s().-]/gu;

/**
 * What a phone box sends, from what was typed and the country picked beside it.
 * `undefined` for an empty box.
 */
export function typedPhoneOf(
  typed: string | undefined,
  country?: string | undefined,
): string | undefined {
  if (typed === undefined) return undefined;
  const phone = typed.replace(PHONE_PUNCTUATION, '');
  if (phone.length === 0) return undefined;
  if (phone.startsWith('+') || country === undefined || !isSupportedCountry(country)) return phone;
  const parsed = parsePhoneNumberFromString(phone, country);
  return parsed?.isValid() === true ? parsed.number : phone;
}

/** An ISO 3166-1 alpha-2 code the numbering plan knows, upper-cased, or `undefined`. */
export function phoneCountryOf(value: string | null | undefined): string | undefined {
  const code = value?.trim().toUpperCase();
  return code !== undefined && /^[A-Z]{2}$/u.test(code) && isSupportedCountry(code)
    ? code
    : undefined;
}

/** A country a phone box may be read for, with the code dialled before its numbers. */
export interface PhoneCountryChoice {
  readonly country: string;
  readonly callingCode: string;
}

/** Every country the numbering plan knows, in the metadata's own order. */
export function phoneCountryChoices(): readonly PhoneCountryChoice[] {
  return getCountries().map((country) => ({
    country,
    callingCode: getCountryCallingCode(country),
  }));
}
