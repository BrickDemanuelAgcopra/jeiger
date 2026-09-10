/**
 * "Who is near this person?" — the other half of a question `modules/social`
 * cannot answer.
 *
 * Feature map §19 row 1 asks for "nearby discovery" among the friends
 * features. Where somebody is comes from `profiles.home_location_id` and the
 * PostGIS geometry on `locations`, and `modules/social` may read neither.
 *
 * The port is deliberately narrow: it takes a radius, a ceiling and a set of
 * ids to leave out, and returns ids. It does **not** take a "who is asking" and
 * apply privacy — the caller has already resolved who is blocked, and every id
 * that comes back still goes through the ordinary profile read before anybody
 * sees a name. What this answers is a geography question and nothing else.
 *
 * A token rather than the class, so `modules/social`'s unit tests supply one
 * method rather than a PostGIS database.
 */

export interface NearbyPeopleQuery {
  /** Whose home location the search is centred on. */
  readonly userId: string;
  readonly radiusKm: number;
  readonly limit: number;
  /** Accounts to leave out — blocks, existing friends, the caller themselves. */
  readonly excludeUserIds: readonly string[];
}

export interface NearbyPerson {
  readonly userId: string;
  readonly distanceKm: number;
}

export interface PeopleDiscovery {
  /**
   * Accounts whose home location is within the radius, nearest first.
   *
   * Empty when the asking account has set no home location — a search centred
   * on nothing has no honest answer, and picking a default city for somebody
   * would put them on a map they never opted into.
   */
  nearby(query: NearbyPeopleQuery): Promise<readonly NearbyPerson[]>;
}

export const PEOPLE_DISCOVERY = Symbol('PEOPLE_DISCOVERY');
