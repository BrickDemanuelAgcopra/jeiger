/**
 * Monetization ▸ API Plans & Metering and Integrations ▸ APIs/Keys/OAuth
 * (feature map §39 "API plan builder (included calls, rate limits, fields per
 * tier), metering, invoicing, usage dashboards, abuse controls", §36 row 2;
 * `INT-1`, `MON-3`; P91d · TASK-091d; ADR-118, ADR-119).
 *
 * **Pure, and not `server-only`** — the tier form reader, the status controls
 * and the closed outcome lists are held to the contracts by
 * `test/unit/api-plans.test.ts`.
 *
 * ## The form is the API's body, whole
 *
 * `PUT /admin/api/plans/:id` replaces every term, so the create and edit forms
 * are the same fields and {@link readApiPlanForm} builds the whole
 * `ApiPlanInput` — then parses it with `ApiPlanInputSchema`, the schema the API
 * applies, so a refusal names the same path either way.
 *
 * ## A ticked scope with no field ticked still sells the resource
 *
 * `ApiPlanFieldsSchema`'s rule is that a resource **absent** from `fields` is a
 * resource the tier does not sell, whatever its scopes say. A builder that
 * sent only the resources with a field ticked would turn "places:read, no
 * extra fields" into "places not sold at all" — a key that answers ids would
 * answer nothing. So a ticked scope always puts its resource in the map, even
 * with an empty list (the id alone), and the test says so.
 */

import {
  API_PLAN_TRANSITIONS,
  ApiPlanInputSchema,
  PUBLIC_API_RESOURCES,
  PUBLIC_API_SCOPES,
  PUBLIC_API_SCOPE_OF,
  fieldErrorsFromZod,
  type ApiOwnerType,
  type ApiPlanFields,
  type ApiPlanInput,
  type ApiPlanStatus,
  type FieldError,
  type PublicApiResource,
} from '@jeiger/contracts';

export const API_PLANS_PATH = '/monetization/api-plans-metering';
export const APPLICATIONS_PATH = '/integrations/apis-keys-oauth';

/**
 * P100h · an application (or invoice) belongs to a business or to a Pro Network
 * (PRD §12 q922): which one, worded for the console, and the filter that reads
 * the same owner's invoices. Exactly one id is set; the type says which.
 */
export interface ApiOwnedWire {
  readonly ownerType: ApiOwnerType;
  readonly businessId: string | null;
  readonly networkId: string | null;
}

export function apiOwnerOf(row: ApiOwnedWire): { label: 'Business' | 'Network'; id: string } {
  return row.ownerType === 'network'
    ? { label: 'Network', id: row.networkId ?? '' }
    : { label: 'Business', id: row.businessId ?? '' };
}

export function apiOwnerFilter(row: ApiOwnedWire): { businessId: string } | { networkId: string } {
  const owner = apiOwnerOf(row);
  return owner.label === 'Network' ? { networkId: owner.id } : { businessId: owner.id };
}

export function applicationPath(applicationId: string): string {
  return `${APPLICATIONS_PATH}/${encodeURIComponent(applicationId)}`;
}

export type ApiPlanRead =
  | { readonly ok: true; readonly input: ApiPlanInput }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

/** The tier form, read and parsed with the API's own schema. */
export function readApiPlanForm(form: FormData): ApiPlanRead {
  const scopes = form
    .getAll('scopes')
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => (PUBLIC_API_SCOPES as readonly string[]).includes(value));

  const fields: Partial<Record<PublicApiResource, string[]>> = {};
  for (const resource of PUBLIC_API_RESOURCES) {
    const ticked = form
      .getAll(`fields.${resource}`)
      .filter((value): value is string => typeof value === 'string');
    if (scopes.includes(PUBLIC_API_SCOPE_OF[resource]) || ticked.length > 0) {
      fields[resource] = ticked;
    }
  }

  const description = text(form, 'description');
  const candidate = {
    slug: text(form, 'slug') ?? '',
    name: text(form, 'name') ?? '',
    description: description ?? null,
    includedCallsPerMonth: whole(form, 'includedCallsPerMonth'),
    rateLimitPerMinute: whole(form, 'rateLimitPerMinute'),
    scopes,
    fields: fields as ApiPlanFields,
    priceMinor: whole(form, 'priceMinor'),
    currency: (text(form, 'currency') ?? '').toUpperCase(),
  };

  const parsed = ApiPlanInputSchema.safeParse(candidate);
  return parsed.success
    ? { ok: true, input: parsed.data }
    : { ok: false, fieldErrors: fieldErrorsFromZod(parsed.error) };
}

/**
 * A whole number or `NaN`, so the schema names the field.
 *
 * `Number('')` is `0` and `Number('1e3')` is `1000`; a price or a limit typed
 * as either is not what anybody meant, so only digits are read.
 */
function whole(form: FormData, name: string): number {
  const value = text(form, name);
  return value !== undefined && /^\d{1,12}$/u.test(value) ? Number(value) : Number.NaN;
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/* --------------------------------------------------------- tier status */

export interface PlanStatusControl {
  readonly to: ApiPlanStatus;
  readonly label: string;
}

const STATUS_VERB: Readonly<Record<ApiPlanStatus, string>> = {
  draft: 'Back to draft',
  active: 'Put on sale',
  retired: 'Retire',
};

/**
 * The status buttons for a tier — every move `API_PLAN_TRANSITIONS` allows
 * from where it is, and nothing else, so no button can answer `wrong_state`.
 */
export function planStatusControls(status: ApiPlanStatus): PlanStatusControl[] {
  return API_PLAN_TRANSITIONS[status].map((to) => ({
    to,
    label: status === 'retired' && to === 'active' ? 'Put back on sale' : STATUS_VERB[to],
  }));
}

/* ------------------------------------------------------------ outcomes */

/** What a redirect after a decision says — a closed list (P52/P85e). */
export const API_CONSOLE_OUTCOMES = {
  plan_created: 'The tier is created as a draft. Put it on sale when its terms are right.',
  plan_active: 'The tier is on sale. Businesses can choose it from the developer portal.',
  plan_retired:
    'The tier is retired. Applications already on it keep being served; none can choose it.',
  suspended: 'The application is suspended: every credential it holds is refused.',
  reinstated: 'The suspension is lifted.',
  key_revoked: 'The key is revoked. Calls with it are refused from now on.',
  client_revoked: 'The OAuth client and every token it issued are revoked.',
} as const;

export type ApiConsoleOutcome = keyof typeof API_CONSOLE_OUTCOMES;

export function apiConsoleOutcomeOf(value: unknown): ApiConsoleOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(API_CONSOLE_OUTCOMES, value)
    ? (value as ApiConsoleOutcome)
    : undefined;
}

/** The outcome a status move reports. `draft` is never a target, so it has none. */
export function planStatusOutcome(to: ApiPlanStatus): ApiConsoleOutcome | undefined {
  return to === 'active' ? 'plan_active' : to === 'retired' ? 'plan_retired' : undefined;
}

/** `YYYY-MM`, or `undefined` — a month typed into a query string is checked, never trusted. */
export function monthParam(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/u.test(value) ? value : undefined;
}
