/**
 * Locale, timezone and currency per region (CLAUDE.md, Frontend: "i18n per
 * region (timezone, currency, language)").
 *
 * ## No locale in the URL
 *
 * JEIGER is an authenticated, personalised app whose canonical URLs name events,
 * businesses and invitations — an invitation token is bound to a path, and a
 * locale segment would make `/en/i/abc` and `/es/i/abc` two paths for one
 * single-use token. The locale is a *preference*, so it travels in a cookie and
 * on the account, and every URL stays one URL. next-intl calls this setup
 * "without i18n routing" and it is the documented option for exactly this case.
 *
 * ## Where the region comes from
 *
 * The API already resolves a country per request (`modules/geo`, PDD §6 step 2)
 * and stores one on the account. This module is the *presentation* half: given a
 * country, which language, which currency and which timezone does a page format
 * in. It holds no eligibility rule and makes no decision about what a user may
 * do — that is `can()`'s job, and a currency table that started gating features
 * would be the plan/region conditional CLAUDE.md forbids.
 *
 * ## Two languages ship, and that is honest rather than complete
 *
 * Translated copy is content, not code — the same position
 * `notification_templates` takes. English and Spanish exist to prove the
 * mechanism end to end (a message catalogue, a formatter, a cookie); shipping
 * eight machine-translated catalogues nobody has reviewed would be worse than
 * shipping two. PRD §12 records which languages the platform actually needs.
 */

/** The languages with a message catalogue in `messages/`. */
export const LOCALES = ['en', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';

export function isLocale(value: string | undefined | null): value is Locale {
  return value !== undefined && value !== null && (LOCALES as readonly string[]).includes(value);
}

/** How a region formats. `undefined` anywhere means "use the default". */
export interface RegionFormatting {
  readonly locale: Locale;
  /** ISO-4217. Prices are rendered in it; nothing is *charged* in it — that is `fee_schedule`. */
  readonly currency: string;
  /** IANA zone. An event time is only meaningful with one. */
  readonly timeZone: string;
}

/**
 * ISO-3166-1 alpha-2 → formatting.
 *
 * Alpha-2 because every other regional rule in this platform speaks it —
 * `eligibility_rules`, `region_rules_json`, `fee_schedule`. A table keyed
 * differently here would be a second vocabulary for the same concept.
 *
 * This list is deliberately short. It covers the markets the repository already
 * names and nothing else; an unlisted country falls back to
 * {@link DEFAULT_FORMATTING} rather than being guessed at, because guessing a
 * currency is how somebody sees a price in the wrong one.
 */
const BY_COUNTRY: Readonly<Record<string, RegionFormatting>> = {
  US: { locale: 'en', currency: 'USD', timeZone: 'America/New_York' },
  CA: { locale: 'en', currency: 'CAD', timeZone: 'America/Toronto' },
  GB: { locale: 'en', currency: 'GBP', timeZone: 'Europe/London' },
  IE: { locale: 'en', currency: 'EUR', timeZone: 'Europe/Dublin' },
  AU: { locale: 'en', currency: 'AUD', timeZone: 'Australia/Sydney' },
  NZ: { locale: 'en', currency: 'NZD', timeZone: 'Pacific/Auckland' },
  ES: { locale: 'es', currency: 'EUR', timeZone: 'Europe/Madrid' },
  MX: { locale: 'es', currency: 'MXN', timeZone: 'America/Mexico_City' },
  AR: { locale: 'es', currency: 'ARS', timeZone: 'America/Argentina/Buenos_Aires' },
  CO: { locale: 'es', currency: 'COP', timeZone: 'America/Bogota' },
  CL: { locale: 'es', currency: 'CLP', timeZone: 'America/Santiago' },
  DE: { locale: 'en', currency: 'EUR', timeZone: 'Europe/Berlin' },
  FR: { locale: 'en', currency: 'EUR', timeZone: 'Europe/Paris' },
};

/**
 * What a visitor gets when the country is unknown.
 *
 * UTC rather than a guess: an event shown in the wrong zone is worse than one
 * shown in an obviously neutral zone, because the first looks correct.
 */
/**
 * The country header the API's geo step sets, mirrored by the ingress. Shared
 * by `i18n/request.ts` (formatting) and the phone box's default country
 * (TASK-133).
 */
export const COUNTRY_HEADER = 'x-jeiger-country';

export const DEFAULT_FORMATTING: RegionFormatting = {
  locale: DEFAULT_LOCALE,
  currency: 'USD',
  timeZone: 'UTC',
};

export function formattingFor(country: string | null | undefined): RegionFormatting {
  if (country === null || country === undefined) return DEFAULT_FORMATTING;
  return BY_COUNTRY[country.toUpperCase()] ?? DEFAULT_FORMATTING;
}

/**
 * Pick a locale from an `Accept-Language` header.
 *
 * Quality-weighted, so `es;q=0.9, en;q=0.8` picks Spanish. A tag is matched on
 * its language subtag (`es-MX` → `es`), because the catalogues are per language
 * and pretending otherwise would mean a regional tag silently falling back to
 * English.
 */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale | undefined {
  if (header === null || header === undefined || header.length === 0) return undefined;

  const ranked = header
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';');
      const quality = params
        .map((param) => /^\s*q=([0-9.]+)\s*$/u.exec(param))
        .find((match) => match !== null);
      return {
        language: (tag ?? '').trim().toLowerCase().split('-')[0] ?? '',
        quality:
          quality === undefined || quality === null ? 1 : Number.parseFloat(quality[1] ?? '0'),
      };
    })
    .filter((entry) => entry.language.length > 0 && Number.isFinite(entry.quality))
    .toSorted((left, right) => right.quality - left.quality);

  return ranked.find((entry) => isLocale(entry.language))?.language as Locale | undefined;
}
