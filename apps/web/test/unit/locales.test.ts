/**
 * i18n per region — the locale resolver and the formatting table.
 *
 * CLAUDE.md asks for "i18n per region (timezone, currency, language)". The
 * property worth protecting is the *fallback*: an unknown country must not be
 * guessed at, because a guessed currency is a price shown in the wrong one.
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FORMATTING,
  DEFAULT_LOCALE,
  formattingFor,
  isLocale,
  LOCALES,
  localeFromAcceptLanguage,
} from '@/i18n/locales';

describe('formattingFor', () => {
  it('gives a known market its own currency and zone', () => {
    expect(formattingFor('GB')).toEqual({
      locale: 'en',
      currency: 'GBP',
      timeZone: 'Europe/London',
    });
    expect(formattingFor('MX')).toEqual({
      locale: 'es',
      currency: 'MXN',
      timeZone: 'America/Mexico_City',
    });
  });

  it('accepts a lower-case code, because headers are not normalised', () => {
    expect(formattingFor('gb')).toEqual(formattingFor('GB'));
  });

  it('falls back rather than guessing for an unlisted country', () => {
    // A guessed currency is a price shown in the wrong one.
    expect(formattingFor('ZZ')).toEqual(DEFAULT_FORMATTING);
    expect(formattingFor(null)).toEqual(DEFAULT_FORMATTING);
    expect(formattingFor(undefined)).toEqual(DEFAULT_FORMATTING);
  });

  it('defaults to UTC, which is obviously neutral rather than plausibly wrong', () => {
    expect(DEFAULT_FORMATTING.timeZone).toBe('UTC');
  });

  it('names a real IANA zone for every market', () => {
    // A typo'd zone throws inside `Intl` at render time, on a page that was
    // fine in every other market.
    for (const country of [
      'US',
      'CA',
      'GB',
      'IE',
      'AU',
      'NZ',
      'ES',
      'MX',
      'AR',
      'CO',
      'CL',
      'DE',
      'FR',
    ]) {
      const { timeZone } = formattingFor(country);
      expect(() => new Intl.DateTimeFormat('en', { timeZone }), country).not.toThrow();
    }
  });

  it('names a real ISO-4217 currency for every market', () => {
    for (const country of ['US', 'CA', 'GB', 'ES', 'MX', 'AR', 'CO', 'CL']) {
      const { currency } = formattingFor(country);
      expect(
        () => new Intl.NumberFormat('en', { style: 'currency', currency }),
        country,
      ).not.toThrow();
    }
  });

  it('only ever resolves a locale that has a catalogue', () => {
    for (const country of ['US', 'GB', 'ES', 'MX', 'DE', 'FR', 'ZZ']) {
      expect(isLocale(formattingFor(country).locale), country).toBe(true);
    }
  });
});

describe('localeFromAcceptLanguage', () => {
  it('picks the highest-quality supported language', () => {
    expect(localeFromAcceptLanguage('es;q=0.9, en;q=0.8')).toBe('es');
    expect(localeFromAcceptLanguage('en;q=0.9, es;q=0.8')).toBe('en');
  });

  it('treats an unweighted tag as q=1', () => {
    expect(localeFromAcceptLanguage('es, en;q=0.9')).toBe('es');
  });

  it('matches a regional tag on its language subtag', () => {
    // The catalogues are per language; pretending otherwise would mean
    // `es-MX` silently falling back to English.
    expect(localeFromAcceptLanguage('es-MX')).toBe('es');
    expect(localeFromAcceptLanguage('en-GB,en;q=0.9')).toBe('en');
  });

  it('skips languages with no catalogue', () => {
    expect(localeFromAcceptLanguage('de-DE,de;q=0.9,fr;q=0.8')).toBeUndefined();
    expect(localeFromAcceptLanguage('de,es;q=0.5')).toBe('es');
  });

  it('answers undefined for absent or unparseable headers', () => {
    expect(localeFromAcceptLanguage(null)).toBeUndefined();
    expect(localeFromAcceptLanguage('')).toBeUndefined();
    expect(localeFromAcceptLanguage('*')).toBeUndefined();
  });
});

describe('the catalogue set', () => {
  it('has English as the default and ships exactly the locales it names', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    expect(isLocale(DEFAULT_LOCALE)).toBe(true);
    expect(LOCALES).toEqual(['en', 'es']);
  });
});
