/**
 * What the Developer portal draws, decided from the contracts rules the
 * public-API and webhook services apply (P93c · `INT-1`, `MON-3`).
 *
 * Pure and free of `server-only`, so a unit test can hold every rule here to
 * the catalogue it restates.
 *
 * ## A control is drawn only where the service would accept it
 *
 * - **Starting something** (an application, a key, an OAuth client) is asked of
 *   `ApiAccessService.decide` through `GET …/developer/rules` — the owner's
 *   plan with the listing's categories, which `/me/can` cannot ask for a
 *   member who is not the owner — and is also refused below by the caps the
 *   same read carries and by a suspended application (`wrong_state`).
 *   **Revoking, renaming and reading are never gated** (the controller's
 *   header): a lapsed plan must not strand a leaked key.
 * - **Scopes** offered on a credential are `planSellsScope` over the
 *   application's tier — the check `CredentialService` refuses with
 *   `not_in_plan` — so a box nobody may tick is never drawn.
 * - **Redeliver** is drawn for a finished delivery on an active endpoint,
 *   which is `WebhookEndpointService.redeliver`'s `wrong_state` rule read
 *   the other way round.
 * - **Registering a webhook** follows the `outbound_webhooks` flag, asked by
 *   the page for itself (P87e: a service-asked flag leaves the reads
 *   ungated); editing, rotating, deleting and redelivering never are.
 */

import {
  DENY_REASONS,
  PUBLIC_API_REJECT_REASONS,
  PUBLIC_API_RESOURCES,
  apiScopesForOwner,
  WEBHOOK_REJECT_REASONS,
  WEBHOOK_URL_REFUSALS,
  planSellsScope,
  type ApiApplication,
  type ApiOwnerType,
  type ApiPlanTerms,
  type ApiUsageDay,
  type DenyReason,
  type DeveloperRules,
  type PublicApiResource,
  type PublicApiScope,
  type WebhookDelivery,
  type WebhookEndpoint,
} from '@jeiger/contracts';

/* ------------------------------------------------------------ applications */

export type StartRefusal =
  /** `api.access` refused at `can()`'s step. */
  | { readonly kind: 'access'; readonly reason: DenyReason }
  /** `public_api.applications_max_per_business` or `…credentials_max_per_application`. */
  | { readonly kind: 'limit'; readonly max: number }
  /** Nothing is on sale — an operator has not created a tier (TASK-091d's console). */
  | { readonly kind: 'nothing_on_sale' }
  /** An administrator suspended the application (`wrong_state`). */
  | { readonly kind: 'suspended' };

/** May a new application be created now? `null` when yes, else why not. */
export function applicationStartRefusal(
  rules: Pick<DeveloperRules, 'access' | 'applicationsMax'>,
  applicationCount: number,
  plansOnSale: number,
): StartRefusal | null {
  if (!rules.access.allowed) return { kind: 'access', reason: rules.access.reason ?? 'plan' };
  if (plansOnSale === 0) return { kind: 'nothing_on_sale' };
  if (applicationCount >= rules.applicationsMax) {
    return { kind: 'limit', max: rules.applicationsMax };
  }
  return null;
}

/**
 * May a new key or OAuth client be made on this application now? The cap
 * counts **live** credentials of both kinds (`countLiveCredentials`).
 */
export function credentialStartRefusal(
  rules: Pick<DeveloperRules, 'access' | 'credentialsMaxPerApplication'>,
  application: Pick<ApiApplication, 'status'>,
  liveCredentials: number,
): StartRefusal | null {
  if (!rules.access.allowed) return { kind: 'access', reason: rules.access.reason ?? 'plan' };
  if (application.status !== 'active') return { kind: 'suspended' };
  if (liveCredentials >= rules.credentialsMaxPerApplication) {
    return { kind: 'limit', max: rules.credentialsMaxPerApplication };
  }
  return null;
}

/**
 * The scopes a credential on this tier may be granted **to this owner**, in
 * catalogue order: what the tier sells, narrowed to what the owner may hold at
 * all — a network never `leads:read` (`apiScopesForOwner`, ADR-138 §4), which
 * the API refuses at the write as `not_for_owner`.
 */
export function sellableScopes(
  plan: Pick<ApiPlanTerms, 'scopes' | 'fields'> | undefined,
  ownerType: ApiOwnerType,
): readonly PublicApiScope[] {
  if (plan === undefined) return [];
  return apiScopesForOwner(ownerType).filter((scope) => planSellsScope(plan, scope));
}

/** The resources an owner's key can read at all — the usage columns and the tier's fields drawn. */
export function ownerResources(ownerType: ApiOwnerType): readonly PublicApiResource[] {
  const scopes: readonly string[] = apiScopesForOwner(ownerType);
  return PUBLIC_API_RESOURCES.filter((resource) => scopes.includes(`${resource}:read`));
}

/** The versions an application may be pinned to, newest first — the order a person picks from. */
export function versionChoices(
  rules: Pick<DeveloperRules, 'supportedVersions' | 'deprecatedVersions'>,
  current?: string,
): readonly { readonly value: string; readonly deprecated: boolean }[] {
  const choices = rules.supportedVersions.toReversed().map((value) => ({
    value,
    deprecated: rules.deprecatedVersions.includes(value),
  }));
  // A pinned version the platform stopped serving is still shown as what it is.
  if (current !== undefined && !rules.supportedVersions.includes(current)) {
    return [...choices, { value: current, deprecated: true }];
  }
  return choices;
}

/* ------------------------------------------------------------------ usage */

/** A `?month=` value (`YYYY-MM`, UTC), else the month `now` is in. */
export function usageMonthOf(value: unknown, now: Date): string {
  if (typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/u.test(value)) return value;
  return now.toISOString().slice(0, 7);
}

/** The month before and after a `YYYY-MM`, for the report's pager. */
export function adjacentMonths(month: string): {
  readonly previous: string;
  readonly next: string;
} {
  const [year, index] = month.split('-').map(Number) as [number, number];
  const at = (offset: number): string =>
    new Date(Date.UTC(year, index - 1 + offset, 1)).toISOString().slice(0, 7);
  return { previous: at(-1), next: at(1) };
}

export interface UsageRow {
  readonly day: string;
  readonly byResource: Readonly<Partial<Record<PublicApiResource, number>>>;
  readonly total: number;
}

/**
 * The report's days as one row per day, newest first, with a column per
 * resource. The total is **summed from the rows** — the rollup's own figure
 * (`totals.calls`) is shown beside it and is what is billed; this table is
 * what the meter wrote per day.
 */
export function usageRows(days: readonly ApiUsageDay[]): readonly UsageRow[] {
  const byDay = new Map<string, Partial<Record<PublicApiResource, number>>>();
  for (const entry of days) {
    const row = byDay.get(entry.day) ?? {};
    row[entry.resource] = (row[entry.resource] ?? 0) + entry.calls;
    byDay.set(entry.day, row);
  }
  return [...byDay.entries()]
    .toSorted(([a], [b]) => b.localeCompare(a))
    .map(([day, byResource]) => ({
      day,
      byResource,
      total: Object.values(byResource).reduce((sum, calls) => sum + calls, 0),
    }));
}

/** A share of the allowance as a whole percentage; `null` for a tier that includes none. */
export function allowancePercent(calls: number, included: number): number | null {
  return included <= 0 ? null : Math.floor((calls / included) * 100);
}

/* --------------------------------------------------------------- webhooks */

/** May this delivery be sent again? `WebhookEndpointService.redeliver`'s `wrong_state` rule. */
export function canRedeliver(
  delivery: Pick<WebhookDelivery, 'status'>,
  endpoint: Pick<WebhookEndpoint, 'status'>,
): boolean {
  return delivery.status !== 'pending' && endpoint.status === 'active';
}

/** A `?status=` filter for the deliveries, or `undefined` for every status. */
export function deliveryStatusOf(value: unknown): WebhookDelivery['status'] | undefined {
  return value === 'pending' || value === 'delivered' || value === 'failed' ? value : undefined;
}

/** A `?cursor=` the API issued (opaque, bounded), or `undefined`. */
export function deliveryCursorOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_=-]{1,200}$/u.test(value) ? value : undefined;
}

/**
 * How a receiver checks `x-jeiger-signature` — the same arithmetic as
 * `@jeiger/contracts/webhook-crypto` (`signed-payload.ts`), written out for an
 * integrator who is not in this repository. A unit test runs this exact text
 * against `signWebhookPayload`, so the page cannot teach a check that fails.
 */
export const VERIFY_SNIPPET_IMPORT = "import { createHmac, timingSafeEqual } from 'node:crypto';";

export const VERIFY_SNIPPET = `function verify(secret, rawBody, header, toleranceSeconds = 300) {
  const parts = Object.fromEntries(
    String(header ?? '').split(',').map((part) => {
      const at = part.indexOf('=');
      return [part.slice(0, at).trim(), part.slice(at + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  const v1 = parts.v1 ?? '';
  if (!Number.isSafeInteger(t) || !/^[0-9a-f]{64}$/.test(v1)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - t) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(t + '.' + rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(v1, 'hex'));
}`;

/* ---------------------------------------------------------------- refusals */

/**
 * Every code this portal has a sentence for: the public API's reasons, the
 * webhook routes' reasons, and the envelope's `service_unavailable` (a 503
 * carries nothing else, PRD §12 q680). `access_denied` is worded by the step
 * it carries (`details.denied`), from {@link accessKey}.
 */
export const DEVELOPER_SURFACE_REFUSALS: readonly string[] = [
  ...new Set<string>([...PUBLIC_API_REJECT_REASONS, ...WEBHOOK_REJECT_REASONS]),
  'service_unavailable',
];

/** The `messages/` key a refusal is worded by, or `undefined` to keep the API's own sentence. */
export function developerRefusalKey(code: string | undefined): string | undefined {
  if (code === undefined || !DEVELOPER_SURFACE_REFUSALS.includes(code)) return undefined;
  return `developer.refusals.${code}`;
}

/** The sentence for `api.access` refused at a step. */
/**
 * The `developer.` key each owner's `api.access` refusals are worded under:
 * whose plan it is — a listing owner's, or a Pro Network founder's (ADR-138 §2).
 */
export const ACCESS_MESSAGES: Readonly<Record<ApiOwnerType, string>> = {
  business: 'access',
  network: 'networkAccess',
};

export function accessKey(denied: string | undefined, ownerType: ApiOwnerType): string {
  const group = `developer.${ACCESS_MESSAGES[ownerType]}`;
  return denied !== undefined && (DENY_REASONS as readonly string[]).includes(denied)
    ? `${group}.${denied}`
    : `${group}.plan`;
}

/** The sentence for a refused webhook URL, or `undefined` to keep the API's own. */
export function urlRefusalKey(code: string | undefined): string | undefined {
  return code !== undefined && (WEBHOOK_URL_REFUSALS as readonly string[]).includes(code)
    ? `developer.webhooks.urlRefusals.${code}`
    : undefined;
}

/* ---------------------------------------------------------------- outcomes */

/** The closed list a redirect's `?done=` may carry, so a URL cannot put words on the page. */
export const DEVELOPER_OUTCOMES = [
  'application_created',
  'application_saved',
  'key_revoked',
  'client_revoked',
  'webhook_saved',
  'webhook_deleted',
  'redelivered',
  'billing',
  'paid',
] as const;
export type DeveloperOutcome = (typeof DEVELOPER_OUTCOMES)[number];

export function developerOutcomeOf(value: unknown): DeveloperOutcome | undefined {
  return typeof value === 'string' && (DEVELOPER_OUTCOMES as readonly string[]).includes(value)
    ? (value as DeveloperOutcome)
    : undefined;
}

/* ------------------------------------------------------------------ words */

/**
 * An instant as the portal writes it: in **UTC**, and saying so. The meter,
 * the invoices and the delivery log all count in UTC days and months, and a
 * server render does not know the reader's zone — a time that silently moved
 * by the reader's offset would disagree with the usage table beside it.
 */
export function formatInstant(iso: string, locale: string): string {
  // Fields, not `dateStyle`/`timeStyle`: ECMA-402 refuses those beside `timeZoneName`, and the
  // throw took down every page that drew an instant — a delivery, an application (P101h).
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  }).format(new Date(iso));
}
