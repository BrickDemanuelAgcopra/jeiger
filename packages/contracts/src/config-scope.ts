/**
 * The scope of one `config` row, and the order rows are resolved in (`CFG-1`).
 *
 * PDD §5.2 gives the column as `config(key, value_json, scope, …)` and the P07
 * prompt fixes its vocabulary: `global`, `region:<code>`, `plan:<id>` and
 * `brand:<id>`. A scope is stored as one opaque string rather than four
 * nullable columns, so `(key, scope)` is a natural primary key and "one row per
 * key per audience" is a database constraint rather than a convention.
 *
 * Resolution is **brand > plan > region > global**: the most specific row that
 * exists wins, and `global` is the floor every key falls back to. That order is
 * the whole point of the column — it is what lets a white-label tenant (P107),
 * a plan and a region each override a product rule without any code branching
 * on a brand, a plan name or a country (CLAUDE.md, Absolute prohibitions).
 *
 * Pure string handling, no I/O: `apps/api`'s `ConfigStore` and the Super Admin
 * Central Settings screen (P31) both build the same chain from the same code.
 */

import { z } from 'zod';
import { CountryCodeSchema, IdSchema } from './primitives.js';

/** The four scope kinds, most specific first — this array *is* the precedence. */
export const CONFIG_SCOPE_KINDS = ['brand', 'plan', 'region', 'global'] as const;
export type ConfigScopeKind = (typeof CONFIG_SCOPE_KINDS)[number];

/**
 * A brand (white-label tenant) identifier.
 *
 * A slug rather than a uuid: MON-4's tenant manager is addressed by name in
 * hostnames and Helm values long before it has database rows, and a scope token
 * is read by humans in the admin console. Deliberately narrow — the token is
 * parsed back out of a `:`-delimited string, so nothing in it may be `:`.
 */
export const BrandIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/u, 'Expected a lower-case brand slug');
export type BrandId = z.infer<typeof BrandIdSchema>;

/**
 * A parsed scope.
 *
 * A discriminated union rather than `{ kind, value? }`, so the compiler knows
 * `global` carries no value and the other three always do.
 */
export type ConfigScope =
  | { readonly kind: 'global' }
  | { readonly kind: 'region'; readonly value: string }
  | { readonly kind: 'plan'; readonly value: string }
  | { readonly kind: 'brand'; readonly value: string };

export const ConfigScopeObjectSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('global') }),
  z.strictObject({ kind: z.literal('region'), value: CountryCodeSchema }),
  z.strictObject({ kind: z.literal('plan'), value: IdSchema }),
  z.strictObject({ kind: z.literal('brand'), value: BrandIdSchema }),
]);

/** The stored form: `global`, `region:US`, `plan:<uuid>`, `brand:acme`. */
export const CONFIG_SCOPE_GLOBAL = 'global';

/**
 * The scope token as it appears in the `config.scope` column and in
 * `/admin/config` request bodies.
 *
 * Validated by parsing rather than by one big regex: the value half has a
 * different shape per kind (an ISO-3166 code, a uuid, a slug) and accepting
 * `region:not-a-country` would put a row in the table that nothing can ever
 * resolve.
 */
export const ConfigScopeTokenSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((token) => tryParseConfigScope(token) !== undefined, {
    message: 'Expected global, region:<ISO-3166-1 alpha-2>, plan:<uuid> or brand:<slug>',
  });
export type ConfigScopeToken = z.infer<typeof ConfigScopeTokenSchema>;

export function formatConfigScope(scope: ConfigScope): ConfigScopeToken {
  return scope.kind === 'global' ? CONFIG_SCOPE_GLOBAL : `${scope.kind}:${scope.value}`;
}

/** Parse a stored token, or `undefined` if it is not a legal scope. */
export function tryParseConfigScope(token: string): ConfigScope | undefined {
  if (token === CONFIG_SCOPE_GLOBAL) return { kind: 'global' };

  const separator = token.indexOf(':');
  if (separator <= 0) return undefined;

  const kind = token.slice(0, separator);
  const value = token.slice(separator + 1);
  const parsed = ConfigScopeObjectSchema.safeParse({ kind, value });
  return parsed.success ? (parsed.data as ConfigScope) : undefined;
}

/** Parse a stored token, throwing on anything the column should never contain. */
export function parseConfigScope(token: string): ConfigScope {
  const scope = tryParseConfigScope(token);
  if (scope === undefined) {
    throw new TypeError(`Not a configuration scope: ${JSON.stringify(token)}`);
  }
  return scope;
}

/**
 * Who is asking, so the resolver knows which overrides may apply.
 *
 * Every field is optional and an absent one simply drops its level out of the
 * chain — an anonymous request on the public masonry feed resolves `global`
 * alone, and nothing has to invent a brand or a plan to ask a question.
 */
export interface ConfigContext {
  readonly brandId?: string | undefined;
  readonly planId?: string | undefined;
  /** ISO-3166-1 alpha-2, as everywhere else in JEIGER (`CountryCodeSchema`). */
  readonly region?: string | undefined;
}

/**
 * The scope tokens to try, most specific first, always ending in `global`.
 *
 * A context value that is not a legal scope value (a malformed country code, a
 * plan id that is not a uuid) is **dropped rather than thrown on**: the caller
 * is a request handler resolving a product rule, and answering with the global
 * default is a better failure than a 500 on a feed request. The admin write
 * path validates its scope explicitly, so a bad value can never reach the
 * table this way.
 */
export function configScopeChain(context: ConfigContext = {}): readonly ConfigScopeToken[] {
  const candidates: ConfigScope[] = [];

  if (context.brandId !== undefined) candidates.push({ kind: 'brand', value: context.brandId });
  if (context.planId !== undefined) candidates.push({ kind: 'plan', value: context.planId });
  if (context.region !== undefined) candidates.push({ kind: 'region', value: context.region });

  const chain = candidates
    .filter((scope) => ConfigScopeObjectSchema.safeParse(scope).success)
    .map(formatConfigScope);

  return [...chain, CONFIG_SCOPE_GLOBAL];
}
