import 'server-only';

/**
 * The phone box's country picker (TASK-133 · `EVT-6`, PRD §12 q1236).
 *
 * Built here, on the server, so `libphonenumber-js`'s metadata never reaches
 * the browser: the form gets a plain list and the action parses the number.
 * Every country the library can read, named in the viewer's language and
 * sorted by that name, each with its calling code.
 *
 * ## The default
 *
 * The first header-only default was always "No country" on prod: nothing sets
 * `x-jeiger-country`, and jeiger.com is nginx-direct with no Cloudflare, so
 * there is no `cf-ipcountry` either (prod operator, 2026-10-22; TASK-144). The
 * default is now the first of these that answers a country the library reads:
 *
 * 0. the host's last pick, kept in {@link PHONE_COUNTRY_COOKIE};
 * 1. the visitor country the API reads from the header `geo.ip_headers` names
 *    (`GET /geo/resolve?source=ip`, with this request's edge headers);
 * 2. the signed-in account's `country`;
 * 3. the country of the account's own phone number;
 * 4. the `Accept-Language` region subtag (`en-PH` → PH);
 * 5. none — the box then takes a number with `+`.
 *
 * (2) and (3) are one `GET /me/country-hints`, which answers two country
 * codes and never the number. Each source is asked only when every earlier
 * one came back empty, so a remembered pick costs no API call at all.
 */

import { cookies, headers } from 'next/headers';
import { getCountries, getCountryCallingCode, isSupportedCountry } from 'libphonenumber-js';
import type { MyCountryHints, ResolvedLocation } from '@jeiger/contracts';

import { cookiesAreSecure, httpOnlyFlags, PHONE_COUNTRY_COOKIE } from '@/lib/cookies';
import type { PhoneCountryDefault, PhoneCountryStep } from '@/lib/participant-form';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { serverEnv } from '@/lib/server/env';
import { accessToken } from '@/lib/server/session';

/** A year: the host who invites from one country keeps doing so. */
const PHONE_COUNTRY_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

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

/** One step of the default: asked only when every earlier step had nothing. */
export type PhoneCountrySource = readonly [
  PhoneCountryStep,
  () => Promise<string | null | undefined>,
];

/** A code the phone library reads, upper-cased, or `undefined`. */
export function phoneCountryOf(value: string | null | undefined): string | undefined {
  const code = value?.trim().toUpperCase();
  return code !== undefined && /^[A-Z]{2}$/u.test(code) && isSupportedCountry(code)
    ? code
    : undefined;
}

/** The first source, in order, that answers a country the library reads. */
export async function firstPhoneCountry(
  sources: readonly PhoneCountrySource[],
): Promise<PhoneCountryDefault | undefined> {
  for (const [step, read] of sources) {
    // Each step is asked only when the earlier ones had nothing: in order, on purpose.
    // oxlint-disable-next-line no-await-in-loop
    const country = phoneCountryOf(await read().catch(() => undefined));
    if (country !== undefined) return { country, step };
  }
  return undefined;
}

/**
 * The region of the first `Accept-Language` range that has one, by quality
 * (`en-PH,en;q=0.9` → PH). A numeric region (`es-419`) is not a country.
 */
export function acceptLanguageCountry(header: string | null): string | undefined {
  if (header === null) return undefined;
  const ranges = header
    .split(',')
    .map((part, order) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { tag: tag.trim(), quality: q === undefined ? 1 : Number(q.slice(2)), order };
    })
    .filter((range) => range.tag.length > 0 && range.tag !== '*' && range.quality > 0)
    .toSorted((a, b) => b.quality - a.quality || a.order - b.order);
  for (const { tag } of ranges) {
    try {
      const country = phoneCountryOf(new Intl.Locale(tag).region);
      if (country !== undefined) return country;
    } catch {
      // Not a language tag; the next range may be.
    }
  }
  return undefined;
}

/** The phone box's default country for this request and the step that answered, or `undefined`. */
export async function viewerPhoneDefault(): Promise<PhoneCountryDefault | undefined> {
  const [store, inbound, token] = await Promise.all([cookies(), headers(), accessToken()]);
  let hints: Promise<MyCountryHints | null> | undefined;
  const accountHints = (): Promise<MyCountryHints | null> => {
    hints ??=
      token === undefined
        ? Promise.resolve(null)
        : forwardedFromHeaders().then((forward) =>
            apiFetch<MyCountryHints>({ forward, path: '/me/country-hints', accessToken: token }),
          );
    return hints;
  };

  return firstPhoneCountry([
    ['remembered', async () => store.get(PHONE_COUNTRY_COOKIE)?.value],
    [
      'edge',
      async () =>
        (
          await apiFetch<ResolvedLocation>({
            forward: await forwardedFromHeaders(),
            path: '/geo/resolve?source=ip',
          })
        ).country,
    ],
    ['account', async () => (await accountHints())?.country],
    ['phone', async () => (await accountHints())?.phoneCountry],
    ['language', async () => acceptLanguageCountry(inbound.get('accept-language'))],
  ]);
}

/**
 * Keep the host's pick for the next participant they add (step 0). A
 * two-letter code the library reads, and nothing else; choosing "No country"
 * forgets it, so the default is inferred again.
 */
export async function rememberPhoneCountry(picked: string | undefined): Promise<void> {
  const store = await cookies();
  const country = phoneCountryOf(picked);
  if (country === undefined) {
    store.delete(PHONE_COUNTRY_COOKIE);
    return;
  }
  const secure = cookiesAreSecure(serverEnv().NEXT_PUBLIC_SITE_URL);
  store.set(
    PHONE_COUNTRY_COOKIE,
    country,
    httpOnlyFlags({ secure, maxAge: PHONE_COUNTRY_MAX_AGE_SECONDS }),
  );
}
