/**
 * How every request resolves its locale, timezone and formats (next-intl v4,
 * "without i18n routing").
 *
 * ## The resolution order, and why it is this order
 *
 * 1. **The `jg_locale` cookie** — an explicit choice. Somebody who switched the
 *    language means it, and nothing should override that.
 * 2. **`Accept-Language`** — what the browser is configured for. A reasonable
 *    guess for a first visit.
 * 3. **The default** — English.
 *
 * The account's own preference is deliberately *not* read here. It lives behind
 * `GET /me/profile`, which is an authenticated API round trip, and this function
 * runs on every render including for signed-out visitors. The sign-in flow sets
 * the cookie from the account instead, so step 1 carries it — one fetch at
 * sign-in rather than one per page.
 *
 * ## Timezone comes from the region, not the browser
 *
 * A Server Component has no access to the visitor's clock, and a server that
 * formatted in its own zone would show every event in UTC-or-wherever-it-runs.
 * `formattingFor` maps the country the API resolved to an IANA zone, which is
 * the same country every other regional rule in the platform keys on.
 */

import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';

import { LOCALE_COOKIE } from '@/lib/cookies';
import {
  DEFAULT_FORMATTING,
  DEFAULT_LOCALE,
  formattingFor,
  isLocale,
  localeFromAcceptLanguage,
  type Locale,
} from '@/i18n/locales';

/** The country header the API's geo step sets, mirrored by the ingress. */
const COUNTRY_HEADER = 'x-jeiger-country';

export default getRequestConfig(async () => {
  const [cookieStore, headerList] = await Promise.all([cookies(), headers()]);

  const locale = resolveLocale(
    cookieStore.get(LOCALE_COOKIE)?.value,
    headerList.get('accept-language'),
  );

  const formatting = formattingFor(headerList.get(COUNTRY_HEADER));

  return {
    locale,
    // The catalogue. `LOCALES` and `messages/` are checked against each other
    // by `test/unit/catalogues.test.ts` — which P30 wrote, after this comment
    // had cited a file that did not exist since P28.
    messages: (await import(`../../messages/${locale}.json`)).default as Record<string, unknown>,
    timeZone: formatting.timeZone,
    formats: {
      dateTime: {
        /** "12 Sep, 19:30" — an event time, which is the most common one here. */
        event: { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
        short: { day: 'numeric', month: 'short', year: 'numeric' },
      },
      number: {
        /**
         * Prices arrive as integer minor units (CLAUDE.md: no float money) and
         * are divided by 100 at the edge of rendering, never earlier.
         */
        currency: { style: 'currency', currency: formatting.currency },
      },
    },
    /*
     * A missing message renders its key rather than throwing.
     *
     * A half-translated catalogue is a normal state — copy lands after code —
     * and a thrown error would take down a page over a label. The key is
     * visible, which is what makes it get fixed.
     */
    onError() {
      // Intentionally silent: next-intl logs the miss in development, and in
      // production a missing-key warning per render is noise, not a signal.
    },
    getMessageFallback({ key }) {
      return key;
    },
  };
});

/** Step 1, then 2, then 3. Exported so a unit test can exercise the order. */
export function resolveLocale(
  cookieValue: string | undefined,
  acceptLanguage: string | null,
): Locale {
  if (isLocale(cookieValue)) return cookieValue;
  return localeFromAcceptLanguage(acceptLanguage) ?? DEFAULT_LOCALE;
}

export { DEFAULT_FORMATTING };
