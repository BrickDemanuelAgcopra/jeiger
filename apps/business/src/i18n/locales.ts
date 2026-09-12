/**
 * Dashboard language, timezone and currency (feature map §35; the prompt's
 * "dashboard language").
 *
 * ## Why this app has an i18n layer and `apps/admin` does not
 *
 * A business owner is a customer, and a dashboard they run their shop from is a
 * customer-facing surface however much it looks like tooling. The Super Admin
 * console deliberately has none — a translated audit screenshot is ambiguous
 * about what the operator actually saw, and its audience is sixteen internal
 * roles rather than a market.
 *
 * ## No locale in the URL
 *
 * The same decision `apps/web` made, and here it matters more: every path is
 * `/b/:businessId/…`, and a locale segment would make `/en/b/x/products` and
 * `/es/b/x/products` two URLs for one listing's catalogue. The locale is a
 * *preference*, so it travels in a cookie. next-intl calls this "without i18n
 * routing" and it is the documented option for exactly this case.
 *
 * ## Two languages ship, and that is honest rather than complete
 *
 * Translated copy is content, not code — the same position
 * `notification_templates` takes. English and Spanish exist to prove the
 * mechanism end to end (a catalogue, a formatter, a cookie, a switcher);
 * shipping eight machine-translated catalogues nobody has reviewed would be
 * worse than shipping two. PRD §12 records which languages the platform
 * actually needs.
 *
 * ## Currency is for *display* and decides nothing
 *
 * A venue's price list and a product's price are stored in minor units with
 * their own currency, and those are rendered in the currency they were entered
 * in — never converted. What the table below supplies is the fallback for a
 * figure that has none of its own, and the formatting conventions. A currency
 * table that started gating features would be the region conditional CLAUDE.md
 * forbids.
 */

/** The languages with a message catalogue in `messages/`. */
export const LOCALES = ['en', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';

export function isLocale(value: string | undefined | null): value is Locale {
  return value !== undefined && value !== null && (LOCALES as readonly string[]).includes(value);
}

/** How a region formats. */
export interface RegionFormatting {
  readonly locale: Locale;
  /** ISO-4217. A fallback for a figure with no currency of its own. */
  readonly currency: string;
  /** IANA zone. Opening hours are only meaningful with one. */
  readonly timeZone: string;
}

/**
 * ISO-3166-1 alpha-2 → formatting.
 *
 * Alpha-2 because every other regional rule in this platform speaks it —
 * `eligibility_rules`, `region_rules_json`, `fee_schedule`. A table keyed
 * differently here would be a second vocabulary for the same concept.
 *
 * Deliberately short: the markets the repository already names and nothing
 * else. An unlisted country falls back rather than being guessed at, because
 * guessing a currency is how somebody sees a price in the wrong one.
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
 * UTC rather than a guess: opening hours shown in the wrong zone are worse than
 * ones shown in an obviously neutral zone, because the first looks correct.
 */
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

/** Step 1 (the cookie), then 2 (the header), then 3 (English). */
export function resolveLocale(
  cookieValue: string | undefined,
  acceptLanguage: string | null,
): Locale {
  if (isLocale(cookieValue)) return cookieValue;
  return localeFromAcceptLanguage(acceptLanguage) ?? DEFAULT_LOCALE;
}
