/**
 * P99b · `AIP-1`, `RST-1`, `RST-3` — Host mode's pure half: reading when a
 * caller means, matching what they call a dish, an area or a dietary mark,
 * the skills' input schemas, the phrase book and the spoken forms.
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_HOST_PHRASES,
  HOST_MODE_PHRASE,
  HOST_PHRASE_KEYS,
  HOST_REFUSAL_PHRASE,
  HOST_SKILLS,
  HostBookInputSchema,
  HostDietaryInputSchema,
  HostModifyInputSchema,
  HostPhrasesSchema,
  ORDERING_MODES,
  ORDER_REFERRAL_SURFACES,
  ORDER_TAP_SURFACES,
  OrderReferralCreateSchema,
  RESERVATION_REFUSALS,
  RESERVATION_SOURCES,
  ReceptionistSkillKeySchema,
  WAITLIST_SOURCES,
  dishesMarked,
  findDish,
  hostInstant,
  hostPhraseFor,
  hostToday,
  ledgerSurfaceOfReferral,
  matchDietaryMark,
  matchSpokenName,
  nearestStarts,
  parseHostTime,
  refusalOffersAlternatives,
  resolveHostDate,
  spokenCode,
  spokenList,
  spokenWhen,
} from '../src/index.js';

const LONDON = 'Europe/London';
/** Monday 2026-06-15, 09:00 in London. */
const NOW = new Date('2026-06-15T08:00:00Z');
const at = (hhmm: string) => new Date(`2026-06-16T${hhmm}:00Z`);

describe('when a caller means (P99b)', () => {
  it('reads today, tomorrow, a weekday and a date in the listing’s zone', () => {
    expect(resolveHostDate('today', LONDON, NOW)).toBe('2026-06-15');
    expect(resolveHostDate('Tonight', LONDON, NOW)).toBe('2026-06-15');
    expect(resolveHostDate('tomorrow', LONDON, NOW)).toBe('2026-06-16');
    // Today's own weekday is today; the next Sunday is six days on.
    expect(resolveHostDate('Monday', LONDON, NOW)).toBe('2026-06-15');
    expect(resolveHostDate('sunday', LONDON, NOW)).toBe('2026-06-21');
    expect(resolveHostDate('2026-07-01', LONDON, NOW)).toBe('2026-07-01');
    // 23:30 UTC on the 15th is already the 16th in Auckland.
    expect(resolveHostDate('today', 'Pacific/Auckland', new Date('2026-06-15T23:30:00Z'))).toBe(
      '2026-06-16',
    );
  });

  it('refuses a date that is the right shape and no day, and words it does not know', () => {
    expect(resolveHostDate('2026-02-30', LONDON, NOW)).toBeNull();
    expect(resolveHostDate('2026-13-01', LONDON, NOW)).toBeNull();
    expect(resolveHostDate('next week', LONDON, NOW)).toBeNull();
    expect(resolveHostDate('mañana', LONDON, NOW)).toBeNull();
  });

  it('reads 24-hour and 12-hour clocks, and refuses what no clock says', () => {
    expect(parseHostTime('19:30')).toEqual({ hour: 19, minute: 30 });
    expect(parseHostTime('7:30pm')).toEqual({ hour: 19, minute: 30 });
    expect(parseHostTime('7 PM')).toEqual({ hour: 19, minute: 0 });
    expect(parseHostTime('12 am')).toEqual({ hour: 0, minute: 0 });
    expect(parseHostTime('12pm')).toEqual({ hour: 12, minute: 0 });
    expect(parseHostTime('8 p.m.')).toEqual({ hour: 20, minute: 0 });
    expect(parseHostTime('19')).toEqual({ hour: 19, minute: 0 });
    for (const bad of ['24:00', '19:60', '13pm', '0am', 'seven', '7.30']) {
      expect(parseHostTime(bad)).toBeNull();
    }
  });

  it('turns both halves into an instant, keeping the wall clock across a DST change', () => {
    expect(hostInstant(LONDON, 'tomorrow', '19:00', NOW)).toEqual(new Date('2026-06-16T18:00:00Z'));
    // 2026-10-25 is the day London goes back an hour.
    expect(hostInstant(LONDON, '2026-10-25', '19:00', NOW)).toEqual(
      new Date('2026-10-25T19:00:00Z'),
    );
    expect(hostInstant(LONDON, 'someday', '19:00', NOW)).toBeNull();
    expect(hostInstant(LONDON, 'today', 'late', NOW)).toBeNull();
  });

  it('says today for the prompt with an English weekday', () => {
    expect(hostToday(LONDON, NOW)).toBe('Monday 2026-06-15');
  });

  it('offers the free starts nearest the one asked for, in time order, never the one refused', () => {
    const starts = ['17:00', '18:15', '18:30', '19:00', '20:00', '21:00'].map(at);
    expect(nearestStarts(starts, at('19:00'))).toEqual([at('18:15'), at('18:30'), at('20:00')]);
    // A tie goes to the earlier start.
    expect(nearestStarts([at('18:00'), at('20:00')], at('19:00'), 1)).toEqual([at('18:00')]);
    expect(nearestStarts([], at('19:00'))).toEqual([]);
  });
});

describe('what a caller calls things (P99b)', () => {
  const dishes = [
    { name: 'Mushroom risotto', dietary: ['vegetarian', 'gluten_free'], available: true },
    { name: 'Lentil stew', dietary: ['vegan', 'vegetarian'], available: true },
    { name: 'Beef stew', dietary: [], available: true },
    { name: 'Chickpea curry', dietary: ['vegan'], available: false },
    { name: 'Crème brûlée', dietary: ['vegetarian'], available: true },
  ];

  it('finds a dish by its words, articles, accents and plurals aside', () => {
    expect(findDish('the risotto', dishes)?.name).toBe('Mushroom risotto');
    expect(findDish('Lentil Stew', dishes)?.name).toBe('Lentil stew');
    expect(findDish('creme brulee', dishes)?.name).toBe('Crème brûlée');
    expect(findDish('el risotto', dishes)?.name).toBe('Mushroom risotto');
  });

  it('refuses to choose between two dishes, and finds nothing for nothing', () => {
    expect(findDish('stew', dishes)).toBeNull();
    expect(findDish('the', dishes)).toBeNull();
    expect(findDish('pizza', dishes)).toBeNull();
  });

  it('matches an area named inside more words, or with fewer', () => {
    const areas = [{ name: 'Dining room' }, { name: 'Patio' }];
    expect(matchSpokenName('the patio', areas, (a) => a.name)?.name).toBe('Patio');
    expect(matchSpokenName('dining', areas, (a) => a.name)?.name).toBe('Dining room');
    expect(matchSpokenName('the patio area', areas, (a) => a.name)?.name).toBe('Patio');
    expect(matchSpokenName('rooftop', areas, (a) => a.name)).toBeNull();
  });

  it('matches a dietary mark by its key or label inside what was said', () => {
    const marks = [
      { key: 'vegan', label: 'Vegan' },
      { key: 'vegetarian', label: 'Vegetarian' },
      { key: 'gluten_free', label: 'Gluten free' },
    ];
    expect(matchDietaryMark('vegan dishes', marks)?.key).toBe('vegan');
    expect(matchDietaryMark('anything gluten-free?', marks)?.key).toBe('gluten_free');
    expect(matchDietaryMark('Vegetarians', marks)?.key).toBe('vegetarian');
    expect(matchDietaryMark('free', marks)).toBeNull();
    expect(matchDietaryMark('halal', marks)).toBeNull();
  });

  it('names the available dishes carrying a mark, in menu order, once each', () => {
    expect(dishesMarked(dishes, 'vegan')).toEqual(['Lentil stew']);
    expect(dishesMarked([...dishes, dishes[1] as (typeof dishes)[number]], 'vegetarian')).toEqual([
      'Mushroom risotto',
      'Lentil stew',
      'Crème brûlée',
    ]);
  });
});

describe('the skills and their inputs (P99b)', () => {
  it('keys every skill as the receptionist’s registry expects', () => {
    for (const key of Object.values(HOST_SKILLS)) {
      expect(ReceptionistSkillKeySchema.safeParse(key).success).toBe(true);
    }
  });

  it('takes a party size as a number or as digits, and nothing else', () => {
    const base = { date: 'tomorrow', time: '19:00', name: 'Ada' };
    expect(HostBookInputSchema.parse({ ...base, partySize: '4' }).partySize).toBe(4);
    expect(HostBookInputSchema.parse({ ...base, partySize: 4 }).partySize).toBe(4);
    for (const partySize of ['four', 0, 2.5, '1000', true]) {
      expect(HostBookInputSchema.safeParse({ ...base, partySize }).success).toBe(false);
    }
  });

  it('is strict: a field the model invented refuses the whole proposal', () => {
    expect(
      HostBookInputSchema.safeParse({
        date: 'tomorrow',
        time: '19:00',
        partySize: 2,
        name: 'Ada',
        phone: '+14155551234',
      }).success,
    ).toBe(false);
  });

  it('asks a change to name something, and a dietary question to name a mark or a dish', () => {
    expect(HostModifyInputSchema.safeParse({ code: 'ABC234' }).success).toBe(false);
    expect(HostModifyInputSchema.safeParse({ code: 'ABC234', time: '20:00' }).success).toBe(true);
    expect(HostDietaryInputSchema.safeParse({}).success).toBe(false);
    expect(HostDietaryInputSchema.safeParse({ dish: 'risotto' }).success).toBe(true);
  });
});

describe('what a skill says (P99b)', () => {
  it('ships a valid phrase book whose every language carries every key', () => {
    expect(HostPhrasesSchema.safeParse(DEFAULT_HOST_PHRASES).success).toBe(true);
    for (const set of Object.values(DEFAULT_HOST_PHRASES)) {
      expect(Object.keys(set).toSorted()).toEqual([...HOST_PHRASE_KEYS].toSorted());
    }
  });

  it('refuses a book without English, which every language falls back to', () => {
    const { en: _en, ...spanishOnly } = DEFAULT_HOST_PHRASES;
    expect(HostPhrasesSchema.safeParse(spanishOnly).success).toBe(false);
  });

  it('resolves a tag, then its language, then English, and fills the blanks', () => {
    expect(hostPhraseFor(DEFAULT_HOST_PHRASES, 'es-MX', 'noWait')).toBe('Ahora no hay espera.');
    expect(hostPhraseFor(DEFAULT_HOST_PHRASES, 'fr-FR', 'noWait')).toBe(
      'There’s no wait right now.',
    );
    expect(
      hostPhraseFor(DEFAULT_HOST_PHRASES, 'en-GB', 'currentWait', { parties: '3', minutes: '25' }),
    ).toBe('Right now 3 parties are waiting, about 25 minutes.');
  });

  it('has a sentence for every refusal the book can give, and offers times only for a time problem', () => {
    for (const refusal of RESERVATION_REFUSALS) {
      expect(HOST_PHRASE_KEYS).toContain(HOST_REFUSAL_PHRASE[refusal]);
    }
    expect(RESERVATION_REFUSALS.filter(refusalOffersAlternatives)).toEqual([
      'misaligned',
      'area_unavailable',
      'full',
    ]);
    for (const mode of ORDERING_MODES) expect(HOST_PHRASE_KEYS).toContain(HOST_MODE_PHRASE[mode]);
  });

  it('speaks a date in the caller’s language and the listing’s zone, a code by character, a list as a list', () => {
    const start = new Date('2026-06-16T18:30:00Z');
    expect(spokenWhen('en-US', LONDON, start)).toMatch(/^Tuesday, June 16 at 7:30\s?PM$/u);
    expect(spokenWhen('es-US', LONDON, start)).toMatch(/^martes, 16 de junio/u);
    // An unknown tag falls back rather than throwing mid-call.
    expect(() => spokenWhen('xx-not-a-locale-!!', LONDON, start)).not.toThrow();
    expect(spokenCode('K7F2QX')).toBe('K 7 F 2 Q X');
    expect(spokenList('en-US', ['A', 'B', 'C'], 'disjunction')).toBe('A, B, or C');
    expect(spokenList('es-US', ['A', 'B'])).toBe('A y B');
  });
});

describe('where Host mode’s rows say they came from (P99b)', () => {
  it('adds `phone` to the reservation and waitlist sources and the referral surfaces', () => {
    expect(RESERVATION_SOURCES).toContain('phone');
    expect(WAITLIST_SOURCES).toContain('phone');
    expect(ORDER_REFERRAL_SURFACES).toEqual([...ORDER_TAP_SURFACES, 'phone']);
  });

  it('keeps `phone` off the public Order tap and records its orders as `system` in the ledger', () => {
    expect(
      OrderReferralCreateSchema.safeParse({
        linkId: '11111111-1111-4111-8111-111111111111',
        surface: 'phone',
      }).success,
    ).toBe(false);
    expect(ledgerSurfaceOfReferral('phone')).toBe('system');
    for (const surface of ORDER_TAP_SURFACES)
      expect(ledgerSurfaceOfReferral(surface)).toBe(surface);
  });
});
