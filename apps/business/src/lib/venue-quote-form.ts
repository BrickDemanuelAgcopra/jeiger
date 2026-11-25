/**
 * The quote form's controls and reader — TASK-243e (`RST-4`, `RST-6`, `RST-7`;
 * ADR-181 §4).
 *
 * Lines and cancellation steps are rows named by index with explicit counts, so
 * the reader never guesses where a list ends; an empty label or empty days
 * drops that row. Prices are read in the venue's currency by the parser printed
 * prices use, dates as the venue's wall clock in its zone (a date alone is the
 * end of that day). A box that cannot be read is a field error on that box.
 *
 * TASK-243l: a shotgun start is the round (empty: none) and a box per hole for
 * the groups starting there; an empty box is no group on that hole.
 */

import {
  fieldErrorsFromZod,
  parsePrintedPrice,
  VENUE_SHOTGUN_HOLE_MAX,
  VenueQuoteWriteSchema,
  zonedLocalToIso,
  type FieldError,
  type VenueQuoteWrite,
} from '@jeiger/contracts';

export const QUOTE_LINE_ROWS = 6;
export const QUOTE_STEP_ROWS = 4;

export const QUOTE_CONTROL = {
  lineLabel: (row: number) => `line.${String(row)}.label`,
  lineQuantity: (row: number) => `line.${String(row)}.quantity`,
  linePrice: (row: number) => `line.${String(row)}.price`,
  lineDate: (row: number) => `line.${String(row)}.date`,
  lineFrom: (row: number) => `line.${String(row)}.from`,
  lineTo: (row: number) => `line.${String(row)}.to`,
  stepDays: (row: number) => `step.${String(row)}.days`,
  stepPercent: (row: number) => `step.${String(row)}.percent`,
  deposit: 'deposit',
  depositDue: 'depositDue',
  balanceDue: 'balanceDue',
  headcountDue: 'headcountDue',
  expires: 'expires',
  note: 'note',
  shotgunHoles: 'shotgunHoles',
  shotgunGroups: (hole: number) => `shotgun.${String(hole)}.groups`,
} as const;

/** TASK-243l: the holes a shotgun group may start on, 1 to 18. */
export const SHOTGUN_HOLES: readonly number[] = Array.from(
  { length: VENUE_SHOTGUN_HOLE_MAX },
  (_, index) => index + 1,
);

export type VenueQuoteRead =
  | { readonly ok: true; readonly write: VenueQuoteWrite }
  | { readonly ok: false; readonly fieldErrors: FieldError[] };

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

/** Read the quote form; prices in `currency`, dates in `timezone`. */
export function parseVenueQuoteForm(
  form: FormData,
  currency: string,
  timezone: string,
): VenueQuoteRead {
  const problems: FieldError[] = [];
  const price = (name: string, raw: string): number => {
    if (raw === '') return 0;
    const minor = parsePrintedPrice(raw, currency);
    if (minor === null) {
      problems.push({
        path: name,
        code: 'invalid',
        message: 'Write the amount as it would be printed, for example 2500.00.',
      });
      return 0;
    }
    return minor;
  };
  const endOfDay = (name: string, required: boolean): string | null => {
    const date = text(form, name);
    if (date === '') {
      if (required) {
        problems.push({ path: name, code: 'required', message: 'Choose a date.' });
      }
      return null;
    }
    const iso = zonedLocalToIso({ date, time: '23:59' }, timezone);
    if (iso === undefined) {
      problems.push({ path: name, code: 'invalid', message: 'Choose a date.' });
      return null;
    }
    return iso;
  };

  const lineRows: number[] = [];
  const lines: unknown[] = [];
  for (let row = 0; row < QUOTE_LINE_ROWS; row += 1) {
    const label = text(form, QUOTE_CONTROL.lineLabel(row));
    if (label === '') continue;
    const date = text(form, QUOTE_CONTROL.lineDate(row));
    const from = text(form, QUOTE_CONTROL.lineFrom(row));
    const to = text(form, QUOTE_CONTROL.lineTo(row));
    const timed = date !== '' || from !== '' || to !== '';
    const startsAt = timed ? zonedLocalToIso({ date, time: from }, timezone) : null;
    const endsAt = timed ? zonedLocalToIso({ date, time: to }, timezone) : null;
    if (timed && (startsAt === undefined || endsAt === undefined)) {
      problems.push({
        path: QUOTE_CONTROL.lineDate(row),
        code: 'invalid',
        message: 'Give the day, a start and an end, or leave all three empty.',
      });
    }
    lineRows.push(row);
    lines.push({
      label,
      quantity: Number(text(form, QUOTE_CONTROL.lineQuantity(row)) || '1'),
      unitPriceMinor: price(QUOTE_CONTROL.linePrice(row), text(form, QUOTE_CONTROL.linePrice(row))),
      startsAt: startsAt ?? null,
      endsAt: endsAt ?? null,
    });
  }
  if (lines.length === 0) {
    problems.push({
      path: QUOTE_CONTROL.lineLabel(0),
      code: 'required',
      message: 'Add at least one line.',
    });
  }

  const stepRows: number[] = [];
  const cancellation: unknown[] = [];
  for (let row = 0; row < QUOTE_STEP_ROWS; row += 1) {
    const days = text(form, QUOTE_CONTROL.stepDays(row));
    if (days === '') continue;
    stepRows.push(row);
    cancellation.push({
      daysBefore: Number(days),
      refundPercent: Number(text(form, QUOTE_CONTROL.stepPercent(row)) || 'NaN'),
    });
  }

  const shotgun = readShotgun(form, problems);
  const note = text(form, QUOTE_CONTROL.note);
  const candidate = {
    lines,
    depositMinor: price(QUOTE_CONTROL.deposit, text(form, QUOTE_CONTROL.deposit)),
    depositDueAt: endOfDay(QUOTE_CONTROL.depositDue, false),
    balanceDueAt: endOfDay(QUOTE_CONTROL.balanceDue, false),
    finalHeadcountAt: endOfDay(QUOTE_CONTROL.headcountDue, false),
    cancellation,
    expiresAt: endOfDay(QUOTE_CONTROL.expires, true) ?? '',
    note: note === '' ? null : note,
    shotgun,
  };
  if (problems.length > 0) return { ok: false, fieldErrors: problems };
  const parsed = VenueQuoteWriteSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      fieldErrors: fieldErrorsFromZod(parsed.error).map(({ path, code, message }) => ({
        path: controlOf(path, lineRows, stepRows),
        code,
        message,
      })),
    };
  }
  return { ok: true, write: parsed.data };
}

/** TASK-243l: the shotgun start, or null when no round is chosen. */
function readShotgun(form: FormData, problems: FieldError[]): unknown {
  const holes = text(form, QUOTE_CONTROL.shotgunHoles);
  if (holes === '') return null;
  const starts: { hole: number; groups: number }[] = [];
  for (const hole of SHOTGUN_HOLES) {
    const groups = text(form, QUOTE_CONTROL.shotgunGroups(hole));
    if (groups === '' || groups === '0') continue;
    starts.push({ hole, groups: Number(groups) });
  }
  if (starts.length === 0) {
    problems.push({
      path: QUOTE_CONTROL.shotgunHoles,
      code: 'required',
      message: 'Put at least one group on a starting hole.',
    });
  }
  return { holes: Number(holes), starts };
}

/** The box a schema path belongs to. */
function controlOf(path: string, lineRows: readonly number[], stepRows: readonly number[]): string {
  const [head, index, field] = path.split('.');
  if (head === 'lines') {
    const row = lineRows[Number(index)] ?? 0;
    if (field === 'quantity') return QUOTE_CONTROL.lineQuantity(row);
    if (field === 'unitPriceMinor') return QUOTE_CONTROL.linePrice(row);
    if (field === 'startsAt' || field === 'endsAt') return QUOTE_CONTROL.lineDate(row);
    return QUOTE_CONTROL.lineLabel(row);
  }
  if (head === 'cancellation') {
    const row = stepRows[Number(index) || 0] ?? 0;
    return field === 'refundPercent' ? QUOTE_CONTROL.stepPercent(row) : QUOTE_CONTROL.stepDays(row);
  }
  if (head === 'depositMinor') return QUOTE_CONTROL.deposit;
  if (head === 'note') return QUOTE_CONTROL.note;
  if (head === 'shotgun') return QUOTE_CONTROL.shotgunHoles;
  return QUOTE_CONTROL.expires;
}
