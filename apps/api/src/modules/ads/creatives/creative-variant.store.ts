/**
 * `ad_creative_variants` (P101g · `ADS-3`; ADR-145 §3). Parameterized SQL over
 * a `DataSource`, the attribution store's shape; nothing outside `modules/ads`
 * reads it.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { AdCreativeVariantKind, AdCreativeVariantStatus, AdCta } from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

export interface CreativeVariantRow {
  readonly id: string;
  readonly campaignId: string;
  readonly organizationId: string;
  readonly kind: AdCreativeVariantKind;
  readonly status: AdCreativeVariantStatus;
  readonly headline: string;
  readonly body: string | null;
  readonly imageMediaId: string | null;
  readonly cta: AdCta;
  readonly partnerBusinessId: string | null;
  readonly partnerDecidedBy: string | null;
  readonly partnerDecidedAt: Date | null;
  readonly reviewNote: string | null;
  readonly reviewedBy: string | null;
  readonly reviewedAt: Date | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What an organization writes. */
export interface CreativeVariantText {
  readonly kind: AdCreativeVariantKind;
  readonly headline: string;
  readonly body: string | null;
  readonly imageMediaId: string | null;
  readonly cta: AdCta;
  readonly partnerBusinessId: string | null;
}

/** The columns a move may set beside the status. */
export interface CreativeVariantMove {
  readonly partnerDecidedBy?: string | null;
  readonly partnerDecidedAt?: Date | null;
  readonly reviewNote?: string | null;
  readonly reviewedBy?: string | null;
  readonly reviewedAt?: Date | null;
}

interface RawVariant {
  id: string;
  campaign_id: string;
  organization_id: string;
  kind: AdCreativeVariantKind;
  status: AdCreativeVariantStatus;
  headline: string;
  body: string | null;
  image_media_id: string | null;
  cta: AdCta;
  partner_business_id: string | null;
  partner_decided_by: string | null;
  partner_decided_at: Date | null;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `id, campaign_id, organization_id, kind, status, headline, body, image_media_id, cta,
  partner_business_id, partner_decided_by, partner_decided_at, review_note, reviewed_by, reviewed_at,
  created_by, created_at, updated_at`;

@Injectable()
export class CreativeVariantStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  async find(id: string, manager?: EntityManager): Promise<CreativeVariantRow | null> {
    const rows: RawVariant[] = await (manager ?? this.dataSource.manager).query(
      `SELECT ${COLUMNS} FROM ad_creative_variants WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toRow(rows[0]);
  }

  async lock(manager: EntityManager, id: string): Promise<CreativeVariantRow | null> {
    const rows: RawVariant[] = await manager.query(
      `SELECT ${COLUMNS} FROM ad_creative_variants WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] === undefined ? null : toRow(rows[0]);
  }

  async ofCampaign(campaignId: string): Promise<CreativeVariantRow[]> {
    const rows: RawVariant[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_creative_variants WHERE campaign_id = $1 ORDER BY created_at, id`,
      [campaignId],
    );
    return rows.map(toRow);
  }

  /** Variants still in play (not retired) — what `maxVariantsPerCampaign` counts. */
  async liveCount(manager: EntityManager, campaignId: string): Promise<number> {
    const rows: { n: number }[] = await manager.query(
      `SELECT count(*)::int AS n FROM ad_creative_variants
        WHERE campaign_id = $1 AND status <> 'retired'`,
      [campaignId],
    );
    return rows[0]?.n ?? 0;
  }

  async insert(
    manager: EntityManager,
    variant: CreativeVariantText & {
      readonly campaignId: string;
      readonly organizationId: string;
      readonly createdBy: string;
    },
  ): Promise<string> {
    const rows: { id: string }[] = await manager.query(
      `INSERT INTO ad_creative_variants
         (campaign_id, organization_id, kind, headline, body, image_media_id, cta,
          partner_business_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        variant.campaignId,
        variant.organizationId,
        variant.kind,
        variant.headline,
        variant.body,
        variant.imageMediaId,
        variant.cta,
        variant.partnerBusinessId,
        variant.createdBy,
      ],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('ad_creative_variants insert returned no id');
    return id;
  }

  /**
   * Rewrite a variant's text and send it back to draft, clearing every
   * decision the old text had: a partner approved, and a reviewer judged,
   * something else.
   */
  async rewrite(manager: EntityManager, id: string, text: CreativeVariantText): Promise<void> {
    await manager.query(
      `UPDATE ad_creative_variants
          SET kind = $2, headline = $3, body = $4, image_media_id = $5, cta = $6,
              partner_business_id = $7, status = 'draft',
              partner_decided_by = NULL, partner_decided_at = NULL,
              review_note = NULL, reviewed_by = NULL, reviewed_at = NULL, updated_at = now()
        WHERE id = $1`,
      [
        id,
        text.kind,
        text.headline,
        text.body,
        text.imageMediaId,
        text.cta,
        text.partnerBusinessId,
      ],
    );
  }

  async move(
    manager: EntityManager,
    id: string,
    to: AdCreativeVariantStatus,
    columns: CreativeVariantMove = {},
  ): Promise<void> {
    const sets = ['status = $2', 'updated_at = now()'];
    const params: unknown[] = [id, to];
    const add = (column: string, value: unknown): void => {
      params.push(value);
      sets.push(`${column} = $${String(params.length)}`);
    };
    if (columns.partnerDecidedBy !== undefined) add('partner_decided_by', columns.partnerDecidedBy);
    if (columns.partnerDecidedAt !== undefined) add('partner_decided_at', columns.partnerDecidedAt);
    if (columns.reviewNote !== undefined) add('review_note', columns.reviewNote);
    if (columns.reviewedBy !== undefined) add('reviewed_by', columns.reviewedBy);
    if (columns.reviewedAt !== undefined) add('reviewed_at', columns.reviewedAt);
    await manager.query(`UPDATE ad_creative_variants SET ${sets.join(', ')} WHERE id = $1`, params);
  }

  /** Approved variants of these campaigns — what the candidate cache rotates. */
  async approvedOf(campaignIds: readonly string[]): Promise<CreativeVariantRow[]> {
    if (campaignIds.length === 0) return [];
    const rows: RawVariant[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_creative_variants
        WHERE campaign_id = ANY($1::uuid[]) AND status = 'approved'
        ORDER BY created_at, id`,
      [[...campaignIds]],
    );
    return rows.map(toRow);
  }

  /** A partner listing's co-branded variants that have reached it (drafts never have). */
  async forPartner(businessId: string): Promise<CreativeVariantRow[]> {
    const rows: RawVariant[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_creative_variants
        WHERE partner_business_id = $1 AND status <> 'draft'
        ORDER BY (status = 'awaiting_partner') DESC, updated_at DESC, id
        LIMIT 200`,
      [businessId],
    );
    return rows.map(toRow);
  }

  /** `GET /admin/ads/creatives` — the review queue first-in first-out, the rest newest first. */
  async page(filter: {
    readonly status?: AdCreativeVariantStatus | undefined;
    readonly organizationId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: CreativeVariantRow[]; readonly total: number }> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.status !== undefined) {
      params.push(filter.status);
      clauses.push(`status = $${String(params.length)}`);
    }
    if (filter.organizationId !== undefined) {
      params.push(filter.organizationId);
      clauses.push(`organization_id = $${String(params.length)}`);
    }
    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`;
    const order = filter.status === 'in_review' ? 'updated_at ASC, id' : 'updated_at DESC, id';
    const rows: RawVariant[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_creative_variants ${where} ORDER BY ${order}
        LIMIT $${String(params.length + 1)} OFFSET $${String(params.length + 2)}`,
      [...params, filter.limit, filter.offset],
    );
    const counted: { n: number }[] = await this.dataSource.query(
      `SELECT count(*)::int AS n FROM ad_creative_variants ${where}`,
      params,
    );
    return { items: rows.map(toRow), total: counted[0]?.n ?? 0 };
  }

  /** `AUTH-6` · the variants an account wrote, for its export. */
  async writtenBy(userId: string): Promise<CreativeVariantRow[]> {
    const rows: RawVariant[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM ad_creative_variants WHERE created_by = $1 ORDER BY created_at`,
      [userId],
    );
    return rows.map(toRow);
  }

  /** `AUTH-6` · erasure keeps every variant and forgets who wrote, approved or reviewed it. */
  async forgetPerson(userId: string): Promise<number> {
    const rows: { id: string }[] = await this.dataSource.query(
      `WITH changed AS (
         UPDATE ad_creative_variants
            SET created_by = CASE WHEN created_by = $1 THEN NULL ELSE created_by END,
                partner_decided_by = CASE WHEN partner_decided_by = $1 THEN NULL ELSE partner_decided_by END,
                reviewed_by = CASE WHEN reviewed_by = $1 THEN NULL ELSE reviewed_by END
          WHERE $1 IN (created_by, partner_decided_by, reviewed_by)
          RETURNING id)
       SELECT id FROM changed`,
      [userId],
    );
    return rows.length;
  }
}

function toRow(raw: RawVariant): CreativeVariantRow {
  return {
    id: raw.id,
    campaignId: raw.campaign_id,
    organizationId: raw.organization_id,
    kind: raw.kind,
    status: raw.status,
    headline: raw.headline,
    body: raw.body,
    imageMediaId: raw.image_media_id,
    cta: raw.cta,
    partnerBusinessId: raw.partner_business_id,
    partnerDecidedBy: raw.partner_decided_by,
    partnerDecidedAt: raw.partner_decided_at,
    reviewNote: raw.review_note,
    reviewedBy: raw.reviewed_by,
    reviewedAt: raw.reviewed_at,
    createdBy: raw.created_by,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}
