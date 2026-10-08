/**
 * Monetization ▸ White-label Brands — the console's pure vocabulary
 * (TASK-107e · `MON-4`; feature map §39 "White-label / multi-brand
 * deployments … Brand/tenant manager (domain, theme, feature set, pricing,
 * payment accounts)", §40; ADR-011, ADR-170, ADR-171).
 *
 * Every control is derived from the contracts' own tables, so a button exists
 * only where the service would accept it:
 *
 * - a brand's activate/suspend/reinstate/retire from `brandTransition`, the
 *   reason box from `brandActionNeedsReason`; the moves that **open** a
 *   storefront (activate, reinstate) are drawn only while the operator
 *   partner is `active` — the service's `partner_not_active` — and otherwise
 *   the reason is said in their place (`brandMovesToDraw`);
 * - nothing on a retired brand is writable (the service's
 *   `invalid_transition`, the database's `brands_guard`);
 * - Verify only on a `pending` domain;
 * - a theme setting is read from its box into the value **its own config
 *   catalogue schema** accepts (`themeValueOf`), so a refusal lands on the
 *   box before any request;
 * - Retry only on a `failed` payout (`brandPayoutRetryable`).
 *
 * `test/unit/brand-consoles.test.ts` sweeps each against its catalogue.
 *
 * Pure: no `server-only`, so the test and the Client Components import it.
 */

import {
  BRAND_ACTIONS,
  BRAND_OPERATOR_SETTINGS,
  BRAND_PAYOUT_STATUSES,
  BRAND_STATES,
  IdSchema,
  brandActionNeedsReason,
  brandTransition,
  configKey,
  type BrandAction,
  type BrandDomainState,
  type BrandOperatorSetting,
  type BrandPayoutStatus,
  type BrandState,
  type PartnerState,
} from '@jeiger/contracts';

/* -------------------------------------------------------------------- paths */

export const BRANDS_PATH = '/monetization/white-label-brands';
export const BRAND_PAYOUTS_PATH = `${BRANDS_PATH}/payouts`;

export function brandPath(id: string): string {
  return `${BRANDS_PATH}/brands/${encodeURIComponent(id)}`;
}

export function brandPayoutPath(id: string): string {
  return `${BRAND_PAYOUTS_PATH}/${encodeURIComponent(id)}`;
}

/* ------------------------------------------------------------------- brands */

export const BRAND_STATE_TONES: Readonly<
  Record<BrandState, 'success' | 'warning' | 'danger' | 'neutral'>
> = {
  draft: 'warning',
  active: 'success',
  suspended: 'danger',
  retired: 'neutral',
};

export const BRAND_STATE_TEXT: Readonly<Record<BrandState, string>> = {
  draft: 'Being set up: no request is answered as this brand yet.',
  active: 'Live: requests to its verified domains, or naming it in the brand header, are its.',
  suspended: 'Taken down: its domains and header are refused until it is reinstated.',
  retired: 'Gone for good. Its slug stays taken, so its settings are never inherited.',
};

export const BRAND_ACTION_LABELS: Readonly<
  Record<BrandAction, { readonly label: string; readonly effect: string }>
> = {
  activate: {
    label: 'Activate',
    effect: 'Its verified domains and the brand header start answering as this brand.',
  },
  suspend: {
    label: 'Suspend',
    effect: 'The storefront stops at once; its members’ sessions are refused until reinstated.',
  },
  reinstate: {
    label: 'Reinstate',
    effect: 'The storefront answers again, with its settings and feature set as they were.',
  },
  retire: {
    label: 'Retire',
    effect: 'For good: the storefront never answers again and nothing about it can change.',
  },
};

/** The actions that open a storefront — the service asks an active operator partner first. */
export const OPENING_BRAND_ACTIONS: readonly BrandAction[] = ['activate', 'reinstate'];

/** The actions `brandTransition` allows from a state, in the catalogue's order. */
export function brandActionsFor(state: BrandState): readonly BrandAction[] {
  return BRAND_ACTIONS.filter((action) => brandTransition(state, action) !== null);
}

/** Of these actions, the ones whose press needs a reason. */
export function brandReasonNeededFor(actions: readonly BrandAction[]): readonly BrandAction[] {
  return actions.filter((action) => brandActionNeedsReason(action));
}

/**
 * The moves drawn for a brand, and the one sentence said in place of those
 * withheld. `operatorState` is the operator partner's state as the page read
 * it, or `undefined` when it could not be read — then every allowed move is
 * drawn and the service judges (`partner_not_active`).
 */
export function brandMovesToDraw(
  state: BrandState,
  operatorState: PartnerState | undefined,
): { readonly draw: readonly BrandAction[]; readonly waits: string | null } {
  const allowed = brandActionsFor(state);
  if (operatorState === undefined || operatorState === 'active') {
    return { draw: allowed, waits: null };
  }
  const withheld = allowed.filter((action) => OPENING_BRAND_ACTIONS.includes(action));
  if (withheld.length === 0) return { draw: allowed, waits: null };
  const verb = withheld.map((action) => BRAND_ACTION_LABELS[action].label.toLowerCase());
  return {
    draw: allowed.filter((action) => !withheld.includes(action)),
    waits: `The operator partner is ${operatorState}, so the brand cannot ${verb.join(' or ')} until the partner is active.`,
  };
}

/** A retired brand changes nothing: no edit, domain, setting or feature-set write. */
export function brandWritable(state: BrandState): boolean {
  return state !== 'retired';
}

/* ------------------------------------------------------------------ domains */

export const DOMAIN_STATE_TONES: Readonly<Record<BrandDomainState, 'success' | 'warning'>> = {
  pending: 'warning',
  verified: 'success',
};

export function domainVerifiable(state: BrandDomainState): boolean {
  return state === 'pending';
}

/* -------------------------------------------------------------------- theme */

export const THEME_SETTING_LABELS: Readonly<
  Record<BrandOperatorSetting, { readonly label: string; readonly hint: string }>
> = {
  'site.name': {
    label: 'Site name',
    hint: 'Shown in navigation, page titles and notifications. 1 to 64 characters.',
  },
  'site.logo_url': {
    label: 'Logo address',
    hint: 'An absolute https:// address, or empty for the built-in wordmark.',
  },
  'site.favicon_url': {
    label: 'Favicon address',
    hint: 'An absolute https:// address, or empty for the shipped icon.',
  },
  'site.brand_colors': {
    label: 'Colours',
    hint: 'One per line: token = #rrggbb, e.g. brand = #ff5a1f sets --jeiger-brand. Empty uses the theme’s own.',
  },
};

export type ThemeValueRead =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string };

/**
 * A theme box's text as the value its key's catalogue schema accepts — the
 * same schema `BrandSettingsService` judges the write with:
 *
 * - `site.name` — the text, trimmed;
 * - `site.logo_url`, `site.favicon_url` — the address, or `null` when empty;
 * - `site.brand_colors` — `token = #rrggbb` lines (`:` also separates), blank
 *   lines skipped, a token written twice refused.
 */
export function themeValueOf(key: BrandOperatorSetting, text: string): ThemeValueRead {
  const trimmed = text.trim();
  let candidate: unknown = trimmed;
  if (key === 'site.logo_url' || key === 'site.favicon_url') {
    candidate = trimmed.length === 0 ? null : trimmed;
  }
  if (key === 'site.brand_colors') {
    const colours: Record<string, string> = {};
    const rows = text
      .split(/\r?\n/u)
      .map((row, index) => ({ row: row.trim(), number: index + 1 }))
      .filter((entry) => entry.row.length > 0);
    for (const { row, number } of rows) {
      const match = /^([^=:]+)[=:](.*)$/u.exec(row);
      const token = match?.[1]?.trim().replace(/^--jeiger-/u, '') ?? '';
      const colour = match?.[2]?.trim().toLowerCase() ?? '';
      if (match === null || !/^[a-z0-9-]+$/u.test(token)) {
        return {
          ok: false,
          message: `Line ${String(number)}: expected token = #rrggbb, the token in lower-case letters, digits and hyphens.`,
        };
      }
      if (!/^#[0-9a-f]{6}$/u.test(colour)) {
        return {
          ok: false,
          message: `Line ${String(number)}: “${colour}” is not a #rrggbb colour.`,
        };
      }
      if (Object.hasOwn(colours, token)) {
        return { ok: false, message: `Line ${String(number)}: ${token} is given twice.` };
      }
      colours[token] = colour;
    }
    candidate = colours;
  }
  const schema = configKey(key)?.schema;
  if (schema === undefined) return { ok: false, message: `${key} is not catalogued.` };
  if (!schema.safeParse(candidate).success) {
    return { ok: false, message: THEME_SETTING_LABELS[key].hint };
  }
  return { ok: true, value: candidate };
}

/** A stored theme value as its box shows it — `themeValueOf`'s inverse. */
export function themeTextOf(key: BrandOperatorSetting, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (key === 'site.brand_colors') {
    if (typeof value !== 'object') return '';
    return Object.entries(value as Record<string, unknown>)
      .map(([token, colour]) => `${token} = ${String(colour)}`)
      .join('\n');
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function isThemeSetting(key: unknown): key is BrandOperatorSetting {
  return typeof key === 'string' && (BRAND_OPERATOR_SETTINGS as readonly string[]).includes(key);
}

/* ------------------------------------------------------------------ revenue */

/**
 * A `brand` revenue bucket's key in words: `core` is the JEIGER core, an id the
 * registry read names is that brand, and any other id is said as an id.
 */
export function brandRevenueLabel(
  key: string,
  names: ReadonlyMap<string, { readonly name: string; readonly slug: string }>,
): string {
  if (key === 'core') return 'JEIGER core (no brand)';
  const brand = names.get(key);
  return brand === undefined ? `Brand ${key}` : `${brand.name} (${brand.slug})`;
}

/* ------------------------------------------------------------------ payouts */

export const BRAND_PAYOUT_STATUS_TONES: Readonly<
  Record<BrandPayoutStatus, 'success' | 'warning' | 'danger'>
> = { pending: 'warning', paid: 'success', failed: 'danger' };

export const BRAND_PAYOUT_STATUS_TEXT: Readonly<Record<BrandPayoutStatus, string>> = {
  pending: 'Claimed and being transferred over Stripe Connect.',
  paid: 'Transferred to the operator business’s connected account.',
  failed:
    'Not transferred — the operator has no payout account, is not active, or Stripe refused. Its entries stay claimed until it is retried.',
};

/** Why a payout's last attempt failed, in words where the service names a reason. */
export function payoutErrorText(lastError: string | null): string {
  if (lastError === null) return '—';
  if (lastError === 'no_payout_account') {
    return 'no_payout_account — the operator business has no payable Connect account.';
  }
  if (lastError === 'operator_not_active') {
    return 'operator_not_active — the operator partner is not active.';
  }
  return lastError;
}

/* ----------------------------------------------------------------- outcomes */

/** The outcomes a redirect lands with (`?done=`) — a closed list, the P52 rule. */
export const BRAND_OUTCOMES = {
  registered: 'Registered as a draft. Claim a domain and activate it to open the storefront.',
  saved: 'The brand’s name and country were saved.',
  activated: 'Active. Its verified domains and the brand header now answer as this brand.',
  suspended: 'Suspended. The storefront stopped at once.',
  reinstated: 'Reinstated. The storefront answers again.',
  retired: 'Retired. Nothing about this brand can change any more.',
  domain_claimed: 'The domain was claimed. Publish its TXT record, then verify it.',
  domain_verified: 'The domain is verified. It answers as this brand while the brand is active.',
  domain_removed: 'The domain was given up and stopped answering as this brand.',
  setting_saved: 'The setting was saved for this brand.',
  setting_reset: 'The setting was put back to JEIGER’s value.',
  features_saved: 'The feature set was saved. Ticked flags are off on this storefront.',
  retried: 'Tried again with the same transfer key. Its status below is what the attempt answered.',
} as const;
export type BrandOutcome = keyof typeof BRAND_OUTCOMES;

export const OUTCOME_OF_BRAND_ACTION: Readonly<Record<BrandAction, BrandOutcome>> = {
  activate: 'activated',
  suspend: 'suspended',
  reinstate: 'reinstated',
  retire: 'retired',
};

export function brandOutcomeOf(value: unknown): BrandOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(BRAND_OUTCOMES, value)
    ? (value as BrandOutcome)
    : undefined;
}

/* ------------------------------------------------------------- list filters */

type Params = Readonly<Record<string, string | string[] | undefined>>;

function one(params: Params, name: string): string | undefined {
  const raw = params[name];
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text.length === 0 ? undefined : text;
}

function idParam(params: Params, name: string): string | undefined {
  const value = one(params, name);
  return value !== undefined && IdSchema.safeParse(value).success ? value : undefined;
}

function member<T extends string>(list: readonly T[], value: string | undefined): T | undefined {
  return list.find((entry) => entry === value);
}

/** The registry's GET filters; anything unreadable is dropped, never sent. */
export function brandFilterOf(params: Params): {
  readonly state?: BrandState;
  readonly after?: string;
} {
  const state = member(BRAND_STATES, one(params, 'state'));
  const after = idParam(params, 'after');
  return {
    ...(state === undefined ? {} : { state }),
    ...(after === undefined ? {} : { after }),
  };
}

export function brandPayoutFilterOf(params: Params): {
  readonly brandId?: string;
  readonly status?: BrandPayoutStatus;
  readonly after?: string;
} {
  const brandId = idParam(params, 'brandId');
  const status = member(BRAND_PAYOUT_STATUSES, one(params, 'status'));
  const after = idParam(params, 'after');
  return {
    ...(brandId === undefined ? {} : { brandId }),
    ...(status === undefined ? {} : { status }),
    ...(after === undefined ? {} : { after }),
  };
}

/** Whether a typed brand id filter was dropped as unreadable — said, never silently ignored. */
export function droppedBrandId(params: Params): boolean {
  return one(params, 'brandId') !== undefined && idParam(params, 'brandId') === undefined;
}
