/**
 * `PLACE_RESIDENTS` — which of these accounts live in a place (P90d ·
 * TASK-090d; feature map §35 row 6; PRD §12 q731).
 *
 * A marketing campaign addresses "every consenting account in a country or a
 * city". Consent is `modules/notification`'s (it pages its own opted-in
 * accounts); where somebody lives is this module's (`profiles.home_location_id`).
 * So the question crosses the boundary as a **filter over ids the caller
 * already holds**, never as "list the people in Leeds": the port can only
 * narrow a set, it cannot enumerate a place's residents.
 *
 * A place contains its descendants — a country its states, cities and
 * neighbourhoods, a city its neighbourhoods and postcodes — read upwards from
 * each account's home location, so the work is bounded by the ids asked about
 * (times the tree's depth), not by the size of the country.
 */

export interface PlaceResidentsPort {
  /**
   * The accounts among `userIds` whose home location is `placeId` or inside it.
   * Throws on a failed read: an outage must not look like an empty place.
   */
  among(placeId: string, userIds: readonly string[]): Promise<ReadonlySet<string>>;
}

export const PLACE_RESIDENTS = Symbol.for('jeiger:profile:place-residents');
