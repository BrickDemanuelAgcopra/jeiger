/**
 * The dynamic pricing form's controls and reader — TASK-243p (`RST-6`,
 * `RST-7`, `MON-3`; PRD §12 q1465–q1469).
 *
 * Rate rows (days ticked, a local window, a price per unit-hour) and, when
 * demand pricing is ticked, tier rows (from an occupancy percentage, a
 * multiplier written as a percentage: 125 is ×1.25). Each list carries an
 * explicit row count so the reader never guesses where it ends; a row left
 * empty is dropped. Prices are read in the venue's own currency by the parser
 * printed prices use, and every refusal names the box it is about.
 */

import {
  fieldErrorsFromZod,
  parsePrintedPrice,
  venueOfferPricingProblems,
  VenueOfferPricingWriteSchema,
  type FieldError,
  type VenueOfferPricingWrite,
} from '@jeiger/contracts';

export const RATE_COUNT = 'rateCount';
export const TIER_COUNT = 'tierCount';
export const DEMAND_ON = 'demandOn';
/** ISO weekdays, Monday first. */
export const RATE_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export const RATE_CONTROL = {
  day: (row: number, day: number) => `rate.${String(row)}.day.${String(day)}`,
  days: (row: number) => `rate.${String(row)}.days`,
  from: (row: number) => `rate.${String(row)}.from`,
  to: (row: number) => `rate.${String(row)}.to`,
  price: (row: number) => `rate.${String(row)}.price`,
} as const;

export const TIER_CONTROL = {
  from: (row: number) => `tier.${String(row)}.from`,
  multiplier: (row: number) => `tier.${String(row)}.multiplier`,
} as const;

export type VenuePricingRead =
  | { readonly ok: true; readonly write: VenueOfferPricingWrite }
  | { readonly ok: false; readonly fieldErrors: FieldError[] };

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

/** One sentence per box, in place of zod's. */
const SENTENCES = {
  days: 'Tick at least one day.',
  from: 'Write the start as HH:MM, for example 18:00.',
  to: 'Write the end as HH:MM, after the start; 24:00 is midnight.',
  price: 'Write the price as it would be printed, for example 30.00.',
  tierFrom: 'Write an occupancy from 0 to 100 (%).',
  multiplier: 'Write the multiplier as a whole percentage, for example 125 for ×1.25.',
} as const;

/** `110` → 11 000 basis points; `NaN` for anything that is not a whole percentage. */
function percentToBp(raw: string): number {
  return /^\d{1,4}$/u.test(raw) ? Number(raw) * 100 : Number.NaN;
}

/** Read the pricing form, prices in `currency` (null: the venue states none). */
export function parseVenuePricingForm(form: FormData, currency: string | null): VenuePricingRead {
  const problems: FieldError[] = [];
  const rateCount = Math.min(60, Math.max(0, Number(text(form, RATE_COUNT)) || 0));
  const tierCount = Math.min(20, Math.max(0, Number(text(form, TIER_COUNT)) || 0));
  const rateRows: number[] = [];
  const rates: unknown[] = [];
  for (let row = 0; row < rateCount; row += 1) {
    const days = RATE_DAYS.filter((day) => form.get(RATE_CONTROL.day(row, day)) === 'on');
    const from = text(form, RATE_CONTROL.from(row));
    const to = text(form, RATE_CONTROL.to(row));
    const rawPrice = text(form, RATE_CONTROL.price(row));
    if (days.length === 0 && from === '' && to === '' && rawPrice === '') continue;
    const priceMinor = currency === null ? null : parsePrintedPrice(rawPrice, currency);
    if (priceMinor === null) {
      problems.push({
        path: RATE_CONTROL.price(row),
        code: currency === null ? 'no_currency' : 'invalid',
        message:
          currency === null
            ? 'Set the venue’s pricing currency above before pricing by time.'
            : SENTENCES.price,
      });
    }
    rateRows.push(row);
    rates.push({ days, from, to, priceMinor: priceMinor ?? 0 });
  }
  const tierRows: number[] = [];
  const tiers: unknown[] = [];
  const demandOn = form.get(DEMAND_ON) === 'on';
  if (demandOn) {
    for (let row = 0; row < tierCount; row += 1) {
      const from = text(form, TIER_CONTROL.from(row));
      const multiplier = text(form, TIER_CONTROL.multiplier(row));
      if (from === '' && multiplier === '') continue;
      tierRows.push(row);
      tiers.push({
        fromOccupancyPct: /^\d{1,3}$/u.test(from) ? Number(from) : Number.NaN,
        multiplierBp: percentToBp(multiplier),
      });
    }
  }
  const parsed = VenueOfferPricingWriteSchema.safeParse({
    rates,
    demand: demandOn ? { tiers } : null,
  });
  const boxed = (path: string, code: string, message: string): void => {
    const control = controlOf(path, rateRows, tierRows);
    if (problems.some((problem) => problem.path === control)) return;
    problems.push({ path: control, code, message });
  };
  if (!parsed.success) {
    for (const error of fieldErrorsFromZod(parsed.error)) {
      boxed(error.path, error.code, sentenceOf(error.path) ?? error.message);
    }
    return { ok: false, fieldErrors: problems };
  }
  for (const problem of venueOfferPricingProblems(parsed.data)) {
    boxed(problem.path, problem.code, problem.message);
  }
  if (problems.length > 0) return { ok: false, fieldErrors: problems };
  return { ok: true, write: parsed.data };
}

/** The sentence for a schema path's box. */
function sentenceOf(path: string): string | undefined {
  const [list, , field] = path.split('.');
  if (list === 'rates') {
    return field === 'days' || field === 'from' || field === 'to' || field === 'price'
      ? SENTENCES[field]
      : field === 'priceMinor'
        ? SENTENCES.price
        : undefined;
  }
  const [, , , tierField] = path.split('.');
  if (tierField === 'fromOccupancyPct') return SENTENCES.tierFrom;
  if (tierField === 'multiplierBp') return SENTENCES.multiplier;
  return undefined;
}

/** The form control a schema path (`rates.1.to`, `demand.tiers.0.multiplierBp`) is typed in. */
function controlOf(path: string, rateRows: readonly number[], tierRows: readonly number[]): string {
  const parts = path.split('.');
  if (parts[0] === 'rates') {
    const row = rateRows[Number(parts[1])];
    if (row === undefined) return RATE_COUNT;
    switch (parts[2]) {
      case 'days':
        return RATE_CONTROL.days(row);
      case 'from':
        return RATE_CONTROL.from(row);
      case 'to':
        return RATE_CONTROL.to(row);
      case 'priceMinor':
        return RATE_CONTROL.price(row);
      default:
        return RATE_COUNT;
    }
  }
  if (parts[0] === 'demand' && parts[1] === 'tiers') {
    const row = tierRows[Number(parts[2])];
    if (row === undefined) return TIER_COUNT;
    return parts[3] === 'multiplierBp' ? TIER_CONTROL.multiplier(row) : TIER_CONTROL.from(row);
  }
  return RATE_COUNT;
}
