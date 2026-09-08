/**
 * The IP-geolocation port (`GEO-2`, feature map §4 "Geolocation & IP provider
 * settings").
 *
 * **No document names a vendor**, and inventing one would mean writing a
 * response contract for a service nobody chose. So this is a port with two
 * shipped adapters — the edge-header reader and `none` — and the extension
 * point is the interface rather than a config value listing products JEIGER
 * does not integrate with. PRD §12 question 36.
 *
 * The adapter is given **request headers, never a raw address**. That is not
 * an accident of the shipped implementation: `privacy.location_history_lawful_basis`
 * (P12, ADR-019) established that JEIGER does not write an IP address anywhere,
 * "in any form", and a port that took one would make the next adapter the place
 * that rule quietly stops holding. A vendor lookup that needs the address can
 * read it from the headers it is handed, and answer without storing it.
 */

import type { Coordinates, IpGeolocationProviderName } from '@jeiger/contracts';

/**
 * Everything an IP lookup can establish. Every field is independently
 * `null`-able, because an edge that adds a country header commonly adds nothing
 * else.
 */
export interface IpGeolocation {
  /** ISO-3166-1 alpha-2, upper case. */
  readonly country: string | null;
  /** Admin-1 name or code, as the edge spells it. */
  readonly region: string | null;
  readonly city: string | null;
  readonly coordinates: Coordinates | null;
}

/** Nothing was established. A shared constant so the "unknown" case has one shape. */
export const UNLOCATED: IpGeolocation = Object.freeze({
  country: null,
  region: null,
  city: null,
  coordinates: null,
});

/** The request slice an adapter reads. Node lower-cases incoming header names. */
export type RequestHeaders = Readonly<Record<string, string | string[] | undefined>>;

export interface IpGeolocationProvider {
  readonly name: IpGeolocationProviderName;
  locate(headers: RequestHeaders): IpGeolocation;
}
