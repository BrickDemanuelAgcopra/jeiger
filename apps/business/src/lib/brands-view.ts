/**
 * What the White-label brands section draws, decided from the contracts tables
 * the brands module asks (TASK-107f · `MON-4`; feature map §39 "White-label /
 * multi-brand deployments … Brand admin"; ADR-011, ADR-170, ADR-171; P107a/b/i's
 * `/businesses/:id/brands/*`).
 *
 * Pure and free of `server-only`, so a unit test sweeps every rule here against
 * the table it restates and the Client Components import it.
 *
 * ## One node, on the one key every route asks
 *
 * All thirteen operator routes ask `permission.brand.manage` at the business
 * (Owner and Administrator by derivation, PRD §12 q1174) and none asks
 * `@Requires()`, so the node is drawn on it and every control is drawn for
 * whoever reads. A business whose live partner is not a `brand` partner reads
 * an empty list — the service's own answer — and is told who registers one.
 *
 * ## A control is drawn only where the service would accept it
 *
 * - **Nothing on a retired brand** (the service's `invalid_transition`, the
 *   database's `brands_guard`): the page is a record.
 * - **Verify** only on a `pending` domain.
 * - A **theme box** is read by contracts' `brandThemeValueOf` — what the key's
 *   own catalogue schema accepts — before any request.
 * - The operator **never moves its brand** (activate, suspend, retire are
 *   JEIGER's, `/admin/brands`), so no standing control exists here.
 *
 * The `white_label` switch is asked by the service when a domain is claimed and
 * nowhere else (a switch turned off must not lock an operator out of its own
 * settings), so it is a worded refusal rather than pre-judged (the P81b rule).
 */

import {
  BRAND_OPERATOR_SETTINGS,
  BRAND_REVENUE_MAX_DAYS,
  BrandDomainInputSchema,
  BrandFeatureSetWriteSchema,
  BrandRevenueQuerySchema,
  IdSchema,
  brandThemeValueOf,
  type BrandDomainState,
  type BrandOperatorSetting,
  type BrandPayoutStatus,
  type BrandState,
  type BrandThemeProblem,
  type PermissionKey,
} from '@jeiger/contracts';

import { failure, type ActionFailure } from '@/actions/action-result';

/* ------------------------------------------------------------ the routes */

export const BRANDS_SEGMENT = 'brands';

/** Every route under `/businesses/:id/brands` asks this, at the business. */
export const BRANDS_PERMISSION = 'permission.brand.manage' satisfies PermissionKey;

const b = (businessId: string): string => `/b/${encodeURIComponent(businessId)}/${BRANDS_SEGMENT}`;

export function brandsPath(businessId: string): string {
  return b(businessId);
}

export function brandPath(businessId: string, brandId: string): string {
  return `${b(businessId)}/${encodeURIComponent(brandId)}`;
}

export function brandReportsPath(businessId: string, brandId: string): string {
  return `${brandPath(businessId, brandId)}/reports`;
}

/** Where an operator business sets up the Connect account its share is paid to. */
export function payoutAccountPath(businessId: string): string {
  return `/b/${encodeURIComponent(businessId)}/billing`;
}

export function isId(value: unknown): value is string {
  return typeof value === 'string' && IdSchema.safeParse(value).success;
}

/* ------------------------------------------------------------- the brand */

export const BRAND_TONES: Readonly<
  Record<BrandState, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  draft: 'warning',
  active: 'success',
  suspended: 'danger',
  retired: 'neutral',
};

/** A retired brand changes nothing: no domain, setting or feature-set write. */
export function brandWritable(state: BrandState): boolean {
  return state !== 'retired';
}

export const DOMAIN_TONES: Readonly<Record<BrandDomainState, 'success' | 'warning'>> = {
  pending: 'warning',
  verified: 'success',
};

export function domainVerifiable(state: BrandDomainState): boolean {
  return state === 'pending';
}

/* ------------------------------------------------------------- the theme */

/** The theme settings in the order the page draws them — the contracts list. */
export const THEME_SETTINGS: readonly BrandOperatorSetting[] = BRAND_OPERATOR_SETTINGS;

/** A setting's `messages/` key segment (`brands.theme.settings.<segment>`). */
export const THEME_SEGMENTS: Readonly<Record<BrandOperatorSetting, string>> = {
  'site.name': 'name',
  'site.logo_url': 'logo',
  'site.favicon_url': 'favicon',
  'site.brand_colors': 'colours',
};

export function isThemeSetting(key: unknown): key is BrandOperatorSetting {
  return typeof key === 'string' && (BRAND_OPERATOR_SETTINGS as readonly string[]).includes(key);
}

/** A box's problem as a `messages/` key under `brands.theme.problems` and its values. */
export function themeProblemMessage(
  key: BrandOperatorSetting,
  problem: BrandThemeProblem,
): { readonly key: string; readonly values: Readonly<Record<string, string | number>> } {
  switch (problem.kind) {
    case 'line_shape':
      return { key: 'lineShape', values: { line: problem.line } };
    case 'not_a_colour':
      return { key: 'notAColour', values: { line: problem.line, colour: problem.colour } };
    case 'token_twice':
      return { key: 'tokenTwice', values: { line: problem.line, token: problem.token } };
    case 'uncatalogued':
      return { key: 'uncatalogued', values: { key } };
    case 'refused':
      return { key: `refused.${THEME_SEGMENTS[key]}`, values: {} };
  }
}

/* ------------------------------------------------------------- the forms */

export const DOMAIN_FIELD = 'hostname';
export const THEME_FIELDS = { key: 'key', value: 'value' } as const;
export const FEATURE_FIELD = 'disabled';

type Parsed<T> = { readonly ok: true; readonly data: T } | ActionFailure;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** A claimed hostname, lower-cased and scheme-free, or the box's refusal. */
export function parseDomainForm(form: FormData): Parsed<{ readonly hostname: string }> {
  const parsed = BrandDomainInputSchema.safeParse({ hostname: text(form, DOMAIN_FIELD).trim() });
  if (!parsed.success) {
    return failure('Expected a hostname such as shop.example.com.', { code: 'domain_invalid' });
  }
  return { ok: true, data: parsed.data };
}

/** A theme box as the value its key's schema accepts, or the box's refusal. */
export function parseThemeForm(
  form: FormData,
): Parsed<{ readonly key: BrandOperatorSetting; readonly value: unknown }> {
  const key = text(form, THEME_FIELDS.key);
  if (!isThemeSetting(key)) {
    return failure('That is not a theme setting.', { code: 'not_operator_setting' });
  }
  const read = brandThemeValueOf(key, text(form, THEME_FIELDS.value));
  if (!read.ok) {
    return failure('That value is not accepted for this setting.', { code: 'theme_invalid' });
  }
  return { ok: true, data: { key, value: read.value } };
}

/** The ticked flags, in the order sent, as the feature-set write accepts them. */
export function parseFeatureForm(form: FormData): Parsed<{ readonly disabled: string[] }> {
  const ticked = form.getAll(FEATURE_FIELD).filter((value) => typeof value === 'string');
  const parsed = BrandFeatureSetWriteSchema.safeParse({ disabled: ticked });
  if (!parsed.success) {
    return failure('That is not a feature JEIGER has.', { code: 'invalid' });
  }
  return { ok: true, data: { disabled: [...parsed.data.disabled] } };
}

/* ----------------------------------------------------------- the reports */

/** The days a window shows when none is asked for. */
export const DEFAULT_WINDOW_DAYS = 30;

export type RevenueWindow =
  | {
      readonly ok: true;
      /** The inclusive days, as the date boxes show them. */
      readonly fromDay: string;
      readonly toDay: string;
      /** What the API is asked: `[from, to)` in UTC. */
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly ok: false;
      readonly problem: 'unreadable' | 'reversed' | 'too_long';
      readonly fromDay: string;
      readonly toDay: string;
    };

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 86_400_000;

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function readDay(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !DAY.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || dayOf(date) !== value ? undefined : date;
}

/**
 * The revenue window a page asks for: `?from=YYYY-MM-DD&to=YYYY-MM-DD`, both
 * days included, UTC. Neither given is the last {@link DEFAULT_WINDOW_DAYS}
 * days to `today`; a window the API would refuse (`BrandRevenueQuerySchema`:
 * reversed, or over {@link BRAND_REVENUE_MAX_DAYS} days) is said, never sent.
 */
export function revenueWindowOf(
  params: Readonly<Record<string, string | string[] | undefined>>,
  today: Date,
): RevenueWindow {
  const rawFrom = params['from'];
  const rawTo = params['to'];
  const asked = rawFrom !== undefined || rawTo !== undefined;
  const end = asked ? readDay(rawTo) : readDay(dayOf(today));
  const start = asked
    ? readDay(rawFrom)
    : end === undefined
      ? undefined
      : new Date(end.getTime() - (DEFAULT_WINDOW_DAYS - 1) * DAY_MS);
  const fromDay = start === undefined ? (typeof rawFrom === 'string' ? rawFrom : '') : dayOf(start);
  const toDay = end === undefined ? (typeof rawTo === 'string' ? rawTo : '') : dayOf(end);
  if (start === undefined || end === undefined) {
    return { ok: false, problem: 'unreadable', fromDay, toDay };
  }
  const from = start.toISOString();
  const to = new Date(end.getTime() + DAY_MS).toISOString();
  const parsed = BrandRevenueQuerySchema.safeParse({ from, to });
  if (!parsed.success) {
    return {
      ok: false,
      problem: Date.parse(from) >= Date.parse(to) ? 'reversed' : 'too_long',
      fromDay,
      toDay,
    };
  }
  return { ok: true, fromDay, toDay, from, to };
}

export { BRAND_REVENUE_MAX_DAYS };

export const PAYOUT_TONES: Readonly<Record<BrandPayoutStatus, 'success' | 'warning' | 'danger'>> = {
  pending: 'warning',
  paid: 'success',
  failed: 'danger',
};

/** Why a payout failed, as a key under `brands.` where the service names the reason. */
export function payoutErrorKey(lastError: string | null): string | undefined {
  if (lastError === null) return undefined;
  if (lastError === 'no_payout_account' || lastError === 'operator_not_active') {
    return `payouts.errors.${lastError}`;
  }
  return 'payouts.errors.other';
}

/* ------------------------------------------------- refusals and outcomes */

/**
 * The refusals worded under `brands.refusals.*`: the module's reasons a form
 * here can meet (ADR-011; `BRAND_REJECTIONS`), `flag` — what `switched_off`
 * reaches the wire as — and this console's own box refusals.
 */
export const BRAND_REFUSALS: readonly string[] = [
  'not_found',
  'invalid',
  'flag',
  'invalid_transition',
  'hostname_taken',
  'not_verified',
  'not_operator_setting',
  'domain_invalid',
  'theme_invalid',
  'forbidden',
];

export function brandRefusalKey(code: string | undefined): string | undefined {
  return code !== undefined && BRAND_REFUSALS.includes(code)
    ? `brands.refusals.${code}`
    : undefined;
}

/** The outcomes a redirect lands with (`?done=`) — a closed list, the P52 rule. */
export const BRAND_OUTCOMES = [
  'domain_claimed',
  'domain_verified',
  'domain_removed',
  'setting_saved',
  'setting_reset',
  'features_saved',
] as const;
export type BrandOutcome = (typeof BRAND_OUTCOMES)[number];

export function brandOutcomeOf(value: unknown): BrandOutcome | undefined {
  return BRAND_OUTCOMES.find((outcome) => outcome === value);
}
