/**
 * The config context one Trust & Safety request resolves against.
 *
 * `social-context.ts`'s rule, restated because it is the rule that matters
 * most here: *pipeline and configuration input comes from the server, never
 * from the payload.* `trust.appeal_window_days` is **region**-scoped, so a
 * caller who could name their own region could name themselves a longer window
 * to appeal a ban in.
 *
 * Everything below therefore comes from `request.geo`, which
 * `GeoContextMiddleware` established, and a value it did not establish is left
 * absent — which resolves to the global row, the conservative answer.
 *
 * There is no flag context and no entitlement context here, and that is a
 * decision rather than an omission: **reporting is not gated.** A safety
 * control behind a feature flag is a safety control that an operator can turn
 * off by accident, and one behind an entitlement is one a plan can withhold.
 * See `reports.controller.ts`.
 */

import type { ConfigContext } from '@jeiger/contracts';

/** The slice of the request this reads. Structural, so a test needs no Express. */
export interface TrustRequestContext {
  geo?: { country?: string; city?: string };
}

export function resolveTrustConfigContext(request: TrustRequestContext): ConfigContext {
  const context: { -readonly [Key in keyof ConfigContext]: ConfigContext[Key] } = {};
  if (request.geo?.country !== undefined) context.region = request.geo.country;
  return context;
}
