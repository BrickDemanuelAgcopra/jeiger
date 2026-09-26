/**
 * Monetization ▸ Revenue Streams, Monetization ▸ Dynamic Pricing and
 * Subscriptions ▸ Lifetime Plans (feature map §39, §40; `MON-2`, `MON-3`,
 * `MON-5`; TASK-092e over TASK-092a–d and 092f's routes; ADR-121–125).
 *
 * **Pure, and not `server-only`** — the form readers, the window, the row
 * states and the closed outcome list are held to the contracts by
 * `test/unit/monetization-consoles.test.ts`.
 *
 * ## Every form is the API's body, parsed by the API's schema
 *
 * A price row, a price test and a fee row each have a contracts input schema
 * the API applies (`PriceRowInputSchema`, `PriceTestInputSchema`,
 * `FeeScheduleInputSchema`). The readers build the candidate from the form and
 * parse it with that schema, so a refusal names the same path whether the
 * browser or the API found it.
 *
 * ## A control is drawn only where the service would accept it
 *
 * A price may be ended while it has not ended and withdrawn while it has not
 * taken effect (`PriceBookService.end`/`.withdraw`); a price test moves only
 * along `PRICE_TEST_TRANSITIONS`. {@link priceRowStateAt} and
 * {@link priceTestMoves} restate exactly those rules over the server's `now`,
 * and the test sweeps them.
 *
 * ## Instants are typed in UTC
 *
 * A `datetime-local` value carries no zone. Reading it in the operator's own
 * zone would make the same form schedule a price at two different instants for
 * two operators, so every such field is labelled UTC and read as UTC — and
 * checked against its exact shape first, because `Date` parses nearly
 * anything (P90c).
 */

import {
  FEE_STREAMS,
  FEE_STREAM_CATALOGUE,
  FEE_TYPES,
  FeeScheduleInputSchema,
  PRICE_PLATFORMS,
  PRICE_TEST_TRANSITIONS,
  PriceRowInputSchema,
  PriceTestInputSchema,
  fieldErrorsFromZod,
  type FeeScheduleInput,
  type FeeStream,
  type FieldError,
  type Plan,
  type PriceRow,
  type PriceRowInput,
  type PricePlatform,
  type PriceTestInput,
  type PriceTestStatus,
} from '@jeiger/contracts';
import type { z } from 'zod';

export const REVENUE_STREAMS_PATH = '/monetization/revenue-streams';
export const DYNAMIC_PRICING_PATH = '/monetization/dynamic-pricing';
export const LIFETIME_PLANS_PATH = '/subscriptions/lifetime-plans';
export const PLANS_PATH = '/subscriptions/plans';

/* ------------------------------------------------------------ outcomes */

/**
 * What a write that removes its own control says after its redirect (P52,
 * P85e). A closed list: the query value is looked up, never rendered.
 */
export const MONETIZATION_OUTCOMES = {
  price_scheduled: 'Price scheduled. It is in the book from the instant it names.',
  price_ended: 'Price end set. The book falls back to the next most specific price then.',
  price_withdrawn: 'Price withdrawn before it took effect.',
  test_created: 'Price test created as a draft. Nobody is assigned a variant until it starts.',
  test_running: 'Price test started. Signed-in buyers are now priced by their variant.',
  test_ended: 'Price test ended. Everybody is priced by the book again.',
  fee_created: 'Fee row written. It applies from its effective date.',
  fee_deactivated: 'Fee row deactivated. It stays readable; it no longer prices anything.',
} as const;
export type MonetizationOutcome = keyof typeof MONETIZATION_OUTCOMES;

export function monetizationOutcomeOf(value: unknown): MonetizationOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(MONETIZATION_OUTCOMES, value)
    ? (value as MonetizationOutcome)
    : undefined;
}

/* -------------------------------------------------------------- window */

/** How many UTC days a finance window covers when nobody picked one. */
export const DEFAULT_WINDOW_DAYS = 30;

const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 86_400_000;

export interface FinanceWindow {
  /** Inclusive first UTC day, `YYYY-MM-DD`. */
  readonly from: string;
  /** Inclusive last UTC day, `YYYY-MM-DD`. */
  readonly to: string;
  /** `from` at 00:00Z — the route's inclusive lower bound. */
  readonly fromIso: string;
  /** The day after `to` at 00:00Z — the route's exclusive upper bound. */
  readonly toIso: string;
  /** The operator asked for a window this could not read, and got the default. */
  readonly adjusted: boolean;
}

function dayOf(value: unknown): number | undefined {
  if (typeof value !== 'string' || !DAY_SHAPE.test(value)) return undefined;
  const at = Date.parse(`${value}T00:00:00.000Z`);
  if (Number.isNaN(at)) return undefined;
  // `2026-02-31` parses in some engines; the round trip refuses it.
  return new Date(at).toISOString().slice(0, 10) === value ? at : undefined;
}

function isoDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * The window `from`..`to` (UTC days, both inclusive), or the last
 * {@link DEFAULT_WINDOW_DAYS} days ending today when either is missing,
 * unreadable or reversed.
 *
 * Today is included: a finance window is about money already recorded, and
 * the ledger's rows are written as they happen.
 */
export function financeWindowOf(fromParam: unknown, toParam: unknown, now: Date): FinanceWindow {
  const from = dayOf(fromParam);
  const to = dayOf(toParam);
  const asked = fromParam !== undefined || toParam !== undefined;

  if (from !== undefined && to !== undefined && from <= to) {
    return {
      from: isoDay(from),
      to: isoDay(to),
      fromIso: new Date(from).toISOString(),
      toIso: new Date(to + DAY_MS).toISOString(),
      adjusted: false,
    };
  }

  const today = dayOf(now.toISOString().slice(0, 10)) ?? 0;
  const start = today - (DEFAULT_WINDOW_DAYS - 1) * DAY_MS;
  return {
    from: isoDay(start),
    to: isoDay(today),
    fromIso: new Date(start).toISOString(),
    toIso: new Date(today + DAY_MS).toISOString(),
    adjusted: asked,
  };
}

/* ------------------------------------------------------- attribution */

/**
 * A coverage ratio as a percentage, or a dash.
 *
 * `null` is an empty window — "nothing to attribute" is neither 100% nor 0%
 * (`AttributionCoverageSchema`). Rounded **down** to a tenth, so 99.96% reads
 * 99.9% and "100.0%" is only ever said of a window with no gap at all.
 */
export function coverageText(coverage: number | null): string {
  if (coverage === null) return '—';
  return `${(Math.floor(coverage * 1000) / 10).toFixed(1)}%`;
}

/** A revenue bucket's key, in words where the key is a sentinel. */
export function revenueKeyLabel(key: string): string {
  if (key === 'none') return 'No partner';
  if (key === 'unattributed') return 'Unattributed';
  return key;
}

/* ------------------------------------------------------------ streams */

/** Which requirement names a stream (`FEE_STREAM_CATALOGUE`), in words. */
export function streamWaveLabel(stream: FeeStream): string {
  const wave = FEE_STREAM_CATALOGUE[stream].wave;
  if (wave === 'launch') return 'MON-2 · launch';
  if (wave === 'second_wave') return 'MON-3 · second wave';
  return 'Named by no requirement';
}

/* ---------------------------------------------------------- price book */

export const PRICE_ROW_STATES = ['scheduled', 'in_window', 'ended'] as const;
export type PriceRowState = (typeof PRICE_ROW_STATES)[number];

/**
 * Where a price row's own window stands at `now`. `in_window` is not "wins":
 * whether it prices anybody is `resolvePriceBook`'s question, which the quote
 * panel asks.
 */
export function priceRowStateAt(
  row: Pick<PriceRow, 'effectiveFrom' | 'effectiveUntil'>,
  now: Date,
): PriceRowState {
  if (row.effectiveUntil !== null && Date.parse(row.effectiveUntil) <= now.getTime()) {
    return 'ended';
  }
  if (Date.parse(row.effectiveFrom) > now.getTime()) return 'scheduled';
  return 'in_window';
}

/** The row edits `PriceBookService` accepts in that state. */
export function priceRowControls(state: PriceRowState): {
  readonly end: boolean;
  readonly withdraw: boolean;
} {
  return { end: state !== 'ended', withdraw: state === 'scheduled' };
}

/** A price test's next statuses, as `PRICE_TEST_TRANSITIONS` states them. */
export function priceTestMoves(status: PriceTestStatus): readonly ('running' | 'ended')[] {
  return PRICE_TEST_TRANSITIONS[status].filter(
    (next): next is 'running' | 'ended' => next !== 'draft',
  );
}

export const PRICE_TEST_MOVE_LABELS: Readonly<Record<'running' | 'ended', string>> = {
  running: 'Start',
  ended: 'End',
};

/* --------------------------------------------------------------- forms */

export type FormRead<T> =
  | { readonly ok: true; readonly input: T }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

const LOCAL_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u;

/**
 * A `datetime-local` value, read as UTC: `undefined` when empty, `null` when
 * it is not exactly `YYYY-MM-DDTHH:MM` or names no real instant.
 */
export function utcInstantOf(value: FormDataEntryValue | null): string | null | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  const trimmed = value.trim();
  if (!LOCAL_INSTANT.test(trimmed)) return null;
  const iso = `${trimmed}:00.000Z`;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  return new Date(at).toISOString() === iso ? iso : null;
}

/** An instant as a `datetime-local` value in UTC — the inverse of {@link utcInstantOf}. */
export function utcInputValue(at: Date): string {
  return at.toISOString().slice(0, 16);
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** A number field: absent when empty, `NaN` (which the schema refuses) when not a number. */
function numeric(form: FormData, name: string): number | undefined {
  const value = text(form, name);
  return value === undefined ? undefined : Number(value);
}

function instantField(form: FormData, name: string, errors: FieldError[]): string | undefined {
  const value = utcInstantOf(form.get(name));
  if (value === null) {
    errors.push({
      path: name,
      code: 'invalid',
      message: 'A date and time, read as UTC.',
    });
    return undefined;
  }
  return value;
}

/** Drop the keys whose value is `undefined`, so a `.strict()` body carries only what was sent. */
function defined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

function parsed<T>(
  schema: z.ZodType<T>,
  candidate: unknown,
  errors: readonly FieldError[],
): FormRead<T> {
  if (errors.length > 0) return { ok: false, fieldErrors: errors };
  const result = schema.safeParse(candidate);
  return result.success
    ? { ok: true, input: result.data }
    : { ok: false, fieldErrors: fieldErrorsFromZod(result.error) };
}

/** The schedule-a-price form, parsed by `PriceRowInputSchema`. */
export function readPriceRowForm(form: FormData): FormRead<PriceRowInput> {
  const errors: FieldError[] = [];
  const introAmount = numeric(form, 'introAmount');
  const introPeriods = numeric(form, 'introPeriods');
  if ((introAmount === undefined) !== (introPeriods === undefined)) {
    errors.push({
      path: 'intro',
      code: 'invalid',
      message: 'An intro offer is a price and a number of periods — both, or neither.',
    });
  }
  const platform = text(form, 'platform');
  const candidate = defined({
    country: text(form, 'country')?.toUpperCase(),
    platform:
      platform === undefined
        ? undefined
        : (PRICE_PLATFORMS as readonly string[]).includes(platform)
          ? (platform as PricePlatform)
          : platform,
    currency: (text(form, 'currency') ?? '').toUpperCase(),
    amount: numeric(form, 'amount'),
    intro:
      introAmount === undefined || introPeriods === undefined
        ? undefined
        : { amount: introAmount, periods: introPeriods },
    priceTestId: text(form, 'priceTestId'),
    variant: text(form, 'variant'),
    effectiveFrom: instantField(form, 'effectiveFrom', errors),
    effectiveUntil: instantField(form, 'effectiveUntil', errors),
  });
  return parsed(PriceRowInputSchema, candidate, errors);
}

/** The end-a-price form: one instant. */
export function readPriceEndForm(form: FormData): FormRead<{ readonly effectiveUntil: string }> {
  const errors: FieldError[] = [];
  const effectiveUntil = instantField(form, 'effectiveUntil', errors);
  if (errors.length > 0) return { ok: false, fieldErrors: errors };
  if (effectiveUntil === undefined) {
    return {
      ok: false,
      fieldErrors: [{ path: 'effectiveUntil', code: 'required', message: 'When it ends, in UTC.' }],
    };
  }
  return { ok: true, input: { effectiveUntil } };
}

const VARIANT_LINE = /^([a-z][a-z0-9_]{0,39})\s*[=:\s]\s*(\d+)$/u;

/**
 * A test's variants, one per line — `control = 5000` — in basis points of
 * buyers. The shape rules (a `control`, distinct keys, 10 000 in all) are the
 * schema's.
 */
export function readVariantLines(
  value: string,
): { readonly key: string; readonly weightBps: number }[] | undefined {
  const lines = value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const variants: { key: string; weightBps: number }[] = [];
  for (const line of lines) {
    const match = VARIANT_LINE.exec(line);
    if (match === null) return undefined;
    variants.push({ key: match[1] ?? '', weightBps: Number(match[2]) });
  }
  return variants;
}

/** The create-a-price-test form, parsed by `PriceTestInputSchema`. */
export function readPriceTestForm(form: FormData): FormRead<PriceTestInput> {
  const errors: FieldError[] = [];
  const variants = readVariantLines(text(form, 'variants') ?? '');
  if (variants === undefined) {
    errors.push({
      path: 'variants',
      code: 'invalid',
      message: 'One variant per line: a lower_snake_case key, then its share in basis points.',
    });
  }
  const candidate = {
    key: text(form, 'key') ?? '',
    planId: text(form, 'planId') ?? '',
    name: text(form, 'name') ?? '',
    variants: variants ?? [],
  };
  return parsed(PriceTestInputSchema, candidate, errors);
}

/** The write-a-fee-row form, parsed by `FeeScheduleInputSchema`. */
export function readFeeRowForm(form: FormData): FormRead<FeeScheduleInput> {
  const errors: FieldError[] = [];
  const feeType = text(form, 'feeType');
  let tiers: unknown;
  const tiersText = text(form, 'tiers');
  if (tiersText !== undefined) {
    try {
      tiers = JSON.parse(tiersText) as unknown;
    } catch {
      errors.push({ path: 'tiers', code: 'invalid', message: 'The ladder is not valid JSON.' });
    }
  }
  const effectiveDate = instantField(form, 'effectiveDate', errors);
  if (effectiveDate === undefined && !errors.some((error) => error.path === 'effectiveDate')) {
    errors.push({
      path: 'effectiveDate',
      code: 'required',
      message: 'When the row applies from, in UTC.',
    });
  }
  const stream = text(form, 'stream');
  const candidate = defined({
    stream:
      stream !== undefined && (FEE_STREAMS as readonly string[]).includes(stream)
        ? stream
        : (stream ?? ''),
    region: text(form, 'region')?.toUpperCase(),
    planId: text(form, 'planId'),
    partnerId: text(form, 'partnerId'),
    effectiveDate,
    feeType:
      feeType !== undefined && (FEE_TYPES as readonly string[]).includes(feeType)
        ? feeType
        : (feeType ?? ''),
    value: feeType === 'tiered' ? undefined : numeric(form, 'value'),
    tiers: feeType === 'tiered' ? tiers : undefined,
    currency: (text(form, 'currency') ?? '').toUpperCase(),
    min: numeric(form, 'min'),
    max: numeric(form, 'max'),
    note: text(form, 'note'),
  });
  return parsed(FeeScheduleInputSchema, candidate, errors);
}

/* ---------------------------------------------------------- lifetime */

/**
 * The plans Lifetime Plans lists: one-payment plans somebody **buys**.
 *
 * Two kinds of `lifetime` row are not that. An audience **default** is
 * `lifetime` because the schema requires it, and is held by everybody without
 * paying. And the plan seed gives **every placeholder** the `lifetime`
 * interval (`insertPlanDefaults`: a plan must have one and nobody has chosen
 * it), so an unpriced draft on `lifetime` is a plan nobody has configured —
 * listing the twelve of them as lifetime plans was the first thing the e2e
 * showed. Those are `placeholders`, named on the page as such.
 */
export function lifetimePlansOf(plans: readonly Plan[]): {
  readonly sold: Plan[];
  readonly placeholders: Plan[];
} {
  const lifetime = plans.filter((plan) => plan.interval === 'lifetime' && !plan.isDefault);
  return {
    sold: lifetime.filter((plan) => !isPlaceholder(plan)),
    placeholders: lifetime.filter(isPlaceholder),
  };
}

/** What `insertPlanDefaults` leaves a paid tier as until somebody configures it. */
function isPlaceholder(plan: Plan): boolean {
  return plan.status === 'draft' && plan.price === null;
}

/* --------------------------------------------------------------- quote */

const COUNTRY = /^[A-Z]{2}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface QuoteQuery {
  readonly country?: string | undefined;
  readonly platform?: PricePlatform | undefined;
  readonly userId?: string | undefined;
  readonly at?: string | undefined;
}

/**
 * The quote panel's question, read from the address bar. A value that is not
 * what the route takes is dropped rather than sent — the panel then says what
 * it asked, so a dropped value is visible.
 */
export function quoteQueryOf(query: Readonly<Record<string, unknown>>): QuoteQuery {
  const country = typeof query['country'] === 'string' ? query['country'].trim().toUpperCase() : '';
  const platform = query['platform'];
  const userId = typeof query['userId'] === 'string' ? query['userId'].trim() : '';
  const at = utcInstantOf(typeof query['at'] === 'string' ? query['at'] : null);
  return {
    country: COUNTRY.test(country) ? country : undefined,
    platform: (PRICE_PLATFORMS as readonly unknown[]).includes(platform)
      ? (platform as PricePlatform)
      : undefined,
    userId: UUID.test(userId) ? userId : undefined,
    at: typeof at === 'string' ? at : undefined,
  };
}

/** Dynamic Pricing for one plan, with an optional closed outcome. */
export function dynamicPricingHref(planId: string, done?: MonetizationOutcome): string {
  const search = new URLSearchParams({ planId });
  if (done !== undefined) search.set('done', done);
  return `${DYNAMIC_PRICING_PATH}?${search.toString()}`;
}
