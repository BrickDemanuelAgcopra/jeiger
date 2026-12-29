/**
 * Reading the "budget per location" form (TASK-335 · `ADS-5`).
 *
 * One money box per location, named `budget:<businessId>`. An empty box is a
 * location with no budget of its own, which is how one is removed. Pure, so it
 * is tested without a browser.
 */

import { IdSchema, type CampaignLocationBudget, type FieldError } from '@jeiger/contracts';

import { currencyDecimals, minorFromBox } from '@/lib/reservation-fee-form';

export const LOCATION_BUDGET_FIELD = 'budget:';

export type LocationBudgetsForm =
  | { readonly ok: true; readonly budgets: CampaignLocationBudget[] }
  | { readonly ok: false; readonly fieldErrors: FieldError[] };

export function readLocationBudgetsForm(form: FormData, currency: string): LocationBudgetsForm {
  const budgets: CampaignLocationBudget[] = [];
  const fieldErrors: FieldError[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith(LOCATION_BUDGET_FIELD) || typeof value !== 'string') continue;
    const businessId = IdSchema.safeParse(name.slice(LOCATION_BUDGET_FIELD.length));
    const typed = value.trim();
    if (!businessId.success || typed.length === 0) continue;
    const minor = minorFromBox(typed, currency);
    if (minor === null || minor < 1) {
      fieldErrors.push({
        path: name,
        code: 'invalid',
        message: 'Enter an amount above zero, or leave the box empty.',
      });
      continue;
    }
    budgets.push({ businessId: businessId.data, dailyBudgetMinor: minor });
  }
  return fieldErrors.length > 0 ? { ok: false, fieldErrors } : { ok: true, budgets };
}

/** What a money box shows for an amount in minor units. */
export function boxFromMinor(minor: number | undefined, currency: string): string {
  if (minor === undefined) return '';
  const decimals = currencyDecimals(currency);
  return (minor / 10 ** decimals).toFixed(decimals);
}
