/**
 * `outbound_clicks` (TASK-339 · `MON-6`). Raw SQL over the one table.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { ClickOutWrite, OutboundClickKind } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

@Injectable()
export class ClickOutStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Record one click. A token seen before records nothing more; answers whether this call wrote it. */
  async record(businessId: string, write: ClickOutWrite): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `WITH written AS (
         INSERT INTO outbound_clicks (business_id, kind, surface, client_token)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT ON CONSTRAINT outbound_clicks_once DO NOTHING
         RETURNING id
       )
       SELECT id FROM written`,
      [businessId, write.kind, write.surface, write.token],
    )) as unknown[];
    return rows.length > 0;
  }

  /** Clicks per kind in `[from, until)`, for one listing or (`null`) for every listing. */
  byKind(
    businessId: string | null,
    from: Date,
    until: Date,
  ): Promise<{ kind: OutboundClickKind; clicks: number }[]> {
    return this.dataSource.query(
      `SELECT kind, count(*)::int AS clicks
         FROM outbound_clicks
        WHERE created_at >= $2 AND created_at < $3
          AND ($1::uuid IS NULL OR business_id = $1)
        GROUP BY kind
        ORDER BY kind`,
      [businessId, from, until],
    );
  }

  /** Clicks per UTC day in `[from, until)`, oldest first. */
  byDay(
    businessId: string | null,
    from: Date,
    until: Date,
  ): Promise<{ date: string; clicks: number }[]> {
    return this.dataSource.query(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, count(*)::int AS clicks
         FROM outbound_clicks
        WHERE created_at >= $2 AND created_at < $3
          AND ($1::uuid IS NULL OR business_id = $1)
        GROUP BY 1
        ORDER BY 1`,
      [businessId, from, until],
    );
  }
}
