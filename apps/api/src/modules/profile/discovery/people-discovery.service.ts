/**
 * `PEOPLE_DISCOVERY` — feature map §19's "nearby discovery", in one query.
 *
 * ## What "near" means here
 *
 * A profile's location is `home_location_id`, a `locations` row — a city, not a
 * coordinate. So the distance is between two locations' **centroids**, which is
 * the column P15's own header says the radius query uses: *"`geom` answers
 * 'which location contains this point' and `centroid` answers 'which locations
 * are within this radius' … a city has a centroid long before anybody uploads
 * its boundary, so the radius query must not depend on `geom` being present."*
 *
 * That granularity is a feature rather than a limitation. `PROF-5` treats where
 * a person is carefully everywhere else in this codebase, and a friends-nearby
 * search that resolved to a street would be a live location share that nobody
 * agreed to. City-level is what feature map §19 asks for and all it gets.
 *
 * ## The query
 *
 * `ST_DWithin(::geography, ::geography, metres)` on the two centroids, which
 * uses the GiST index P15 created. `ST_Distance` on the same pair gives the
 * ordering. Both operate on `geography`, so the radius is metres on the
 * spheroid rather than degrees — the mistake that makes a "25 km" search mean
 * something different in Oslo and Nairobi.
 *
 * Accounts with no home location are absent by construction (the join drops
 * them), which is also the right privacy answer: not having said where you are
 * is not the same as being nowhere.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import type {
  NearbyPerson,
  NearbyPeopleQuery,
  PeopleDiscovery,
} from './people-discovery.port.js';

/** One row of the raw projection. */
interface NearbyRow {
  user_id: string;
  distance_m: string | number;
}

@Injectable()
export class PeopleDiscoveryService implements PeopleDiscovery {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async nearby(query: NearbyPeopleQuery): Promise<readonly NearbyPerson[]> {
    /*
     * The exclusion list is bound as an array rather than interpolated, and it
     * always contains at least the caller — `= ANY($n)` on an empty array is
     * legal but would make the caller their own nearest neighbour.
     */
    const excluded = [...new Set([query.userId, ...query.excludeUserIds])];

    const rows: NearbyRow[] = await this.dataSource.query(
      `WITH origin AS (
         SELECT l.centroid AS centroid
           FROM profiles p
           JOIN locations l ON l.id = p.home_location_id
          WHERE p.user_id = $1
       )
       SELECT p.user_id,
              ST_Distance(l.centroid::geography, origin.centroid::geography) AS distance_m
         FROM profiles p
         JOIN locations l ON l.id = p.home_location_id
        CROSS JOIN origin
        WHERE origin.centroid IS NOT NULL
          AND l.centroid IS NOT NULL
          AND NOT (p.user_id = ANY($2::uuid[]))
          AND ST_DWithin(l.centroid::geography, origin.centroid::geography, $3)
        ORDER BY distance_m ASC
        LIMIT $4`,
      [query.userId, excluded, query.radiusKm * 1000, query.limit],
    );

    return rows.map((row) => ({
      userId: row.user_id,
      // `ST_Distance` returns a double; `pg` hands numerics back as strings on
      // some paths, so the conversion is explicit rather than assumed.
      distanceKm: Number(row.distance_m) / 1000,
    }));
  }
}
