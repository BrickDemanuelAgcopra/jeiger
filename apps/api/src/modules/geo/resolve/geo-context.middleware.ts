/**
 * Puts `request.geo` on every request — the missing input to PDD §6 step 2.
 *
 * `buildEntitlementContext` (`modules/entitlement/can/entitlement-context.ts`)
 * and `buildFlagContext` (`modules/flags/flag-context.ts`) have both read
 * `request.geo` since P08, and until now **nothing wrote it**: `ctx.country`
 * was always `undefined`, so every country-scoped flag target and every
 * eligibility rule resolved against an unlocatable caller. This closes that.
 *
 * **Middleware rather than an interceptor, and that is forced.** Nest runs
 * middleware → guards → interceptors, and the two consumers are a *guard*
 * (`RequiresGuard`) and the flag evaluator it calls. An interceptor would run
 * after the decision it is supposed to inform.
 *
 * **It reads headers and nothing else.** No database, no ancestor walk, no
 * geocoding — one already-cached config read and a lookup in an object that is
 * on the request anyway. That is affordable on every request, and a resolution
 * that touched `locations` would not be: it would put a query in front of
 * `/health`, every static asset and every unauthenticated 404.
 *
 * The narrowing from a country code to a *node* of the hierarchy happens in
 * `GeoFeatureRuleHook`, lazily, and only when a rule for the capability
 * actually exists — which on a fresh installation is never.
 *
 * **Nothing here reads a value the caller supplied.** The rule
 * `EntitlementContext` states: every dimension decides whether a gated
 * capability is available, so a client that could assert its own country could
 * unlock a regionally-restricted one by asking. The headers this reads are
 * added by the edge and, on a correctly configured deployment, stripped from
 * anything the client sent.
 */

import { Injectable, type NestMiddleware } from '@nestjs/common';

import { IpGeolocationService } from '../ip/ip-geolocation.service.js';
import type { RequestHeaders } from '../ip/ip-geolocation.types.js';

/** The slice of the request this writes. Structural, like `EntitlementRequest`. */
export interface GeoAwareRequest {
  headers?: RequestHeaders;
  geo?: { country?: string; city?: string };
}

@Injectable()
export class GeoContextMiddleware implements NestMiddleware {
  constructor(private readonly ip: IpGeolocationService) {}

  async use(request: GeoAwareRequest, _response: unknown, next: () => void): Promise<void> {
    const located = await this.ip.locate(request.headers ?? {});

    // Only set what was established. An absent field is meaningful downstream —
    // "the request could not say" — and writing `undefined` explicitly versus
    // not writing the key at all must not be two different things.
    const geo: { country?: string; city?: string } = {};
    if (located.country !== null) geo.country = located.country;
    if (located.city !== null) geo.city = located.city;

    request.geo = geo;
    next();
  }
}
