/**
 * The full kiosk's pure parts (P97c · `RST-2`; feature map §22 row 4).
 *
 * 1. **A language is offered only where this app can draw it**, in the
 *    kiosk's order, one per catalogue, and `?lang=` is a closed list.
 * 2. **The forms produce what the contracts schemas accept** — requests as
 *    keys, the screen's language as `locale`, an address only with consent
 *    and a number (q873) — and a refusal names the box.
 * 3. **The paths stay under `/kiosk`**, where the device cookie reaches.
 */

import { describe, expect, it } from 'vitest';
import { KioskCheckInSchema, KioskWaitlistJoinSchema } from '@jeiger/contracts';

import { readKioskCheckIn, readKioskJoin } from '@/lib/kiosk-form';
import { kioskLanguageFor, kioskLanguages, languageName, languagesOf } from '@/lib/kiosk-languages';
import { KIOSK_PATH, isPublicPath, kioskHomePath, kioskPartyPath } from '@/lib/routes';

const PARTY = '11111111-2222-4333-8444-555555555555';

function form(values: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'string') data.set(name, value);
    else for (const each of value) data.append(name, each);
  }
  return data;
}

describe('the kiosk’s languages', () => {
  it('offers only what the app has a catalogue for, in the kiosk’s order, one per catalogue', () => {
    expect(kioskLanguages(['es-MX', 'fr', 'en', 'es'])).toEqual([
      { tag: 'es-MX', catalogue: 'es' },
      { tag: 'en', catalogue: 'en' },
    ]);
    expect(kioskLanguages(['fr', 'de'])).toEqual([]);
  });

  it('draws the language ?lang= names when it is offered, else the kiosk’s first', () => {
    const offered = kioskLanguages(['en', 'es']);
    expect(kioskLanguageFor(offered, 'es')?.tag).toBe('es');
    expect(kioskLanguageFor(offered, 'fr')?.tag).toBe('en');
    expect(kioskLanguageFor(offered, undefined)?.tag).toBe('en');
    expect(kioskLanguageFor([], 'es')).toBeUndefined();
  });

  it('names a language in itself, capitalised, and falls back to the tag', () => {
    expect(languageName('es')).toBe('Español');
    expect(languageName('en')).toBe('English');
    expect(languageName('not a tag')).toBe('not a tag');
  });

  it('reads the dashboard’s list box without judging it — the schema does', () => {
    expect(languagesOf('es, fr  de,,')).toEqual(['es', 'fr', 'de']);
    expect(languagesOf('   ')).toEqual([]);
  });
});

describe('joining at the kiosk', () => {
  const FIELDS = {
    guestName: 'Grace',
    partySize: '2',
    phone: '+447700900123',
    note: '',
    email: '',
    locale: 'es',
  };

  it('sends the tapped requests as keys and the screen’s language as locale', () => {
    const parsed = readKioskJoin(form({ ...FIELDS, request: ['high_chair', 'quiet_table'] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(KioskWaitlistJoinSchema.safeParse(parsed.data).success).toBe(true);
    expect(parsed.data).toMatchObject({
      requests: ['high_chair', 'quiet_table'],
      locale: 'es',
      email: null,
      emailConsent: false,
      note: null,
    });
  });

  it('keeps an address only with the consent box ticked', () => {
    const refused = readKioskJoin(form({ ...FIELDS, email: 'grace@example.com' }));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.failure.fieldErrors[0]?.path).toBe('email');

    const kept = readKioskJoin(form({ ...FIELDS, email: 'grace@example.com', emailConsent: 'on' }));
    expect(kept.ok).toBe(true);
    if (kept.ok)
      expect(kept.data).toMatchObject({ email: 'grace@example.com', emailConsent: true });
  });

  it('refuses an address with no number to know the guest by', () => {
    const parsed = readKioskJoin(
      form({ ...FIELDS, phone: '', email: 'grace@example.com', emailConsent: 'on' }),
    );
    expect(parsed.ok).toBe(false);
  });

  it('asks the party size on its own box', () => {
    const parsed = readKioskJoin(form({ ...FIELDS, partySize: 'two' }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.failure.fieldErrors[0]?.path).toBe('partySize');
  });

  it('sends no locale when the screen offers none this app can draw', () => {
    const parsed = readKioskJoin(
      form({ guestName: 'Grace', partySize: '2', phone: '', note: '', email: '' }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.data.locale).toBeNull();
  });
});

describe('checking in at the kiosk', () => {
  it('adds the tapped requests to the booking', () => {
    const parsed = readKioskCheckIn(form({ code: 'ABC123', request: ['booster_seat'] }));
    expect(parsed).toEqual({ ok: true, data: { code: 'ABC123', requests: ['booster_seat'] } });
    if (parsed.ok) expect(KioskCheckInSchema.safeParse(parsed.data).success).toBe(true);
  });

  it('asks for the code on its own box', () => {
    const parsed = readKioskCheckIn(form({ code: 'AB' }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.failure.fieldErrors[0]?.path).toBe('code');
  });

  it('refuses a request listed twice', () => {
    expect(readKioskCheckIn(form({ code: 'ABC123', request: ['x_y', 'x_y'] })).ok).toBe(false);
  });
});

describe('the kiosk’s paths', () => {
  it('keeps the party screen under /kiosk, where the device cookie and the proxy reach', () => {
    const path = kioskPartyPath(PARTY, { lang: 'es-MX', sms: true });
    expect(path).toBe(`${KIOSK_PATH}/party/${PARTY}?lang=es-MX&sms=on`);
    expect(isPublicPath(path.split('?')[0] ?? '')).toBe(true);
    expect(kioskPartyPath(PARTY)).toBe(`${KIOSK_PATH}/party/${PARTY}`);
    expect(kioskPartyPath(PARTY, { sms: false })).toContain('sms=off');
  });

  it('returns to the front screen in a chosen language, or the kiosk’s own', () => {
    expect(kioskHomePath()).toBe(KIOSK_PATH);
    expect(kioskHomePath('es')).toBe(`${KIOSK_PATH}?lang=es`);
  });
});
