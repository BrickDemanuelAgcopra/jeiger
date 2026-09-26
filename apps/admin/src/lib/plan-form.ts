/**
 * The plan builder's form, read into a whole `PlanInput` (`PLAN-1`, feature
 * map §29; TASK-092e).
 *
 * **Pure, and not `server-only`**, so `test/unit/plan-form.test.ts` can hold
 * it to `PlanInputSchema`. It lived inside `subscriptions.actions.ts` until
 * TASK-092e, where a `'use server'` module could export it to nobody.
 *
 * ## The form must carry every field the API replaces
 *
 * `PUT /admin/plans/:id` is a **full replace** (ADR-125): a field the form does
 * not send is a field the schema defaults. TASK-092f added `quantityRule`
 * (`null` = flat) and `firstTimeFree` (`false`), so a builder without them
 * would have turned a per-group, first-time-free plan into a flat, paid one on
 * every save — silently, since both defaults are valid. The test builds the
 * form from a per-group plan and asserts the input keeps both.
 */

import type { FeatureAudience, PlanInterval } from '@jeiger/contracts';

/**
 * The interval a new plan starts on. `'month'` until TASK-092e, which is not
 * an interval (`PLAN_INTERVALS` says `monthly`), so the select fell back to
 * its first option and a new plan quietly started weekly.
 */
export const DEFAULT_PLAN_INTERVAL = 'monthly' satisfies PlanInterval;

/** The quantity models the builder offers: `flat` is the absence of a rule. */
export const PLAN_QUANTITY_MODELS = ['flat', 'per_group'] as const;
export type PlanQuantityModel = (typeof PLAN_QUANTITY_MODELS)[number];

/** The whole `PlanInput`, built from the builder's fields. Parsed by the caller. */
export function planInputFromForm(form: FormData): unknown {
  const amount = number(form, 'priceAmount');
  const currency = text(form, 'priceCurrency');
  const model = text(form, 'quantityModel');

  return {
    name: text(form, 'name') ?? '',
    description: text(form, 'description') ?? null,
    // A plan with no price is a draft. Both halves must be present or the price
    // is absent entirely — half a price is not a value the schema has.
    price: amount === undefined || currency === undefined ? null : { amount, currency },
    interval: form.get('interval'),
    geoPricing: json(form.get('geoPricing')) ?? {},
    trialDays: number(form, 'trialDays') ?? 0,
    introOffer: json(form.get('introOffer')) ?? null,
    addons: list(form, 'addons') ?? [],
    upgradePath: text(form, 'upgradePath') ?? null,
    graceDays: number(form, 'graceDays') ?? 0,
    tax: json(form.get('tax')) ?? null,
    categoryEligibility: list(form, 'categoryEligibility') ?? [],
    countryEligibility: (list(form, 'countryEligibility') ?? []).map((entry) =>
      entry.toUpperCase(),
    ),
    storeProducts: json(form.get('storeProducts')) ?? null,
    status: form.get('status'),
    isDefault: form.get('isDefault') !== null,
    // TASK-092f. An unknown model is passed through for the schema to refuse
    // with its own path, rather than read as flat.
    quantityRule:
      model === undefined || model === 'flat'
        ? null
        : { model, minimumQuantity: number(form, 'minimumQuantity') ?? 1 },
    firstTimeFree: form.get('firstTimeFree') !== null,
  };
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function number(form: FormData, name: string): number | undefined {
  const value = text(form, name);
  return value === undefined ? undefined : Number(value);
}

function list(form: FormData, name: string): string[] | undefined {
  const value = text(form, name);
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function json(value: FormDataEntryValue | null): unknown {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------ returning */

/**
 * Where the builder is drawn. The Plans page and Lifetime Plans draw the same
 * form, and a save goes back to the page it came from.
 */
export const PLAN_FORM_RETURNS = ['plans', 'lifetime'] as const;
export type PlanFormReturn = (typeof PLAN_FORM_RETURNS)[number];

/**
 * What a create or a save says after its redirect. A closed list: the query
 * value is looked up, never rendered (P52, P85e).
 */
export const PLAN_FORM_OUTCOMES = {
  plan_created: 'Created.',
  plan_saved: 'Saved. The diff is in the audit log.',
} as const;
export type PlanFormOutcome = keyof typeof PLAN_FORM_OUTCOMES;

export function planFormOutcomeOf(value: unknown): PlanFormOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(PLAN_FORM_OUTCOMES, value)
    ? (value as PlanFormOutcome)
    : undefined;
}

const PLANS_PAGE = '/subscriptions/plans';
const LIFETIME_PAGE = '/subscriptions/lifetime-plans';

/**
 * The page a create or a save lands on. `revalidatePath` alone refreshes
 * nothing on a dynamic page and a returned success leaves the list above the
 * form as it was, so the action navigates — to a URL that differs by its
 * outcome, which is what makes the router re-read it.
 */
export function planFormReturnHref(options: {
  readonly returnTo: unknown;
  readonly audience: FeatureAudience | undefined;
  readonly planId: string | undefined;
  readonly outcome: PlanFormOutcome;
}): string {
  const search = new URLSearchParams();
  if (options.returnTo === 'lifetime') {
    search.set('done', options.outcome);
    return `${LIFETIME_PAGE}?${search.toString()}`;
  }
  if (options.audience !== undefined) search.set('audience', options.audience);
  if (options.planId !== undefined && options.outcome === 'plan_saved') {
    search.set('edit', options.planId);
  }
  search.set('done', options.outcome);
  return `${PLANS_PAGE}?${search.toString()}`;
}
