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
    addons: addonsOf(form),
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

/*
 * ---------------------------------------------------------------------------
 * TASK-329 · `PLAN-4` — add-ons by name, and a plan's subscribers
 * ---------------------------------------------------------------------------
 */

/**
 * The add-ons a plan form sends.
 *
 * Where the form drew the picker (it says so with `addonsPicked`), they are
 * the ticked boxes — none ticked is none, which is how an add-on is removed.
 * A form with no picker (the lifetime screen, which has no plan list beside
 * it) still sends the comma-separated ids it always did.
 */
function addonsOf(form: FormData): string[] {
  if (form.get('addonsPicked') !== '1') return list(form, 'addons') ?? [];
  return [...new Set(form.getAll('addon').map((value) => String(value).trim()))].filter(
    (id) => id.length > 0,
  );
}

/** One plan a form may offer as an add-on. */
export interface AddOnChoice {
  readonly id: string;
  readonly name: string;
  readonly status: string;
}

/**
 * The plans one plan may name as add-ons: the same audience's, never itself
 * and never the audience default (which every account holds already). An id
 * the plan already names but the list no longer offers — a plan of another
 * audience from before the API checked, a deleted one — is kept as a row
 * labelled by its id, so saving the form does not drop it silently.
 */
export function addOnChoicesFor(
  plans: readonly {
    readonly id: string;
    readonly name: string;
    readonly status: string;
    readonly audience: string;
    readonly isDefault: boolean;
  }[],
  editing: { readonly id: string; readonly addons: readonly string[] } | undefined,
  audience: string,
): AddOnChoice[] {
  const offered = plans
    .filter((plan) => plan.audience === audience && !plan.isDefault && plan.id !== editing?.id)
    .map((plan) => ({ id: plan.id, name: plan.name, status: plan.status }));
  const known = new Set(offered.map((plan) => plan.id));
  const kept = (editing?.addons ?? [])
    .filter((id) => !known.has(id))
    .map((id) => ({ id, name: id, status: 'unknown' }));
  return [...offered, ...kept];
}

export function planSubscribersPath(planId: string): string {
  return `/subscriptions/plans/${planId}/subscribers`;
}

/** The landing sentence after a grant or an end, read back through a closed list. */
export const SUBSCRIBER_OUTCOMES = {
  granted: 'Granted. It applies on the account’s next request.',
  ended: 'Ended. The row is kept as history; the plan no longer applies.',
} as const;

export function subscriberOutcomeOf(raw: string | undefined): string | undefined {
  return raw !== undefined && Object.hasOwn(SUBSCRIBER_OUTCOMES, raw)
    ? SUBSCRIBER_OUTCOMES[raw as keyof typeof SUBSCRIBER_OUTCOMES]
    : undefined;
}

/**
 * A grant form as the API's body, or what is wrong with it box by box.
 *
 * The account and the listing are ids because that is what the console has:
 * the user page and the business page each show theirs. An empty listing box
 * is the account's own plan; an empty end date is a grant that does not expire.
 */
export function grantFromForm(form: FormData):
  | { readonly ok: true; readonly userId: string; readonly body: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly fieldErrors: { path: string; code: string; message: string }[];
    } {
  const box = (name: string): string => String(form.get(name) ?? '').trim();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  const fieldErrors: { path: string; code: string; message: string }[] = [];
  const userId = box('userId');
  if (!uuid.test(userId)) {
    fieldErrors.push({ path: 'userId', code: 'invalid', message: 'Paste the account’s id.' });
  }
  const businessId = box('businessId');
  if (businessId.length > 0 && !uuid.test(businessId)) {
    fieldErrors.push({
      path: 'businessId',
      code: 'invalid',
      message: 'Paste the listing’s id, or leave it empty for the account’s own plan.',
    });
  }
  const endsOn = box('endsOn');
  if (endsOn.length > 0 && !/^\d{4}-\d{2}-\d{2}$/u.test(endsOn)) {
    fieldErrors.push({
      path: 'endsOn',
      code: 'invalid',
      message: 'Enter a day, or leave it empty.',
    });
  }
  if (fieldErrors.length > 0) return { ok: false, fieldErrors };
  return {
    ok: true,
    userId,
    body: {
      planId: box('planId'),
      status: 'active',
      ...(businessId.length === 0 ? {} : { businessId }),
      // The whole of its last day.
      ...(endsOn.length === 0 ? {} : { endsAt: `${endsOn}T23:59:59.000Z` }),
    },
  };
}
