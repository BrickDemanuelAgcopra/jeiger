/**
 * The country a phone box is read for (`EVT-6`, PRD §12 q1236), on the phone.
 *
 * The web draws a country picker beside every participant's phone box and
 * reads a number typed without `+` for that country (TASK-133). The phone
 * sent what was typed, so `415 555 0123` reached the API as-is and came back
 * "That participant is not well formed." (TASK-228). The reading itself is
 * `@jeiger/contracts/phone`'s, shared with the web; this module only lists the
 * choices and finds where the picker starts.
 *
 * ## Where the picker starts
 *
 * The web's order without its cookie: where the request comes from
 * (`GET /geo/resolve?source=ip`), the account's own country, the country of the
 * account's verified number (`GET /me/country-hints`), then the device's
 * language region. Each read failing is "no answer", never an error: the
 * picker is always shown and the person can change it.
 */

import {
  MyCountryHintsSchema,
  ResolvedLocationSchema,
  type MyCountryHints,
} from '@jeiger/contracts';
import { phoneCountryChoices, phoneCountryOf } from '@jeiger/contracts/phone';

import { api } from './api/client';

export interface PhoneCountryOption {
  readonly value: string;
  readonly label: string;
}

/**
 * A region's name in the device's language, or its code where the runtime has
 * no `Intl.DisplayNames` (Hermes builds without the full ICU data).
 */
function regionNamer(): (code: string) => string {
  try {
    const names = new Intl.DisplayNames(undefined, { type: 'region', fallback: 'code' });
    return (code) => names.of(code) ?? code;
  } catch {
    return (code) => code;
  }
}

/** Every country the numbering plan knows, named and sorted, each with its calling code. */
export function phoneCountryOptions(): PhoneCountryOption[] {
  const name = regionNamer();
  const named = phoneCountryChoices().map((choice) => ({
    value: choice.country,
    name: name(choice.country),
    calling: choice.callingCode,
  }));
  // `.sort()` on the copy `map` made: Hermes has no `toSorted` (P94e).
  named.sort((a, b) => a.name.localeCompare(b.name));
  return named.map((choice) => ({
    value: choice.value,
    label: `${choice.name} (+${choice.calling})`,
  }));
}

/** The region of a BCP 47 tag (`en-US`, `fil_PH`), read without `Intl.Locale`. */
export function regionOfLocale(tag: string | undefined): string | undefined {
  const match = /^[A-Za-z]{2,3}(?:[-_][A-Za-z]{4})?[-_]([A-Za-z]{2})(?:$|[-_])/u.exec(tag ?? '');
  return phoneCountryOf(match?.[1]);
}

function deviceRegion(): string | undefined {
  try {
    return regionOfLocale(new Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    return undefined;
  }
}

/** The first country the sources answer, in order; `undefined` when none does. */
export async function firstPhoneCountry(
  sources: readonly (() => Promise<string | null | undefined>)[],
): Promise<string | undefined> {
  for (const read of sources) {
    // Each source is asked only when the earlier ones had nothing: in order, on purpose.
    // oxlint-disable-next-line no-await-in-loop
    const country = phoneCountryOf(await read().catch(() => undefined));
    if (country !== undefined) return country;
  }
  return undefined;
}

/** Where the participant row's country picker starts. */
export function defaultPhoneCountry(): Promise<string | undefined> {
  let hints: Promise<MyCountryHints> | undefined;
  const hinted = (): Promise<MyCountryHints> => {
    hints ??= api({ path: '/me/country-hints' }, MyCountryHintsSchema);
    return hints;
  };
  return firstPhoneCountry([
    async () => (await api({ path: '/geo/resolve?source=ip' }, ResolvedLocationSchema)).country,
    async () => (await hinted()).country,
    async () => (await hinted()).phoneCountry,
    async () => deviceRegion(),
  ]);
}
