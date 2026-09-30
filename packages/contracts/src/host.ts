/**
 * Host mode — what the AI receptionist can do on a restaurant's line (P99b ·
 * `AIP-1`, `RST-1`, `RST-2`, `RST-3`; feature map §23 row 2; ADR-134).
 *
 * > Host-specific: reservation booking/modification/cancel, waitlist add,
 * > current wait, dietary questions
 *
 * The receptionist's model proposes a skill with an input; the restaurant runs
 * it. Everything here is the pure half of that: the skills' keys and input
 * schemas (a model's proposal is exactly as untrusted as anything a caller
 * says), reading the caller's "tomorrow at half seven" into an instant in the
 * listing's zone, matching a spoken dietary word to the `dietary` catalogue,
 * and the fixed sentences a skill answers with, per language
 * (`receptionist.host_phrases`). The impure half — the book, the line, the
 * menus, the ordering links — is `modules/restaurant/host`.
 *
 * The spoken formatting uses `Intl` with a time zone and is for the API only;
 * nothing here runs on the phone.
 */

import { z } from 'zod';

import {
  CalendarDateSchema,
  addCalendarDays,
  instantOfZoned,
  localDateOf,
  weekdayOf,
  type CalendarDate,
} from './business-hours.js';
import type { DietaryMark } from './menus.js';
import { ORDERING_MODES, type OrderingMode } from './menus.js';
import { LocaleSchema } from './notifications.js';
import { phraseFromBook } from './receptionist.js';
import type { ReservationRefusal } from './reservations.js';

/*
 * ---------------------------------------------------------------------------
 * The skills
 * ---------------------------------------------------------------------------
 */

/** Every Host skill, by what it does. Each is `ReceptionistSkillKeySchema`-shaped. */
export const HOST_SKILLS = {
  book: 'host.book_reservation',
  modify: 'host.modify_reservation',
  cancel: 'host.cancel_reservation',
  joinWaitlist: 'host.join_waitlist',
  currentWait: 'host.current_wait',
  dietary: 'host.dietary',
  orderLink: 'host.order_link',
} as const;
export type HostSkillKey = (typeof HOST_SKILLS)[keyof typeof HOST_SKILLS];

/** How many dishes one spoken answer names before it stops. */
export const HOST_MAX_DISHES_SPOKEN = 6;
/** How many other times a refused booking offers. */
export const HOST_MAX_ALTERNATIVES = 3;

/** A whole number a model may have written as a number or as digits. */
const CountSchema = z.union([
  z.int().min(1).max(999),
  z
    .string()
    .trim()
    .regex(/^\d{1,3}$/u)
    .transform(Number)
    .pipe(z.int().min(1).max(999)),
]);

const WordsSchema = (max: number) => z.string().trim().min(1).max(max);

/**
 * `date`: `YYYY-MM-DD`, `today`, `tomorrow`, or an English weekday (the next
 * one — today's own weekday is today). `time`: `19:30`, `7:30pm`, `7 pm`.
 * Both are read in the listing's zone ({@link hostInstant}).
 */
export const HostBookInputSchema = z.strictObject({
  date: WordsSchema(20),
  time: WordsSchema(10),
  partySize: CountSchema,
  name: WordsSchema(80),
  area: WordsSchema(80).optional(),
  guaranteeArea: z.boolean().optional(),
  requests: WordsSchema(200).optional(),
});
export type HostBookInput = z.infer<typeof HostBookInputSchema>;

export const HostModifyInputSchema = z
  .strictObject({
    code: WordsSchema(20),
    date: WordsSchema(20).optional(),
    time: WordsSchema(10).optional(),
    partySize: CountSchema.optional(),
    area: WordsSchema(80).optional(),
    guaranteeArea: z.boolean().optional(),
  })
  .refine(
    (input) =>
      input.date !== undefined ||
      input.time !== undefined ||
      input.partySize !== undefined ||
      input.area !== undefined,
    { message: 'A change names a date, a time, a party size or an area.' },
  );
export type HostModifyInput = z.infer<typeof HostModifyInputSchema>;

export const HostCancelInputSchema = z.strictObject({ code: WordsSchema(20) });
export type HostCancelInput = z.infer<typeof HostCancelInputSchema>;

export const HostJoinWaitlistInputSchema = z.strictObject({
  partySize: CountSchema,
  name: WordsSchema(80),
});
export type HostJoinWaitlistInput = z.infer<typeof HostJoinWaitlistInputSchema>;

export const HostCurrentWaitInputSchema = z.strictObject({
  partySize: CountSchema.optional(),
});

export const HostDietaryInputSchema = z
  .strictObject({ mark: WordsSchema(60).optional(), dish: WordsSchema(120).optional() })
  .refine((input) => input.mark !== undefined || input.dish !== undefined, {
    message: 'A dietary question names a mark, a dish or both.',
  });
export type HostDietaryInput = z.infer<typeof HostDietaryInputSchema>;

export const HostOrderLinkInputSchema = z.strictObject({
  mode: z.enum(ORDERING_MODES).optional(),
});

/*
 * ---------------------------------------------------------------------------
 * When the caller means
 * ---------------------------------------------------------------------------
 */

const WEEKDAY_WORDS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

/** The local date a caller means, relative to `now` in `timezone`, or `null`. */
export function resolveHostDate(input: string, timezone: string, now: Date): CalendarDate | null {
  const word = input.trim().toLowerCase();
  const today = localDateOf(timezone, now);
  if (word === 'today' || word === 'tonight') return today;
  if (word === 'tomorrow') return addCalendarDays(today, 1);
  const weekday = WEEKDAY_WORDS.indexOf(word as (typeof WEEKDAY_WORDS)[number]);
  if (weekday >= 0) {
    return addCalendarDays(today, (weekday - weekdayOf(today) + 7) % 7);
  }
  const parsed = CalendarDateSchema.safeParse(word);
  if (!parsed.success) return null;
  // `2026-02-30` is the right shape and no day at all.
  const [year, month, day] = parsed.data.split('-').map(Number) as [number, number, number];
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day ? parsed.data : null;
}

/** `19:30`, `7:30pm`, `7 pm`, `19` → hours and minutes, or `null`. */
export function parseHostTime(input: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/iu.exec(input.trim());
  if (match === null) return null;
  let hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3]?.toLowerCase().replaceAll('.', '');
  if (minute > 59) return null;
  if (meridiem === undefined) {
    if (hour > 23) return null;
  } else {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'am') hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  }
  return { hour, minute };
}

/**
 * Today in the listing's zone as the turn prompt reads it — `Tuesday
 * 2026-06-16` — so a model can turn "tomorrow" into a date. The weekday is
 * English because a skill's `date` input is ({@link resolveHostDate}).
 */
export function hostToday(timezone: string, now: Date): string {
  const date = localDateOf(timezone, now);
  return `${WEEKDAY_WORDS[weekdayOf(date)] ?? ''} ${date}`.replace(/^\w/u, (c) => c.toUpperCase());
}

/** The instant a caller means, or `null` when either half cannot be read. */
export function hostInstant(timezone: string, date: string, time: string, now: Date): Date | null {
  const day = resolveHostDate(date, timezone, now);
  const clock = parseHostTime(time);
  if (day === null || clock === null) return null;
  const [year, month, dayOfMonth] = day.split('-').map(Number) as [number, number, number];
  return instantOfZoned(timezone, { year, month, day: dayOfMonth, ...clock });
}

/**
 * The offered starts closest to what was asked, at most `count`, in time
 * order. A tie goes to the earlier start.
 */
export function nearestStarts(
  starts: readonly Date[],
  asked: Date,
  count: number = HOST_MAX_ALTERNATIVES,
): Date[] {
  const target = asked.getTime();
  return starts
    .filter((start) => start.getTime() !== target)
    .toSorted(
      (a, b) =>
        Math.abs(a.getTime() - target) - Math.abs(b.getTime() - target) ||
        a.getTime() - b.getTime(),
    )
    .slice(0, count)
    .toSorted((a, b) => a.getTime() - b.getTime());
}

/*
 * ---------------------------------------------------------------------------
 * Menus
 * ---------------------------------------------------------------------------
 */

/** Case, accents, punctuation and a trailing plural `s` do not matter to a spoken word. */
export function spokenWordKey(word: string): string {
  return word
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[_-]+/gu, ' ')
    .replace(/[^\p{L}\p{N} ]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Words a caller puts around a name that are not part of it ("the patio", "el risotto"). */
const FILLER_WORDS = new Set(['the', 'a', 'an', 'el', 'la', 'los', 'las', 'un', 'una']);

function singular(word: string): string {
  return word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word;
}

/** The words of a spoken name that identify it: normalised, singular, no articles. */
function nameWords(words: string): Set<string> {
  return new Set(
    spokenWordKey(words)
      .split(' ')
      .filter((word) => word.length > 0 && !FILLER_WORDS.has(word))
      .map(singular),
  );
}

function within(small: ReadonlySet<string>, large: ReadonlySet<string>): boolean {
  if (small.size === 0) return false;
  for (const word of small) if (!large.has(word)) return false;
  return true;
}

/**
 * The one candidate a caller named: a name whose words are exactly theirs
 * first, else the **only** candidate whose words contain theirs or are
 * contained in them ("the risotto" → "Mushroom risotto", "patio area" →
 * "Patio"). Two such candidates are `null` rather than a guess — an allergy
 * question about the wrong dish is worse than "I couldn't find it".
 */
export function matchSpokenName<T>(
  words: string,
  candidates: readonly T[],
  nameOf: (candidate: T) => string,
): T | null {
  const wanted = nameWords(words);
  if (wanted.size === 0) return null;
  const named = candidates.map((candidate) => ({ candidate, words: nameWords(nameOf(candidate)) }));
  const exact = named.find((entry) => within(entry.words, wanted) && within(wanted, entry.words));
  if (exact !== undefined) return exact.candidate;
  const partial = named.filter(
    (entry) => within(wanted, entry.words) || within(entry.words, wanted),
  );
  return partial.length === 1 ? (partial[0]?.candidate ?? null) : null;
}

/**
 * The catalogued mark a caller named, or `null`: the first mark, in the
 * catalogue's order, whose key or label words all appear in what was said
 * ("vegan dishes" → Vegan, "anything gluten-free" → Gluten free).
 */
export function matchDietaryMark(words: string, marks: readonly DietaryMark[]): DietaryMark | null {
  const said = nameWords(words);
  return (
    marks.find(
      (mark) => within(nameWords(mark.key), said) || within(nameWords(mark.label), said),
    ) ?? null
  );
}

/** The one dish slice a Host answer reads. */
export interface HostDish {
  readonly name: string;
  readonly dietary: readonly string[];
  readonly available: boolean;
}

/** The dish a caller named ({@link matchSpokenName}), or `null`. */
export function findDish<T extends HostDish>(name: string, dishes: readonly T[]): T | null {
  return matchSpokenName(name, dishes, (dish) => dish.name);
}

/** The names of available dishes carrying a mark, once each, in menu order. */
export function dishesMarked(dishes: readonly HostDish[], markKey: string): string[] {
  const names = dishes
    .filter((dish) => dish.available && dish.dietary.includes(markKey))
    .map((dish) => dish.name);
  return [...new Set(names)];
}

/*
 * ---------------------------------------------------------------------------
 * What a skill says (`receptionist.host_phrases`)
 * ---------------------------------------------------------------------------
 */

export const HOST_PHRASE_KEYS = [
  'booked',
  'modified',
  'cancelled',
  'cancelledLate',
  'alreadyCancelled',
  'notFound',
  'needDetails',
  'needNumber',
  'inArea',
  'notAccepting',
  'full',
  'areaUnavailable',
  'alternatives',
  'unknownArea',
  'tooSoon',
  'tooFar',
  'notInShift',
  'partyTooLarge',
  'partyTooSmall',
  'cardRequired',
  'tooManyBookings',
  'notModifiable',
  'waitlistJoined',
  'waitlistJoinedNoEstimate',
  'alreadyWaiting',
  'waitlistClosed',
  'waitlistFull',
  'currentWait',
  'currentWaitNoEstimate',
  'noWait',
  'dietaryDishes',
  'dietaryNone',
  'dishMarks',
  'dishNoMarks',
  'dishUnknown',
  'unknownMark',
  'noMenu',
  'allergyCaveat',
  'orderLinkSent',
  'noOrderLink',
  'modeTakeout',
  'modeDelivery',
  'modeCatering',
] as const;
export type HostPhraseKey = (typeof HOST_PHRASE_KEYS)[number];

export const HostPhraseSetSchema = z.strictObject(
  Object.fromEntries(
    HOST_PHRASE_KEYS.map((key) => [key, z.string().trim().min(1).max(300)]),
  ) as Record<HostPhraseKey, z.ZodString>,
);
export type HostPhraseSet = z.infer<typeof HostPhraseSetSchema>;

export const HostPhrasesSchema = z
  .record(LocaleSchema, HostPhraseSetSchema)
  .refine((book) => Object.keys(book).includes('en'), {
    message: 'The phrase book must carry `en`, which every other language falls back to.',
  });
export type HostPhrases = z.infer<typeof HostPhrasesSchema>;

export const DEFAULT_HOST_PHRASES: HostPhrases = {
  en: {
    booked:
      'You’re booked for {{partySize}} on {{when}}{{area}}, under {{name}}. Your confirmation code is {{code}}, and I’ve texted you the details.',
    modified: 'Done. Your booking is now for {{partySize}} on {{when}}{{area}}.',
    cancelled: 'Your booking for {{when}} is cancelled.',
    cancelledLate:
      'Your booking for {{when}} is cancelled. It was inside the restaurant’s cancellation window, so its late-cancellation policy applies.',
    alreadyCancelled: 'That booking is already cancelled.',
    notFound:
      'I couldn’t find a booking with the code {{code}} for the number you’re calling from. The code is in the text we sent when you booked.',
    needDetails: 'I didn’t catch all the details for that. Could you tell me again?',
    needNumber:
      'Your number is withheld, so I can’t do that by phone. Please call from a number that shows, or use the app.',
    inArea: ' in {{area}}',
    notAccepting: 'The restaurant isn’t taking reservations by phone right now.',
    full: 'Sorry, we’re fully booked for {{partySize}} on {{when}}.',
    areaUnavailable: 'Sorry, {{area}} is fully booked for {{partySize}} on {{when}}.',
    alternatives: 'I could offer {{times}}.',
    unknownArea: 'We don’t have an area called {{area}}. We have {{areas}}.',
    tooSoon: 'That’s too soon to book. The restaurant needs a little more notice.',
    tooFar: 'That’s further ahead than the restaurant takes bookings.',
    notInShift: 'The restaurant doesn’t take bookings for {{when}}.',
    partyTooLarge: 'For a party of {{partySize}}, please speak to the restaurant directly.',
    partyTooSmall: 'The restaurant doesn’t take bookings for a party of {{partySize}}.',
    cardRequired:
      'A party of {{partySize}} needs a card held, and I can’t take a card by phone. Please book online or in the app.',
    tooManyBookings:
      'There are already as many upcoming bookings on this number as the restaurant allows.',
    notModifiable: 'That booking can’t be changed any more.',
    waitlistJoined:
      'You’re on the waitlist, {{name}}: number {{position}} in line, about {{minutes}} minutes. I’ve texted you a link to follow your place.',
    waitlistJoinedNoEstimate:
      'You’re on the waitlist, {{name}}: number {{position}} in line. I’ve texted you a link to follow your place.',
    alreadyWaiting: 'You’re already on the waitlist from this number.',
    waitlistClosed: 'The waitlist isn’t open right now.',
    waitlistFull: 'The waitlist is full right now. Please try again a little later.',
    currentWait: 'Right now {{parties}} parties are waiting, about {{minutes}} minutes.',
    currentWaitNoEstimate: 'Right now {{parties}} parties are waiting.',
    noWait: 'There’s no wait right now.',
    dietaryDishes: 'Dishes marked {{mark}} include {{dishes}}.',
    dietaryNone: 'I don’t see any dishes marked {{mark}} on the menu today.',
    dishMarks: '{{dish}} is marked {{marks}}.',
    dishNoMarks: '{{dish}} has no dietary marks on the menu.',
    dishUnknown: 'I couldn’t find {{dish}} on the menu.',
    unknownMark: 'The menu marks dishes as {{marks}}.',
    noMenu: 'I don’t have the menu to hand, I’m afraid.',
    allergyCaveat: 'For an allergy, please tell the staff when you order.',
    orderLinkSent: 'I’ve texted you the link to order {{mode}}.',
    noOrderLink: 'The restaurant doesn’t take {{mode}} orders online.',
    modeTakeout: 'takeout',
    modeDelivery: 'delivery',
    modeCatering: 'catering',
  },
  es: {
    booked:
      'Listo: reserva para {{partySize}} el {{when}}{{area}}, a nombre de {{name}}. Su código de confirmación es {{code}}, y le envié los detalles por mensaje.',
    modified: 'Listo. Su reserva ahora es para {{partySize}} el {{when}}{{area}}.',
    cancelled: 'Su reserva del {{when}} está cancelada.',
    cancelledLate:
      'Su reserva del {{when}} está cancelada. Fue dentro del plazo de cancelación del restaurante, así que se aplica su política de cancelación tardía.',
    alreadyCancelled: 'Esa reserva ya está cancelada.',
    notFound:
      'No encontré una reserva con el código {{code}} para el número desde el que llama. El código está en el mensaje que le enviamos al reservar.',
    needDetails: 'No entendí todos los detalles. ¿Me los puede repetir?',
    needNumber:
      'Su número está oculto, así que no puedo hacerlo por teléfono. Llame desde un número visible o use la aplicación.',
    inArea: ' en {{area}}',
    notAccepting: 'El restaurante no está tomando reservas por teléfono ahora.',
    full: 'Lo siento, no hay mesa para {{partySize}} el {{when}}.',
    areaUnavailable: 'Lo siento, {{area}} está completo para {{partySize}} el {{when}}.',
    alternatives: 'Podría ofrecerle {{times}}.',
    unknownArea: 'No tenemos un área llamada {{area}}. Tenemos {{areas}}.',
    tooSoon: 'Es demasiado pronto para reservar. El restaurante necesita un poco más de aviso.',
    tooFar: 'Es más adelante de lo que el restaurante acepta reservas.',
    notInShift: 'El restaurante no toma reservas para el {{when}}.',
    partyTooLarge:
      'Para un grupo de {{partySize}}, por favor hable directamente con el restaurante.',
    partyTooSmall: 'El restaurante no toma reservas para un grupo de {{partySize}}.',
    cardRequired:
      'Un grupo de {{partySize}} necesita una tarjeta en garantía, y no puedo tomar tarjetas por teléfono. Reserve en línea o en la aplicación.',
    tooManyBookings: 'Este número ya tiene tantas reservas próximas como el restaurante permite.',
    notModifiable: 'Esa reserva ya no se puede cambiar.',
    waitlistJoined:
      'Está en la lista de espera, {{name}}: número {{position}} en la fila, unos {{minutes}} minutos. Le envié un enlace para seguir su lugar.',
    waitlistJoinedNoEstimate:
      'Está en la lista de espera, {{name}}: número {{position}} en la fila. Le envié un enlace para seguir su lugar.',
    alreadyWaiting: 'Ya está en la lista de espera desde este número.',
    waitlistClosed: 'La lista de espera no está abierta ahora.',
    waitlistFull: 'La lista de espera está llena ahora. Intente de nuevo un poco más tarde.',
    currentWait: 'Ahora hay {{parties}} grupos esperando, unos {{minutes}} minutos.',
    currentWaitNoEstimate: 'Ahora hay {{parties}} grupos esperando.',
    noWait: 'Ahora no hay espera.',
    dietaryDishes: 'Los platos marcados {{mark}} incluyen {{dishes}}.',
    dietaryNone: 'No veo platos marcados {{mark}} en el menú de hoy.',
    dishMarks: '{{dish}} está marcado {{marks}}.',
    dishNoMarks: '{{dish}} no tiene marcas dietéticas en el menú.',
    dishUnknown: 'No encontré {{dish}} en el menú.',
    unknownMark: 'El menú marca los platos como {{marks}}.',
    noMenu: 'Lo siento, no tengo el menú a mano.',
    allergyCaveat: 'Si tiene una alergia, dígaselo al personal al pedir.',
    orderLinkSent: 'Le envié por mensaje el enlace para pedir {{mode}}.',
    noOrderLink: 'El restaurante no acepta pedidos de {{mode}} en línea.',
    modeTakeout: 'para llevar',
    modeDelivery: 'a domicilio',
    modeCatering: 'de catering',
  },
};

/** Resolve a Host phrase: exact tag, then its language subtag, then `en`. */
export function hostPhraseFor(
  book: HostPhrases,
  locale: string,
  key: HostPhraseKey,
  variables: Readonly<Record<string, string>> = {},
): string {
  return phraseFromBook(book, locale, key, variables);
}

/** The phrase a refusal from `reservationFit` is spoken with. */
export const HOST_REFUSAL_PHRASE: Readonly<Record<ReservationRefusal, HostPhraseKey>> = {
  party_too_small: 'partyTooSmall',
  party_too_large: 'partyTooLarge',
  too_soon: 'tooSoon',
  too_far: 'tooFar',
  not_in_shift: 'notInShift',
  // A start between two of a shift's steps: the caller hears the nearest steps.
  misaligned: 'full',
  area_unavailable: 'areaUnavailable',
  full: 'full',
};

/** Whether a refusal is about the time, so the nearest free times are worth offering. */
export function refusalOffersAlternatives(refusal: ReservationRefusal): boolean {
  return refusal === 'full' || refusal === 'misaligned' || refusal === 'area_unavailable';
}

export const HOST_MODE_PHRASE: Readonly<Record<OrderingMode, HostPhraseKey>> = {
  takeout: 'modeTakeout',
  delivery: 'modeDelivery',
  catering: 'modeCatering',
};

/*
 * ---------------------------------------------------------------------------
 * Speaking dates, times, codes and lists
 * ---------------------------------------------------------------------------
 */

function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    return new Intl.DateTimeFormat('en', options);
  }
}

/** "Tuesday, June 16 at 7:30 PM", in the caller's language and the listing's zone. */
export function spokenWhen(locale: string, timezone: string, instant: Date): string {
  return formatter(locale, {
    timeZone: timezone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(instant);
}

/** "7:30 PM", in the caller's language and the listing's zone. */
export function spokenTime(locale: string, timezone: string, instant: Date): string {
  return formatter(locale, { timeZone: timezone, hour: 'numeric', minute: '2-digit' }).format(
    instant,
  );
}

/** "A, B and C" (or "A, B or C") in the caller's language. */
export function spokenList(
  locale: string,
  items: readonly string[],
  type: 'conjunction' | 'disjunction' = 'conjunction',
): string {
  try {
    return new Intl.ListFormat(locale, { type }).format(items);
  } catch {
    return new Intl.ListFormat('en', { type }).format(items);
  }
}

/** A confirmation code read out one character at a time: `K7F2QX` → `K 7 F 2 Q X`. */
export function spokenCode(code: string): string {
  return [...code].join(' ');
}
