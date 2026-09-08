/**
 * `resolveLocation({gps|ip|saved})` — `GEO-2`'s three ways of learning where
 * somebody is, behind one answer shape.
 *
 * Each source narrows differently and all three end in the same place: a node
 * of the hierarchy, its ancestor chain, and the regional settings that chain
 * implies.
 *
 * ## `gps`
 *
 * Point-in-polygon first (`ST_Covers`, narrowest match), then **nearest
 * centroid** as a fallback. The fallback is not a nicety: the GeoNames import
 * supplies a point per city and **no polygons at all**, so a fresh installation
 * with boundaries yet to be uploaded would otherwise resolve every GPS fix to
 * nothing. It is bounded by `search.max_radius_km` so a fix in the middle of
 * the Pacific resolves to nothing rather than to Honolulu.
 *
 * ## `ip`
 *
 * Whatever the edge established (`IpGeolocationService`). A coordinate, when
 * the edge supplies one, is better than a name — so it is handed to the `gps`
 * path. Otherwise the country code names a `locations` row, and the city name
 * narrows within it when one matches.
 *
 * **A city name that matches nothing is dropped, not guessed at.** Ending at
 * the country is a correct, coarser answer; picking the nearest-sounding city
 * would put a caller in a place they are not, which is worse than a coarse
 * answer for everything downstream — a radius search, a market restriction, a
 * currency.
 *
 * ## `saved`
 *
 * A location id the caller already holds. **Geo does not read `profiles`** —
 * that is another module's table (CLAUDE.md) — so the id arrives as an argument
 * and the profile module is what knows where it came from.
 *
 * ## Nothing here trusts the caller for `ip`
 *
 * `ResolveLocationInput`'s `ip` variant carries no fields at all, by
 * construction. The headers come from the request; a client that could assert
 * its own country could unlock a regionally-gated capability by asking.
 */

import { Injectable } from '@nestjs/common';
import type {
  Coordinates,
  LocationSummary,
  ResolveLocationInput,
  ResolvedLocation,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { LocationStore, summaryOf } from '../locations/location.store.js';
import { IpGeolocationService } from '../ip/ip-geolocation.service.js';
import type { RequestHeaders } from '../ip/ip-geolocation.types.js';
import { RegionSettingsService } from '../region/region-settings.service.js';

const METRES_PER_KM = 1000;

/** What a resolution is given beyond the input itself. */
export interface ResolveContext {
  /** The request's headers, for the `ip` source. Absent elsewhere. */
  readonly headers?: RequestHeaders | undefined;
}

@Injectable()
export class LocationResolver {
  constructor(
    private readonly locations: LocationStore,
    private readonly ip: IpGeolocationService,
    private readonly regions: RegionSettingsService,
    private readonly config: ConfigStore,
  ) {}

  async resolve(
    input: ResolveLocationInput,
    context: ResolveContext = {},
  ): Promise<ResolvedLocation> {
    switch (input.source) {
      case 'gps': {
        return this.fromCoordinates('gps', input.coordinates, null);
      }
      case 'saved': {
        return this.fromLocationId('saved', input.locationId, null);
      }
      case 'ip': {
        return this.fromIp(context.headers ?? {});
      }
    }
  }

  /* ---------------------------------------------------------------- private */

  private async fromIp(headers: RequestHeaders): Promise<ResolvedLocation> {
    const located = await this.ip.locate(headers);

    if (located.coordinates !== null) {
      return this.fromCoordinates('ip', located.coordinates, located.city);
    }

    if (located.country === null) return this.unresolved('ip', null, null);

    const country = await this.locations.findCountryByCode(located.country);
    if (country === undefined) {
      // The edge named a country JEIGER has not imported. The code is still the
      // truth about the request and `can()`'s eligibility rules key off it, so
      // it is carried even though no node backs it.
      return this.unresolved('ip', located.country, located.city);
    }

    const narrowed =
      located.city === null ? undefined : await this.cityWithin(country.id, located.city);

    return this.answer('ip', narrowed?.id ?? country.id, null, located.city);
  }

  private async fromCoordinates(
    source: 'gps' | 'ip',
    coordinates: Coordinates,
    cityHint: string | null,
  ): Promise<ResolvedLocation> {
    const contained = await this.locations.containingPoint(coordinates);
    if (contained !== undefined) {
      return this.answer(source, contained.id, coordinates, cityHint);
    }

    const maxRadiusKm = await this.config.get('search.max_radius_km');
    const nearest = await this.locations.nearest(coordinates, 'city', maxRadiusKm * METRES_PER_KM);
    if (nearest !== undefined) {
      return this.answer(source, nearest.id, coordinates, cityHint);
    }

    return this.unresolved(source, null, cityHint, coordinates);
  }

  private async fromLocationId(
    source: 'saved',
    locationId: string,
    coordinates: Coordinates | null,
  ): Promise<ResolvedLocation> {
    const location = await this.locations.findById(locationId);
    if (location === undefined) return this.unresolved(source, null, null, coordinates);

    return this.answer(source, location.id, coordinates ?? location.centroid, null);
  }

  /**
   * A city under a country, by name.
   *
   * Exact and case-insensitive, and it takes the most populous match when a
   * country has several — the United States has thirty-odd Springfields, and an
   * edge that says "Springfield" has told us nothing about which. Most populous
   * is a guess, but it is a *bounded* one within a country the edge did state,
   * and it only ever narrows an answer that would otherwise be the country.
   */
  private async cityWithin(countryId: string, name: string): Promise<{ id: string } | undefined> {
    const { items } = await this.locations.list({
      kind: 'city',
      query: name,
      limit: 25,
      offset: 0,
    });

    const exact = items.filter((item) => item.name.toLowerCase() === name.trim().toLowerCase());
    if (exact.length === 0) return undefined;

    // `list` cannot filter by *ancestor*, only by direct parent, so the country
    // check happens here — a city may hang off a state, a county or the country
    // itself.
    for (const candidate of exact) {
      /* At most 25 candidates, and the first match wins; a `Promise.all`
         would walk every chain to answer one question. */
      // oxlint-disable-next-line no-await-in-loop
      const chain = await this.locations.ancestors(candidate.id);
      if (chain.some((node) => node.id === countryId)) return { id: candidate.id };
    }

    return undefined;
  }

  /** Build the answer for a node that exists. */
  private async answer(
    source: ResolvedLocation['source'],
    locationId: string,
    coordinates: Coordinates | null,
    cityHint: string | null,
  ): Promise<ResolvedLocation> {
    const path = await this.locations.ancestors(locationId);
    const settings = await this.regions.forPath(path);
    const self = path.at(-1) ?? null;

    return {
      source,
      location: self,
      path,
      coordinates,
      country: countryCodeOf(path),
      city: cityNameOf(path) ?? cityHint,
      settings,
    };
  }

  /**
   * The answer when nothing in the hierarchy matched.
   *
   * A legitimate outcome rather than an error — an unimported country, a
   * coordinate at sea — and it still carries whatever *was* established, because
   * `can()`'s country-and-age rules (`eligibility_rules`) work off the code
   * whether or not a `locations` row exists for it.
   */
  private async unresolved(
    source: ResolvedLocation['source'],
    country: string | null,
    city: string | null,
    coordinates: Coordinates | null = null,
  ): Promise<ResolvedLocation> {
    return {
      source,
      location: null,
      path: [],
      coordinates,
      country,
      city,
      settings: await this.regions.forPath([]),
    };
  }
}

/** The alpha-2 of the country on a path, when the path reaches one. */
function countryCodeOf(path: readonly LocationSummary[]): string | null {
  const country = path.find((node) => node.kind === 'country');
  const code = country?.code ?? null;
  return code !== null && /^[A-Za-z]{2}$/u.test(code) ? code.toUpperCase() : null;
}

/** The city on a path, when there is one. Used as `ctx.city` in PDD §6. */
function cityNameOf(path: readonly LocationSummary[]): string | null {
  return path.find((node) => node.kind === 'city')?.name ?? null;
}

/** The two fields the `can()` pipeline reads off a resolution. */
export function geoContextOf(resolved: ResolvedLocation): {
  country?: string;
  city?: string;
} {
  return {
    ...(resolved.country === null ? {} : { country: resolved.country }),
    ...(resolved.city === null ? {} : { city: resolved.city }),
  };
}

export { summaryOf };
