/**
 * `outbound_clicks` (TASK-339 · `MON-6`). Raw SQL over the one table.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { ClickOutWrite, OutboundClickKind, OutboundClickSurface } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

/** One recorded click as a list reads it. The token that made it unique is never read back. */
export interface ClickOutRow {
  readonly id: string;
  readonly businessId: string;
  readonly kind: OutboundClickKind;
  readonly surface: OutboundClickSurface;
  readonly createdAt: Date;
}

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

  /** The newest clicks, for one listing or (`null`) for every listing, and how many there are. */
  async page(
    businessId: string | null,
    limit: number,
  ): Promise<{ items: ClickOutRow[]; total: number }> {
    const [rows, counted] = await Promise.all([
      this.dataSource.query<
        {
          id: string;
          business_id: string;
          kind: OutboundClickKind;
          surface: OutboundClickSurface;
          created_at: Date | string;
        }[]
      >(
        `SELECT id, business_id, kind, surface, created_at
           FROM outbound_clicks
          WHERE ($1::uuid IS NULL OR business_id = $1)
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [businessId, limit],
      ),
      this.dataSource.query<{ total: number }[]>(
        `SELECT count(*)::int AS total FROM outbound_clicks
          WHERE ($1::uuid IS NULL OR business_id = $1)`,
        [businessId],
      ),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        businessId: row.business_id,
        kind: row.kind,
        surface: row.surface,
        createdAt: new Date(row.created_at),
      })),
      total: counted[0]?.total ?? 0,
    };
  }
}
