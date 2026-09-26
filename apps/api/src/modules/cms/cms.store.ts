/**
 * Every read and write of `cms_documents`, `cms_document_revisions` and
 * `legal_acceptances` (P90 · `CMS-1`). Nothing outside `modules/cms` calls
 * it, and it reads no other module's table.
 *
 * A revision number is **allocated on the parent under its row lock**
 * (`allocateVersion`), never counted from the children — P58/P87b — and every
 * `UPDATE … RETURNING` goes through a CTE, because `manager.query` hands back
 * `[rows, affected]` for a bare one (P50).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  CmsDocumentStatus,
  CmsDocumentType,
  FlagPlatform,
  LegalDocumentKind,
} from '@jeiger/contracts';

import { CmsDocumentRow, CmsRevisionRow, LegalAcceptanceRow } from './entities/cms.entities.js';

export interface CmsListFilter {
  readonly type?: CmsDocumentType | undefined;
  readonly status?: CmsDocumentStatus | undefined;
  /** The draft's `kind` (a page's or a band's), any of these. */
  readonly kinds?: readonly string[] | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface NewAcceptance {
  readonly userId: string;
  readonly kind: LegalDocumentKind;
  readonly version: number;
  readonly locale: string | null;
  readonly platform: FlagPlatform | null;
}

/** The figures a legal document's console reads: a count per published version. */
export interface AcceptanceCount {
  readonly version: number;
  readonly acceptances: number;
}

@Injectable()
export class CmsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* --------------------------------------------------------------- documents */

  async findById(id: string, manager?: EntityManager): Promise<CmsDocumentRow | undefined> {
    return (
      (await this.manager(manager).getRepository(CmsDocumentRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async findByKey(
    type: CmsDocumentType,
    key: string,
    manager?: EntityManager,
  ): Promise<CmsDocumentRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(CmsDocumentRow)
        .findOne({ where: { type, key } })) ?? undefined
    );
  }

  async lock(id: string, manager: EntityManager): Promise<CmsDocumentRow | undefined> {
    return (
      (await manager
        .getRepository(CmsDocumentRow)
        .createQueryBuilder('document')
        .setLock('pessimistic_write')
        .where('document.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  /**
   * `FOR SHARE`: an acceptance must not race a publish that moves the current
   * version, but ten thousand people accepting new terms at once must not
   * queue behind each other either — a shared lock gives both.
   */
  async lockShared(id: string, manager: EntityManager): Promise<CmsDocumentRow | undefined> {
    return (
      (await manager
        .getRepository(CmsDocumentRow)
        .createQueryBuilder('document')
        .setLock('pessimistic_read')
        .where('document.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  /** `undefined` when `(type, key)` is already taken — the unique constraint decides, not a read. */
  async insertDraft(
    row: { type: CmsDocumentType; key: string; draftJson: unknown; updatedBy: string },
    manager: EntityManager,
  ): Promise<CmsDocumentRow | undefined> {
    const [inserted] = (await manager.query(
      `INSERT INTO cms_documents (type, key, draft_json, updated_by)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (type, key) DO NOTHING
       RETURNING id`,
      [row.type, row.key, JSON.stringify(row.draftJson), row.updatedBy],
    )) as { id: string }[];
    return inserted === undefined ? undefined : this.findById(inserted.id, manager);
  }

  async updateDraft(
    id: string,
    draftJson: unknown,
    updatedBy: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE cms_documents SET draft_json = $2::jsonb, updated_by = $3, updated_at = now()
        WHERE id = $1`,
      [id, JSON.stringify(draftJson), updatedBy],
    );
  }

  async insertRevision(
    row: {
      documentId: string;
      version: number;
      bodyJson: unknown;
      requiresAcceptance: boolean;
      publishedAt: Date;
      publishedBy: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO cms_document_revisions
         (document_id, version, body_json, requires_acceptance, published_at, published_by)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6)`,
      [
        row.documentId,
        row.version,
        JSON.stringify(row.bodyJson),
        row.requiresAcceptance,
        row.publishedAt,
        row.publishedBy,
      ],
    );
  }

  /**
   * Make the body live as the **next** version, and return that version. Call
   * only while holding the row lock.
   *
   * One statement, not "allocate, then go live": `cms_documents_draft_check`
   * says a draft has no version, and a CHECK is evaluated per statement — a
   * version bumped on a row still marked `draft` is refused. Every right-hand
   * side reads the row as it was, so `version_seq + 1` is the same number in
   * both columns.
   */
  async publishNext(
    id: string,
    live: { bodyJson: unknown; at: Date; by: string },
    manager: EntityManager,
  ): Promise<number> {
    const [row] = (await manager.query(
      `WITH published AS (
         UPDATE cms_documents
            SET status = 'published', version_seq = version_seq + 1,
                published_version = version_seq + 1, published_json = $2::jsonb,
                published_at = $3, published_by = $4, updated_by = $4, updated_at = now()
          WHERE id = $1
          RETURNING published_version
       ) SELECT published_version FROM published`,
      [id, JSON.stringify(live.bodyJson), live.at, live.by],
    )) as { published_version: number }[];
    if (row === undefined) throw new Error(`cms document ${id} vanished under its lock`);
    return row.published_version;
  }

  async setUnpublished(id: string, by: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE cms_documents
          SET status = 'unpublished', published_json = NULL, published_version = NULL,
              published_at = NULL, published_by = NULL, updated_by = $2, updated_at = now()
        WHERE id = $1`,
      [id, by],
    );
  }

  async deleteDocument(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(CmsDocumentRow).delete({ id });
  }

  async list(filter: CmsListFilter): Promise<{ rows: CmsDocumentRow[]; total: number }> {
    const query = this.dataSource
      .getRepository(CmsDocumentRow)
      .createQueryBuilder('document')
      .orderBy('document.updated_at', 'DESC')
      .addOrderBy('document.id', 'ASC')
      .take(filter.limit)
      .skip(filter.offset);
    if (filter.type !== undefined) query.andWhere('document.type = :type', { type: filter.type });
    if (filter.status !== undefined) {
      query.andWhere('document.status = :status', { status: filter.status });
    }
    if (filter.kinds !== undefined && filter.kinds.length > 0) {
      query.andWhere("document.draft_json->>'kind' IN (:...kinds)", { kinds: [...filter.kinds] });
    }
    const [rows, total] = await query.getManyAndCount();
    return { rows, total };
  }

  /** Every live document of one type, in key order. */
  async live(type: CmsDocumentType): Promise<CmsDocumentRow[]> {
    return this.dataSource.getRepository(CmsDocumentRow).find({
      where: { type, status: 'published' },
      order: { key: 'ASC' },
    });
  }

  /* --------------------------------------------------------------- revisions */

  async revisions(documentId: string, manager?: EntityManager): Promise<CmsRevisionRow[]> {
    return this.manager(manager)
      .getRepository(CmsRevisionRow)
      .find({ where: { documentId }, order: { version: 'DESC' } });
  }

  async revision(
    documentId: string,
    version: number,
    manager?: EntityManager,
  ): Promise<CmsRevisionRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(CmsRevisionRow)
        .findOne({ where: { documentId, version } })) ?? undefined
    );
  }

  /** The newest version marked `requires_acceptance`, per document. */
  async requiredVersions(documentIds: readonly string[]): Promise<Map<string, number>> {
    if (documentIds.length === 0) return new Map();
    const rows = (await this.dataSource.query(
      `SELECT document_id, max(version)::int AS version
         FROM cms_document_revisions
        WHERE document_id = ANY($1::uuid[]) AND requires_acceptance
        GROUP BY document_id`,
      [documentIds],
    )) as { document_id: string; version: number }[];
    return new Map(rows.map((row) => [row.document_id, row.version]));
  }

  /* ------------------------------------------------------------- acceptances */

  /**
   * Record an acceptance. The unique constraint makes a second acceptance of
   * the same version the same row: the existing one is returned, `created`
   * false, and nothing is announced twice.
   */
  async accept(
    row: NewAcceptance,
    now: Date,
    manager: EntityManager,
  ): Promise<{ readonly acceptance: LegalAcceptanceRow; readonly created: boolean }> {
    const inserted = (await manager.query(
      `INSERT INTO legal_acceptances (user_id, kind, version, locale, platform, accepted_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, kind, version) DO NOTHING
       RETURNING id`,
      [row.userId, row.kind, row.version, row.locale, row.platform, now],
    )) as { id: string }[];
    const stored = await manager.getRepository(LegalAcceptanceRow).findOne({
      where: { userId: row.userId, kind: row.kind, version: row.version },
    });
    if (stored === null) throw new Error('a legal acceptance vanished after its insert');
    return { acceptance: stored, created: inserted.length > 0 };
  }

  async acceptancesOf(userId: string): Promise<LegalAcceptanceRow[]> {
    return this.dataSource.getRepository(LegalAcceptanceRow).find({
      where: { userId },
      order: { kind: 'ASC', version: 'ASC' },
    });
  }

  async acceptanceCounts(kind: LegalDocumentKind): Promise<AcceptanceCount[]> {
    const rows = (await this.dataSource.query(
      `SELECT version, count(*)::int AS acceptances
         FROM legal_acceptances WHERE kind = $1 GROUP BY version`,
      [kind],
    )) as { version: number; acceptances: number }[];
    return rows.map((row) => ({ version: row.version, acceptances: row.acceptances }));
  }

  async eraseAcceptancesOf(userId: string): Promise<number> {
    const result = await this.dataSource.getRepository(LegalAcceptanceRow).delete({ userId });
    return result.affected ?? 0;
  }
}
