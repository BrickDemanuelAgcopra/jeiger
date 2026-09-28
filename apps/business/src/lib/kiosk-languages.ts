/**
 * Which languages a kiosk's screen may be drawn in (P97c · `RST-2`; feature
 * map §22 row 4 "language").
 *
 * ## The kiosk's list, narrowed to what this app can say
 *
 * `session.languages` is the kiosk's own `locale` first, then the languages
 * the business added (P97b). A guest may switch the screen to any of them —
 * but only where this app has a message catalogue for it: `apps/business`
 * ships English and Spanish (`i18n/locales.ts`), and a button reading
 * "Français" that redrew the screen in English would be a promise the screen
 * breaks in front of the person it made it to. A tag is matched on its
 * language subtag (`es-MX` draws the `es` catalogue), the same rule
 * `localeFromAcceptLanguage` applies, and a language the app cannot draw is
 * left off rather than shown disabled (PRD §12 q876).
 *
 * ## The tag travels, the catalogue draws
 *
 * The party's `locale` is the kiosk's own tag (`es-MX`), because it is what
 * the API sends their texts in and the restaurant chose it; the catalogue is
 * only how this screen draws. A `?lang=` naming anything outside the offered
 * list is ignored — it is a closed list, and the screen falls back to the
 * kiosk's first language.
 */

import { isLocale, type Locale } from '@/i18n/locales';

export interface KioskLanguage {
  /** The kiosk's own BCP-47 tag, as its session lists it. */
  readonly tag: string;
  /** The message catalogue this app draws it with. */
  readonly catalogue: Locale;
}

/** The kiosk's languages this app can draw, in the kiosk's order, one per catalogue. */
export function kioskLanguages(languages: readonly string[]): readonly KioskLanguage[] {
  const offered: KioskLanguage[] = [];
  for (const tag of languages) {
    const language = tag.split('-')[0]?.toLowerCase();
    if (!isLocale(language)) continue;
    if (offered.some((entry) => entry.catalogue === language)) continue;
    offered.push({ tag, catalogue: language });
  }
  return offered;
}

/**
 * The language the screen is drawn in: the one `?lang=` names if it is
 * offered, else the kiosk's first. `undefined` when the kiosk offers nothing
 * this app can draw — the page then draws in the request's own language and
 * sends no `locale`, so the API texts the party in the kiosk's.
 */
export function kioskLanguageFor(
  offered: readonly KioskLanguage[],
  requested: string | undefined,
): KioskLanguage | undefined {
  return offered.find((entry) => entry.tag === requested) ?? offered[0];
}

/**
 * The dashboard's "other languages" box, as a list: split on commas and
 * spaces, empties dropped, nothing else changed — `KioskWriteSchema` is what
 * refuses a malformed tag, a repeat or the kiosk's own language, on
 * `languages`.
 */
export function languagesOf(value: string): string[] {
  return value
    .split(/[\s,]+/u)
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

/** A language's name in itself — "Español", "English" — for the switch a guest reads. */
export function languageName(tag: string): string {
  let name: string | undefined;
  try {
    name = new Intl.DisplayNames([tag], { type: 'language' }).of(tag);
  } catch {
    name = undefined;
  }
  if (name === undefined || name.length === 0) return tag;
  return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
}
