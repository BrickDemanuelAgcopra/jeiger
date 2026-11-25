/**
 * The tee sheet form's controls and readers — TASK-243c (`RST-7`; ADR-181 §3).
 *
 * One module names the controls and reads them, so the form and the action
 * cannot disagree: the sheet (first and last tee time, interval, days, places,
 * smallest booking, pairing, a price per player for each round sold) and a
 * dated block written as the listing's wall clock. TASK-243j adds the turn: the
 * minutes to the tenth tee, empty for a course with one nine. Prices are read in the
 * venue's own currency by the parser printed prices use; a box that cannot be
 * read is a field error on that box, never a silent `null`.
 */

import {
  fieldErrorsFromZod,
  parsePrintedPrice,
  VENUE_TEE_HOLES,
  VenueTeeBlockWriteSchema,
  VenueTeeSheetSchema,
  zonedLocalToIso,
  type FieldError,
  type VenueTeeBlockWrite,
  type VenueTeeSheet,
} from '@jeiger/contracts';

/** The weekday boxes, Monday first as a course's week reads; values are 0 = Sunday. */
export const TEE_SHEET_DAYS = [1, 2, 3, 4, 5, 6, 0] as const;

export const TEE_CONTROL = {
  firstTee: 'firstTee',
  lastTee: 'lastTee',
  intervalMin: 'intervalMin',
  day: 'day',
  playersPerTeeTime: 'playersPerTeeTime',
  minPlayers: 'minPlayers',
  pairing: 'pairing',
  turnMin: 'turnMin',
  crossover: 'crossover',
  price: (holes: number) => `price${String(holes)}`,
  sells: (holes: number) => `sells${String(holes)}`,
} as const;

export type TeeSheetRead =
  | { readonly ok: true; readonly sheet: VenueTeeSheet }
  | { readonly ok: false; readonly fieldErrors: FieldError[] };

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

/** Read the sheet form, prices in `currency` (null: the venue states none, so no price). */
export function parseTeeSheetForm(form: FormData, currency: string | null): TeeSheetRead {
  const problems: FieldError[] = [];
  const products: { holes: 9 | 18; pricePerPlayerMinor: number | null }[] = [];
  for (const holes of VENUE_TEE_HOLES) {
    if (form.get(TEE_CONTROL.sells(holes)) !== 'on') continue;
    const raw = text(form, TEE_CONTROL.price(holes));
    let price: number | null = null;
    if (raw !== '') {
      price = currency === null ? null : parsePrintedPrice(raw, currency);
      if (price === null) {
        problems.push({
          path: TEE_CONTROL.price(holes),
          code: currency === null ? 'no_currency' : 'invalid',
          message:
            currency === null
              ? 'Set the venue’s pricing currency above before pricing a round.'
              : 'Write the price as it would be printed, for example 60.00.',
        });
      }
    }
    products.push({ holes, pricePerPlayerMinor: price });
  }
  if (products.length === 0) {
    problems.push({
      path: TEE_CONTROL.sells(18),
      code: 'required',
      message: 'Sell at least one round: 9 or 18 holes.',
    });
  }
  const number = (name: string): number => {
    const raw = text(form, name);
    return raw === '' ? Number.NaN : Number(raw);
  };
  const candidate = {
    firstTee: text(form, TEE_CONTROL.firstTee),
    lastTee: text(form, TEE_CONTROL.lastTee),
    intervalMin: number(TEE_CONTROL.intervalMin),
    days: form
      .getAll(TEE_CONTROL.day)
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value)),
    playersPerTeeTime: number(TEE_CONTROL.playersPerTeeTime),
    minPlayers: number(TEE_CONTROL.minPlayers),
    pairing: text(form, TEE_CONTROL.pairing),
    products,
    // TASK-243j: empty is a course with one nine.
    turnMin: text(form, TEE_CONTROL.turnMin) === '' ? null : number(TEE_CONTROL.turnMin),
    // TASK-243k: two-tee starts, which need the turn.
    crossover: form.get(TEE_CONTROL.crossover) === 'on',
  };
  const parsed = VenueTeeSheetSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const error of fieldErrorsFromZod(parsed.error)) {
      const path = teeControlOf(error.path);
      if (path === TEE_CONTROL.sells(18) && products.length === 0) continue;
      problems.push({ ...error, path, message: TEE_SENTENCES[path] ?? error.message });
    }
  }
  if (problems.length > 0 || !parsed.success) return { ok: false, fieldErrors: problems };
  return { ok: true, sheet: parsed.data };
}

/** The box a refusal's path belongs to. */
export function teeControlOf(path: string): string {
  if (path.startsWith('days')) return TEE_CONTROL.day;
  if (path.startsWith('products')) return TEE_CONTROL.sells(18);
  return path.split('.')[0] ?? path;
}

/** One sentence per box, in place of zod's. */
const TEE_SENTENCES: Readonly<Record<string, string>> = {
  firstTee: 'Write the first tee time like 07:00.',
  lastTee: 'Write the last tee time like 16:00, no earlier than the first.',
  intervalMin: 'Choose a gap between tee times of 4 to 60 minutes.',
  day: 'Tick at least one day.',
  playersPerTeeTime: 'A tee time takes 1 to 8 players.',
  minPlayers: 'The smallest booking is 1 player up to what a tee time takes.',
  pairing: 'Choose who may share a tee time.',
  turnMin: 'Write the turn as 60 to 300 minutes, or leave it empty for a course with one nine.',
  crossover: 'Two-tee starts need the turn: write the minutes to the 10th tee first.',
};

export const TEE_BLOCK_CONTROL = {
  startDate: 'blockStartDate',
  startTime: 'blockStartTime',
  endDate: 'blockEndDate',
  endTime: 'blockEndTime',
  reason: 'blockReason',
  note: 'blockNote',
} as const;

export type TeeBlockRead =
  | { readonly ok: true; readonly block: VenueTeeBlockWrite }
  | { readonly ok: false; readonly fieldErrors: FieldError[] };

/** Read a block written as the listing's wall clock in `timezone`. */
export function parseTeeBlockForm(form: FormData, timezone: string): TeeBlockRead {
  const startsAt = zonedLocalToIso(
    {
      date: text(form, TEE_BLOCK_CONTROL.startDate),
      time: text(form, TEE_BLOCK_CONTROL.startTime),
    },
    timezone,
  );
  const endsAt = zonedLocalToIso(
    { date: text(form, TEE_BLOCK_CONTROL.endDate), time: text(form, TEE_BLOCK_CONTROL.endTime) },
    timezone,
  );
  const problems: FieldError[] = [];
  if (startsAt === undefined) {
    problems.push({
      path: TEE_BLOCK_CONTROL.startDate,
      code: 'invalid',
      message: 'Choose the day and time the block starts.',
    });
  }
  if (endsAt === undefined) {
    problems.push({
      path: TEE_BLOCK_CONTROL.endDate,
      code: 'invalid',
      message: 'Choose the day and time the block ends.',
    });
  }
  if (startsAt === undefined || endsAt === undefined) return { ok: false, fieldErrors: problems };
  const note = text(form, TEE_BLOCK_CONTROL.note);
  const parsed = VenueTeeBlockWriteSchema.safeParse({
    startsAt,
    endsAt,
    reason: text(form, TEE_BLOCK_CONTROL.reason),
    note: note === '' ? null : note,
  });
  if (!parsed.success) {
    return {
      ok: false,
      fieldErrors: fieldErrorsFromZod(parsed.error).map(({ path, code }) =>
        path === 'endsAt'
          ? {
              path: TEE_BLOCK_CONTROL.endDate,
              code,
              message: 'The block must end after it starts.',
            }
          : path === 'reason'
            ? { path: TEE_BLOCK_CONTROL.reason, code, message: 'Choose what the block is for.' }
            : { path: TEE_BLOCK_CONTROL.note, code, message: 'Keep the note to 200 characters.' },
      ),
    };
  }
  return { ok: true, block: parsed.data };
}
