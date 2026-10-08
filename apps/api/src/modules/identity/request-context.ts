/**
 * Building a {@link RequestContext} from an HTTP request.
 *
 * Every `identity` service takes this object rather than an `express.Request`,
 * which is what lets all of them be driven from a unit test with an object
 * literal — and what keeps the one place that knows about headers and proxies
 * down to this file.
 *
 * Two decisions worth stating.
 *
 * **The IP comes from `req.ip`, not from `X-Forwarded-For`.** Express computes
 * `req.ip` from the trust-proxy setting `main.ts` configures for the NGINX
 * ingress; reading the header directly would take whatever the *client* put
 * there, which is a value anyone can set to anything.
 *
 * **The platform and the device id come from headers, not the body.** They
 * describe the request rather than the operation, so a client sets them once
 * for every call rather than adding two fields to five DTOs — and the login and
 * register bodies still accept a `device` object, because the mobile clients
 * send their installation id there. The header wins nothing it should not: a
 * platform is a label used to *restrict* registration, never to grant anything.
 */

import type { ClientPlatform } from '@jeiger/contracts';
import { FLAG_PLATFORMS } from '@jeiger/contracts';

import type { RequestContext } from './identity.types.js';

/** Client-stated platform. Mirrors `/flags/evaluate`'s `platform` parameter. */
export const PLATFORM_HEADER = 'x-jeiger-platform';
/** Client-stated installation id, when it is not in the body. */
export const DEVICE_HEADER = 'x-jeiger-device-id';

/** The slice of an HTTP request this reads. */
export interface ContextualRequest {
  ip?: string | undefined;
  headers: Record<string, string | string[] | undefined>;
  /**
   * TASK-107b · what `BrandContextMiddleware` resolved: a brand, `null` for the
   * core, absent while `white_label` is off.
   */
  brand?: { readonly id: string } | null | undefined;
}

/** What a request body may add — the `device` object of the auth DTOs. */
export interface RequestContextOverrides {
  deviceId?: string | undefined;
  platform?: ClientPlatform | undefined;
  country?: string | undefined;
  locale?: string | undefined;
}

export function buildRequestContext(
  request: ContextualRequest,
  overrides: RequestContextOverrides = {},
): RequestContext {
  return {
    ip: request.ip,
    userAgent: header(request, 'user-agent'),
    deviceId: overrides.deviceId ?? header(request, DEVICE_HEADER),
    platform: overrides.platform ?? platformOf(header(request, PLATFORM_HEADER)),
    country: overrides.country,
    // `Accept-Language` deliberately not parsed here: it is a weighted list, and
    // turning it into one BCP-47 tag is the localisation layer's job, not the
    // auth layer's. A client that wants its locale recorded states it.
    locale: overrides.locale,
    // Never from a header or the body: only the middleware's verdict, which a
    // brand host decides and a header can only name (ADR-011 §2).
    ...(request.brand === undefined ? {} : { brand: request.brand?.id ?? null }),
  };
}

/**
 * Narrow a header to a known platform.
 *
 * An unrecognised value becomes `undefined` rather than being stored: the
 * column is CHECK-constrained to the three platforms, and a client typo must
 * not be an insert failure on a login.
 */
export function platformOf(value: string | undefined): ClientPlatform | undefined {
  if (value === undefined) return undefined;
  const normalised = value.trim().toLowerCase();
  return (FLAG_PLATFORMS as readonly string[]).includes(normalised)
    ? (normalised as ClientPlatform)
    : undefined;
}

/** A single-valued header; a duplicated one yields `undefined` — see the guard. */
function header(request: ContextualRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
