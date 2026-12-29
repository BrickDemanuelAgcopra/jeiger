/**
 * What the rotation reads and writes (TASK-331 · `RST-8`): the venue's rule,
 * which sections are off, and each section's seatings in a window of time.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { FloorRotationRule } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

export interface SectionStandingRow {
  readonly sectionId: string;
  readonly sectionName: string;
  readonly staffUserId: string | null;
  readonly onDuty: boolean;
  readonly lastSeatedAt: Date | null;
  readonly currentCovers: number;
  readonly totalCovers: number;
}

@Injectable()
export class FloorRotationStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async ruleOf(businessId: string): Promise<FloorRotationRule | null> {
    const rows = await this.dataSource.query<{ rule: FloorRotationRule }[]>(
      `SELECT rule FROM floor_rotation_settings WHERE business_id = $1`,
      [businessId],
    );
    return rows[0]?.rule ?? null;
  }

  async setRule(businessId: string, rule: FloorRotationRule, actorId: string): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO floor_rotation_settings (business_id, rule, updated_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (business_id)
       DO UPDATE SET rule = EXCLUDED.rule, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [businessId, rule, actorId],
    );
  }

  /** Whether a live section is this business's. */
  async ownsSection(businessId: string, sectionId: string): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT id FROM table_sections
        WHERE id = $1 AND business_id = $2 AND archived_at IS NULL`,
      [sectionId, businessId],
    );
    return rows.length > 0;
  }

  /** Off is a row, on is none: coming back on needs nothing but its removal. */
  async setDuty(sectionId: string, onDuty: boolean, actorId: string): Promise<void> {
    if (onDuty) {
      await this.dataSource.query(`DELETE FROM table_section_duty WHERE section_id = $1`, [
        sectionId,
      ]);
      return;
    }
    await this.dataSource.query(
      `INSERT INTO table_section_duty (section_id, set_by) VALUES ($1, $2)
       ON CONFLICT (section_id) DO NOTHING`,
      [sectionId, actorId],
    );
  }

  /**
   * Every live section with what its tables saw in `[from, to)`.
   *
   * A seating counts **once per section** it touches: a party across two of a
   * server's tables is one party of its size, and one that spans two servers'
   * tables is each server's. `currentCovers` are seatings not yet cleared,
   * whenever they sat down — a table still occupied from before the window is
   * still that server's guests.
   */
  async standings(businessId: string, from: Date, to: Date): Promise<SectionStandingRow[]> {
    const rows = await this.dataSource.query<
      {
        sectionId: string;
        sectionName: string;
        staffUserId: string | null;
        onDuty: boolean;
        lastSeatedAt: Date | null;
        currentCovers: string;
        totalCovers: string;
      }[]
    >(
      `WITH seated AS (
         SELECT DISTINCT t.section_id, s.id, s.party_size, s.seated_at, s.cleared_at
           FROM table_seatings s
           JOIN table_seating_tables st ON st.seating_id = s.id
           JOIN restaurant_tables t ON t.id = st.table_id
          WHERE s.business_id = $1
            AND t.section_id IS NOT NULL
            AND (s.cleared_at IS NULL OR (s.seated_at >= $2 AND s.seated_at < $3))
       )
       SELECT sec.id            AS "sectionId",
              sec.name          AS "sectionName",
              sec.staff_user_id AS "staffUserId",
              (duty.section_id IS NULL) AS "onDuty",
              max(seated.seated_at) FILTER (WHERE seated.seated_at >= $2 AND seated.seated_at < $3)
                                AS "lastSeatedAt",
              COALESCE(sum(seated.party_size) FILTER (WHERE seated.cleared_at IS NULL), 0)
                                AS "currentCovers",
              COALESCE(sum(seated.party_size)
                         FILTER (WHERE seated.seated_at >= $2 AND seated.seated_at < $3), 0)
                                AS "totalCovers"
         FROM table_sections sec
         LEFT JOIN table_section_duty duty ON duty.section_id = sec.id
         LEFT JOIN seated ON seated.section_id = sec.id
        WHERE sec.business_id = $1 AND sec.archived_at IS NULL
        GROUP BY sec.id, sec.name, sec.staff_user_id, duty.section_id
        ORDER BY sec.name, sec.id`,
      [businessId, from, to],
    );
    return rows.map((row) => ({
      sectionId: row.sectionId,
      sectionName: row.sectionName,
      staffUserId: row.staffUserId,
      onDuty: row.onDuty,
      lastSeatedAt: row.lastSeatedAt,
      currentCovers: Number(row.currentCovers),
      totalCovers: Number(row.totalCovers),
    }));
  }
}
