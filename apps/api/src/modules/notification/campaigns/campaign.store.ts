/**
 * Platform campaigns' SQL (P90d · TASK-090d). `marketing_campaigns` and
 * `marketing_campaign_pages` are this module's; so is `notification_preferences`,
 * which is where consent lives — the only table the fan-out pages through.
 *
 * **No table names a recipient.** A page records how many accounts it handed
 * to the engine, never which: the console shows counts (PRD §12 q731), the
 * delivery log in Cassandra already says who was sent what, and a second list
 * of "people who received marketing" would be one more place to erase.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { MarketingCampaignChannel, MarketingCampaignStatus } from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface CampaignRow {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly channels: readonly MarketingCampaignChannel[];
  readonly placeKind: 'country' | 'city';
  readonly placeLocationId: string;
  readonly placeCountry: string | null;
  readonly placeName: string;
  readonly status: MarketingCampaignStatus;
  readonly consentingAtSend: number;
  readonly addressed: number;
  readonly pageCount: number;
  readonly sentBy: string | null;
  readonly createdAt: Date;
  readonly completedAt: Date | null;
}

export interface NewCampaign {
  readonly title: string;
  readonly body: string;
  readonly channels: readonly MarketingCampaignChannel[];
  readonly placeKind: 'country' | 'city';
  readonly placeLocationId: string;
  readonly placeCountry: string | null;
  readonly placeName: string;
  readonly consentingAtSend: number;
  readonly sentBy: string;
}

interface RawRow {
  id: string;
  title: string;
  body: string;
  channels: MarketingCampaignChannel[];
  place_kind: 'country' | 'city';
  place_location_id: string;
  place_country: string | null;
  place_name: string;
  status: MarketingCampaignStatus;
  consenting_at_send: number;
  addressed: number;
  page_count: number;
  sent_by: string | null;
  created_at: Date;
  completed_at: Date | null;
}

const COLUMNS = `id, title, body, channels, place_kind, place_location_id, place_country,
  place_name, status, consenting_at_send, addressed, page_count, sent_by, created_at, completed_at`;

function rowOf(raw: RawRow): CampaignRow {
  return {
    id: raw.id,
    title: raw.title,
    body: raw.body,
    channels: raw.channels,
    placeKind: raw.place_kind,
    placeLocationId: raw.place_location_id,
    placeCountry: raw.place_country,
    placeName: raw.place_name,
    status: raw.status,
    consentingAtSend: raw.consenting_at_send,
    addressed: raw.addressed,
    pageCount: raw.page_count,
    sentBy: raw.sent_by,
    createdAt: raw.created_at,
    completedAt: raw.completed_at,
  };
}

@Injectable()
export class CampaignStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* ----------------------------------------------------------------- consent */

  /**
   * One keyset page of the accounts that opted in to marketing and left at
   * least one of the campaign's channels on — ascending, after `cursor`.
   * The dispatcher asks consent again per recipient at send time; this only
   * decides who is worth asking.
   */
  async optedInPage(
    channels: readonly MarketingCampaignChannel[],
    cursor: string | null,
    limit: number,
  ): Promise<string[]> {
    const rows: { user_id: string }[] = await this.dataSource.query(
      `SELECT user_id
         FROM notification_preferences
        WHERE category = 'marketing'
          AND marketing_opt_in
          AND (   ('email' = ANY($1::text[]) AND email)
               OR ('push'  = ANY($1::text[]) AND push)
               OR ('inbox' = ANY($1::text[]) AND inbox))
          AND ($2::uuid IS NULL OR user_id > $2::uuid)
        ORDER BY user_id
        LIMIT $3`,
      [[...channels], cursor, limit],
    );
    return rows.map((row) => row.user_id);
  }

  /* -------------------------------------------------------------- throttle */

  /** Serialises sends to one place, so two cannot both fit one window. */
  async lockPlace(locationId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `marketing-campaign:place:${locationId}`,
    ]);
  }

  /** When this place's campaigns since `since` were sent, for the window. */
  async placeSentSince(locationId: string, since: Date, manager: EntityManager): Promise<Date[]> {
    const rows: { created_at: Date }[] = await manager.query(
      `SELECT created_at FROM marketing_campaigns
        WHERE place_location_id = $1 AND created_at > $2
        ORDER BY created_at`,
      [locationId, since],
    );
    return rows.map((row) => row.created_at);
  }

  /* ------------------------------------------------------------------ rows */

  async insert(campaign: NewCampaign, now: Date, manager: EntityManager): Promise<CampaignRow> {
    const rows: RawRow[] = await manager.query(
      `INSERT INTO marketing_campaigns
         (title, body, channels, place_kind, place_location_id, place_country, place_name,
          consenting_at_send, sent_by, created_at, updated_at)
       VALUES ($1, $2, $3::text[], $4, $5, $6, $7, $8, $9, $10, $10)
       RETURNING ${COLUMNS}`,
      [
        campaign.title,
        campaign.body,
        [...campaign.channels],
        campaign.placeKind,
        campaign.placeLocationId,
        campaign.placeCountry,
        campaign.placeName,
        campaign.consentingAtSend,
        campaign.sentBy,
        now,
      ],
    );
    return rowOf(rows[0] as RawRow);
  }

  async findById(id: string, manager?: EntityManager): Promise<CampaignRow | undefined> {
    const rows: RawRow[] = await this.manager(manager).query(
      `SELECT ${COLUMNS} FROM marketing_campaigns WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? undefined : rowOf(rows[0]);
  }

  async lockById(id: string, manager: EntityManager): Promise<CampaignRow | undefined> {
    const rows: RawRow[] = await manager.query(
      `SELECT ${COLUMNS} FROM marketing_campaigns WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] === undefined ? undefined : rowOf(rows[0]);
  }

  async list(limit: number, offset: number): Promise<{ rows: CampaignRow[]; total: number }> {
    const [rows, count] = await Promise.all([
      this.dataSource.query(
        `SELECT ${COLUMNS} FROM marketing_campaigns
          ORDER BY created_at DESC, id ASC LIMIT $1 OFFSET $2`,
        [limit, offset],
      ) as Promise<RawRow[]>,
      this.dataSource.query(`SELECT count(*)::int AS total FROM marketing_campaigns`) as Promise<
        { total: number }[]
      >,
    ]);
    return { rows: rows.map((raw) => rowOf(raw)), total: count[0]?.total ?? 0 };
  }

  /**
   * Record one fan-out page, once. `true` when this call recorded it — a
   * redelivered page finds its row and adds nothing to the totals, so the
   * figures and the trigger's idempotency key agree.
   */
  async recordPage(
    campaignId: string,
    pageNo: number,
    addressed: number,
    now: Date,
    manager: EntityManager,
  ): Promise<boolean> {
    // A CTE, because `UPDATE … RETURNING` through `manager.query` answers
    // `[rows, affected]` (P50).
    const rows: { id: string }[] = await manager.query(
      `WITH page AS (
         INSERT INTO marketing_campaign_pages (campaign_id, page_no, addressed, created_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (campaign_id, page_no) DO NOTHING
         RETURNING campaign_id
       ), totals AS (
         UPDATE marketing_campaigns c
            SET addressed = c.addressed + $3,
                page_count = c.page_count + 1,
                status = CASE WHEN c.status = 'queued' THEN 'sending' ELSE c.status END,
                updated_at = $4
           FROM page
          WHERE c.id = page.campaign_id
         RETURNING c.id
       )
       SELECT id FROM totals`,
      [campaignId, pageNo, addressed, now],
    );
    return rows.length > 0;
  }

  async complete(
    id: string,
    status: 'sent' | 'failed',
    now: Date,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE marketing_campaigns
          SET status = $2, completed_at = $3, updated_at = $3
        WHERE id = $1 AND status IN ('queued', 'sending')`,
      [id, status, now],
    );
  }

  /* --------------------------------------------------------------- erasure */

  /** `AUTH-6`: the campaign stays (it is the platform's), who sent it does not. */
  async detachSender(userId: string, manager: EntityManager): Promise<number> {
    const rows: { id: string }[] = await manager.query(
      `WITH detached AS (
         UPDATE marketing_campaigns SET sent_by = NULL WHERE sent_by = $1 RETURNING id
       )
       SELECT id FROM detached`,
      [userId],
    );
    return rows.length;
  }

  async sentBy(userId: string): Promise<CampaignRow[]> {
    const rows: RawRow[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM marketing_campaigns WHERE sent_by = $1 ORDER BY created_at`,
      [userId],
    );
    return rows.map((raw) => rowOf(raw));
  }
}
