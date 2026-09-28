/**
 * How every request resolves its language, timezone and formats (next-intl v4,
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
 * The cookie name is shared with `apps/web` on purpose: somebody who chose
 * Spanish on the consumer site should not be asked again on the dashboard.
 *
 * ## Timezone comes from the region, not the browser
 *
 * A Server Component has no access to the visitor's clock, and a server that
 * formatted in its own zone would show every opening time in
 * UTC-or-wherever-it-runs. `formattingFor` maps the country the API resolved to
 * an IANA zone — the same country every other regional rule keys on.
 *
 * **A listing's own timezone still wins where one exists.** `businesses.timezone`
 * is what the hours engine uses, and the hours screen formats in it rather than
 * in the viewer's: a shop is open by the clock on its own wall. This supplies
 * the zone for everything *else* — when an invoice was raised, when a message
 * arrived — which is the viewer's frame of reference and not the shop's.
 */

import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';

import { LOCALE_COOKIE } from '@/lib/cookies';
import { DEFAULT_FORMATTING, formattingFor, isLocale, resolveLocale } from '@/i18n/locales';

/** The country header the API's geo step sets, mirrored by the ingress. */
const COUNTRY_HEADER = 'x-jeiger-country';

export default getRequestConfig(async ({ locale: explicit }) => {
  const [cookieStore, headerList] = await Promise.all([cookies(), headers()]);

  /*
   * 0. **A locale a caller named** — `getTranslations({ locale })`. Only the
   *    kiosk does (P97c): its screen is drawn in the language a guest tapped,
   *    which is the tablet's choice for this one screen and never written to
   *    the `jg_locale` cookie the next guest would inherit. next-intl passes it
   *    here, and without honouring it the messages loaded would be the
   *    cookie's while the formatter claimed the other language.
   */
  const locale = isLocale(explicit)
    ? explicit
    : resolveLocale(cookieStore.get(LOCALE_COOKIE)?.value, headerList.get('accept-language'));

  const formatting = formattingFor(headerList.get(COUNTRY_HEADER));

  return {
    locale,
    // `test/unit/catalogues.test.ts` checks `LOCALES` and `messages/` against
    // each other, so a locale with no catalogue fails a test rather than
    // throwing on the first request that picks it.
    messages: (await import(`../../messages/${locale}.json`)).default as Record<string, unknown>,
    timeZone: formatting.timeZone,
    formats: {
      dateTime: {
        /** "12 Sep, 19:30" — when a message arrived, when an invoice was raised. */
        stamp: { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
        short: { day: 'numeric', month: 'short', year: 'numeric' },
      },
      number: {
        /**
         * Prices arrive as integer minor units (CLAUDE.md: no float money) and
         * are divided by 100 at the edge of rendering, never earlier. This is
         * the *fallback* currency; a price that carries its own is formatted in
         * that one, never converted.
         */
        currency: { style: 'currency', currency: formatting.currency },
      },
    },
    /*
     * A missing message renders its key rather than throwing.
     *
     * A half-translated catalogue is a normal state — copy lands after code —
     * and a thrown error would take down a screen over a label.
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

export { DEFAULT_FORMATTING };
