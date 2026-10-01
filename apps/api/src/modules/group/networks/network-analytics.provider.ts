/**
 * `NETWORK_ANALYTICS`, answered from `network_groups`. See the port for why.
 *
 * Plain SQL over the `DataSource` rather than `NetworkStore`: it runs in the
 * nightly pass beside the analytics sources, which are plain SQL too, and the
 * analytics integration suite builds it from a bare `DataSource`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';

import type { NetworkAnalyticsPort } from './network-analytics.port.js';

interface GroupNetworkRow {
  group_id: string;
  network_id: string;
}

@Injectable()
export class NetworkAnalyticsProvider implements NetworkAnalyticsPort {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async networksOfGroupsDuring(from: Date, until: Date): Promise<ReadonlyMap<string, string>> {
    // A membership overlaps the day when it began before the day ended and had
    // not ended before it began. `declined` rows never began (no `joined_at`).
    const rows = await this.dataSource.query<GroupNetworkRow[]>(
      `SELECT DISTINCT ON (group_id) group_id, network_id
         FROM network_groups
        WHERE joined_at IS NOT NULL AND joined_at < $2
          AND (ended_at IS NULL OR ended_at > $1)
        ORDER BY group_id, joined_at DESC`,
      [from, until],
    );
    return new Map(rows.map((row) => [row.group_id, row.network_id]));
  }
}
