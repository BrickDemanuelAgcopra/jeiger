import 'server-only';

/**
 * The phone box's country picker (TASK-133 · `EVT-6`, PRD §12 q1236).
 *
 * Built here, on the server, so `libphonenumber-js`'s metadata never reaches
 * the browser: the form gets a plain list and the action parses the number.
 * Every country the library can read, named in the viewer's language and
 * sorted by that name, each with its calling code.
 *
 * The default is the viewer's region — the `x-jeiger-country` header the
 * ingress sets, the same country `i18n/request.ts` formats by — when the
 * library knows it, and nothing otherwise: an unknown region gets no country
 * rather than a guessed one, and the box then takes a number with `+`.
 */

import { headers } from 'next/headers';
import { getCountries, getCountryCallingCode, isSupportedCountry } from 'libphonenumber-js';

import { COUNTRY_HEADER } from '@/i18n/locales';

export interface PhoneCountryOption {
  readonly value: string;
  readonly label: string;
}

export function phoneCountryOptions(locale: string): PhoneCountryOption[] {
  const names = new Intl.DisplayNames([locale], { type: 'region', fallback: 'code' });
  return getCountries()
    .map((code) => ({
      value: code,
      name: names.of(code) ?? code,
      calling: getCountryCallingCode(code),
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name, locale))
    .map((country) => ({ value: country.value, label: `${country.name} (+${country.calling})` }));
}

/** The viewer's region, when the phone library can read numbers for it. */
export async function viewerPhoneCountry(): Promise<string | undefined> {
  const country = (await headers()).get(COUNTRY_HEADER)?.trim().toUpperCase();
  return country !== undefined && isSupportedCountry(country) ? country : undefined;
}
