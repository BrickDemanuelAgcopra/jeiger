/**
 * Reading the request context every commerce route needs.
 *
 * Two values, both written by middleware earlier in the chain, and both read
 * the same way in six controllers — so they are read in one place rather than
 * six.
 *
 * **`region`** comes from `GeoContextMiddleware` (P15), which writes
 * `request.geo` on every route but the probes. It decides the billing currency,
 * the tax region, `MON-5`'s regional split and which `fee_schedule` rows apply.
 * A request that cannot be placed resolves to `undefined`, which every
 * region-scoped rule already treats as "no country" — a `fee_schedule` row
 * aimed at Germany does not apply, a country-restricted coupon is refused.
 *
 * **`idempotencyKey`** is the platform header, honoured globally by
 * `IdempotencyInterceptor` and made mandatory on the payment routes by
 * `@RequiresIdempotencyKey()`. It is read here as well because it is passed
 * *through to Stripe* — two different guarantees that both matter, and the
 * gateway's header explains why.
 */

/** What P15's middleware puts on the request. */
export interface CommerceRequestContext {
  /* Mutable, matching `trust-context.ts` and `social-context.ts`: these are
     Express request objects, and `readonly` fields would not match. */
  geo?: { country?: string; city?: string };
  headers?: Record<string, string | string[] | undefined>;
}

/** The caller's country, or `undefined` when they cannot be placed. */
export function regionOf(request: CommerceRequestContext): string | undefined {
  const country = request.geo?.country;
  return typeof country === 'string' && country.length === 2 ? country : undefined;
}

/**
 * The `Idempotency-Key` header, as a string.
 *
 * Namespaced before it reaches Stripe, because the platform's key is scoped to
 * one JEIGER route and Stripe's is global to the account: two different
 * endpoints legitimately sharing a client-generated key would collide at
 * Stripe and the second would silently return the first's object.
 */
export function idempotencyKeyOf(
  request: CommerceRequestContext,
  namespace: string,
): string | undefined {
  const header = request.headers?.['idempotency-key'];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && value.length > 0 ? `${namespace}:${value}` : undefined;
}
