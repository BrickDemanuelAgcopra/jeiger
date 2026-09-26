/**
 * `PLACE_RESIDENTS`, answered by walking each account's home location up the
 * `locations` tree — the `profiles ⋈ locations` read `PeopleDiscoveryService`
 * already makes (the tree is geo's public reference data). See the port.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import type { PlaceResidentsPort } from './place-residents.port.js';

/** The tree is six kinds deep (`LOCATION_KINDS`); a cycle cannot loop past this. */
const MAX_DEPTH = 12;

@Injectable()
export class PlaceResidentsService implements PlaceResidentsPort {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async among(placeId: string, userIds: readonly string[]): Promise<ReadonlySet<string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Set();
    const rows: { user_id: string }[] = await this.dataSource.query(
      `WITH RECURSIVE up AS (
         SELECT p.user_id, l.id, l.parent_id, 1 AS depth
           FROM profiles p
           JOIN locations l ON l.id = p.home_location_id
          WHERE p.user_id = ANY($2::uuid[])
         UNION ALL
         SELECT up.user_id, l.id, l.parent_id, up.depth + 1
           FROM up
           JOIN locations l ON l.id = up.parent_id
          WHERE up.depth < $3
       )
       SELECT DISTINCT user_id FROM up WHERE id = $1`,
      [placeId, ids, MAX_DEPTH],
    );
    return new Set(rows.map((row) => row.user_id));
  }
}
