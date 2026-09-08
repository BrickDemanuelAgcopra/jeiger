/**
 * IP geolocation from the edge's own headers — the shipped default (`GEO-2`).
 *
 * Cloudflare, Fastly, CloudFront and every cloud load balancer can be
 * configured to resolve the client address themselves and add the answer as
 * request headers. Reading those costs nothing, needs no credential, makes no
 * outbound call, and — the part that matters for `privacy.location_history_lawful_basis`
 * — never puts JEIGER in possession of an address it would then have to decide
 * what to do with.
 *
 * The five header names are `geo.ip_headers`, defaulting to Cloudflare's
 * (`cf-ipcountry` is on by default; the other four are its "Add visitor
 * location headers" managed transform). An operator behind a different edge
 * renames all five in one config write.
 *
 * **A missing header resolves to nothing, and nothing is a real answer.** It
 * flows into `can()` as a caller whose country the request could not establish,
 * which `evaluateGeoFeatureRules` and `evaluateEligibility` both treat as a
 * denial for any restricted capability. That is the fail-closed direction and
 * the reason this adapter never guesses: an edge that is misconfigured should
 * make restricted features unavailable, not available everywhere.
 *
 * One value is filtered explicitly: Cloudflare sends `XX` for a client whose
 * country it could not determine and `T1` for a Tor exit node. Both are
 * "unknown" wearing a two-letter code, and letting either through would make an
 * unlocatable caller look located.
 */

import type { IpHeaderMap } from '@jeiger/contracts';

import {
  UNLOCATED,
  type IpGeolocation,
  type IpGeolocationProvider,
  type RequestHeaders,
} from './ip-geolocation.types.js';

/** Cloudflare's placeholders for "no country" and "Tor". */
export const UNKNOWN_COUNTRY_CODES: ReadonlySet<string> = new Set(['XX', 'T1']);

export class HeaderIpGeolocationProvider implements IpGeolocationProvider {
  readonly name = 'header' as const;

  constructor(private readonly headerNames: IpHeaderMap) {}

  locate(headers: RequestHeaders): IpGeolocation {
    const country = this.countryFrom(headers);
    const region = this.textFrom(headers, this.headerNames.region);
    const city = this.textFrom(headers, this.headerNames.city);

    const latitude = this.numberFrom(headers, this.headerNames.latitude);
    const longitude = this.numberFrom(headers, this.headerNames.longitude);

    if (country === null && region === null && city === null && latitude === null) {
      return UNLOCATED;
    }

    return {
      country,
      region,
      city,
      coordinates: latitude === null || longitude === null ? null : { latitude, longitude },
    };
  }

  private countryFrom(headers: RequestHeaders): string | null {
    const value = this.textFrom(headers, this.headerNames.country);
    if (value === null || !/^[A-Za-z]{2}$/u.test(value)) return null;

    const code = value.toUpperCase();
    return UNKNOWN_COUNTRY_CODES.has(code) ? null : code;
  }

  private textFrom(headers: RequestHeaders, name: string): string | null {
    // Node lower-cases incoming header names; the config value is lower-cased
    // here too so `CF-IPCountry` in the row still finds `cf-ipcountry` on the
    // request.
    const raw = headers[name.toLowerCase()];
    // A repeated header arrives as an array. The first value is the edge's;
    // anything after it came from somewhere else and is not to be trusted.
    const value = Array.isArray(raw) ? raw.at(0) : raw;
    if (typeof value !== 'string') return null;

    const trimmed = value.trim();
    return trimmed.length === 0 ? null : trimmed;
  }

  private numberFrom(headers: RequestHeaders, name: string): number | null {
    const text = this.textFrom(headers, name);
    if (text === null) return null;

    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : null;
  }
}

/** `geo.ip_provider = 'none'`: the platform learns nothing from a request. */
export class NullIpGeolocationProvider implements IpGeolocationProvider {
  readonly name = 'none' as const;

  locate(): IpGeolocation {
    return UNLOCATED;
  }
}
