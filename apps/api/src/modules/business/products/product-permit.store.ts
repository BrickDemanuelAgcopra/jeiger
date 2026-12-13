/**
 * Every statement on `product_type_permits`, `business_permits` and
 * `product_permits` (TASK-295 · `BIZ-12` D, PDD §8.15 D).
 *
 * Explicit SQL beside `ProductTypeStore`, for its reason: no entity maps these
 * tables, so the suites that hand-list the product migrations keep loading
 * `ProductRow` unchanged. Every value is a bind parameter; the only identifiers
 * interpolated are the two table and column names of {@link LEVEL_TABLES}, a
 * list this file wrote. Every method takes an `EntityManager` so a write joins
 * its caller's transaction.
 *
 * `expires_on` is a `date`, read as `yyyy-mm-dd` text (`to_char`): the driver
 * would otherwise turn it into a `Date` at local midnight, and a permit would
 * expire a day early or late depending on the pod's zone.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  Permit,
  PermitKind,
  PermitLevel,
  PermitStatus,
  ProductTypePermit,
} from '@jeiger/contracts';

/** The table and subject column of each level. Never caller input. */
const LEVEL_TABLES = {
  business: { table: 'business_permits', subject: 'business_id' },
  product: { table: 'product_permits', subject: 'product_id' },
} as const satisfies Record<PermitLevel, { table: string; subject: string }>;

interface PermitRow {
  id: string;
  business_id: string;
  product_id: string | null;
  permit_kind: PermitKind;
  number: string;
  expires_on: string;
  proof_media_ids: string[];
  status: PermitStatus;
  note: string | null;
  filed_by: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** A permit as the service holds it: the wire shape plus who filed it. */
export interface StoredPermit extends Omit<Permit, 'proofUrls'> {
  readonly filedBy: string | null;
}

/** A row of the admin queue, with the names a reviewer reads. */
export interface StoredQueuePermit extends StoredPermit {
  readonly businessName: string | null;
  readonly productName: string | null;
}

/**
 * Every column a permit read selects, for one level. A product permit's
 * business is its product's, joined in.
 */
function selectFrom(level: PermitLevel): string {
  if (level === 'business') {
    return `SELECT x.id, x.business_id, NULL::uuid AS product_id, x.permit_kind, x.number,
                   to_char(x.expires_on, 'YYYY-MM-DD') AS expires_on, x.proof_media_ids,
                   x.status, x.note, x.filed_by, x.reviewed_by, x.reviewed_at, x.created_at,
                   x.updated_at
              FROM business_permits x`;
  }
  return `SELECT x.id, p.business_id, x.product_id, x.permit_kind, x.number,
                 to_char(x.expires_on, 'YYYY-MM-DD') AS expires_on, x.proof_media_ids,
                 x.status, x.note, x.filed_by, x.reviewed_by, x.reviewed_at, x.created_at,
                 x.updated_at
            FROM product_permits x
            JOIN products p ON p.id = x.product_id`;
}

function toPermit(level: PermitLevel, row: PermitRow): StoredPermit {
  return {
    id: row.id,
    level,
    businessId: row.business_id,
    productId: row.product_id,
    permitKind: row.permit_kind,
    number: row.number,
    expiresOn: row.expires_on,
    proofMediaIds: row.proof_media_ids,
    status: row.status,
    note: row.note,
    reviewedAt: row.reviewed_at === null ? null : new Date(row.reviewed_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    filedBy: row.filed_by,
  };
}

export interface PermitWrite {
  readonly permitKind: PermitKind;
  readonly number: string;
  readonly expiresOn: string;
  readonly proofMediaIds: readonly string[];
}

export interface PermitQueueFilter {
  readonly status?: PermitStatus | undefined;
  readonly kind?: PermitKind | undefined;
  readonly level?: PermitLevel | undefined;
  readonly businessId?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** A live product whose type requires a kind with a lapsed approval. */
export interface ExpiryCandidate {
  readonly productId: string;
  readonly businessId: string;
}

@Injectable()
export class ProductPermitStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * ------------------------------------------------------------ type permits
   */

  /** The kinds a product type lists, in catalogue order of insertion. */
  async kindsForType(productTypeId: string, manager?: EntityManager): Promise<ProductTypePermit[]> {
    const rows = (await this.manager(manager).query(
      `SELECT permit_kind, required FROM product_type_permits
        WHERE product_type_id = $1 ORDER BY permit_kind`,
      [productTypeId],
    )) as { permit_kind: PermitKind; required: boolean }[];
    return rows.map((row) => ({ permitKind: row.permit_kind, required: row.required }));
  }

  /** The product's type and its business, or undefined for no such product. */
  async productFacts(
    productId: string,
    manager?: EntityManager,
  ): Promise<
    { businessId: string; productTypeId: string | null; status: string; name: string } | undefined
  > {
    const rows = (await this.manager(manager).query(
      `SELECT business_id, product_type_id, status, name FROM products WHERE id = $1`,
      [productId],
    )) as { business_id: string; product_type_id: string | null; status: string; name: string }[];
    const row = rows[0];
    return row === undefined
      ? undefined
      : {
          businessId: row.business_id,
          productTypeId: row.product_type_id,
          status: row.status,
          name: row.name,
        };
  }

  /*
   * ------------------------------------------------------------------ reads
   */

  async findById(
    level: PermitLevel,
    id: string,
    manager?: EntityManager,
  ): Promise<StoredPermit | undefined> {
    const rows = (await this.manager(manager).query(`${selectFrom(level)} WHERE x.id = $1`, [
      id,
    ])) as PermitRow[];
    const row = rows[0];
    return row === undefined ? undefined : toPermit(level, row);
  }

  /** A business's seller permits, newest first. */
  async forBusiness(businessId: string, manager?: EntityManager): Promise<StoredPermit[]> {
    const rows = (await this.manager(manager).query(
      `${selectFrom('business')} WHERE x.business_id = $1 ORDER BY x.created_at DESC, x.id`,
      [businessId],
    )) as PermitRow[];
    return rows.map((row) => toPermit('business', row));
  }

  /** A product's certifications, newest first. */
  async forProduct(productId: string, manager?: EntityManager): Promise<StoredPermit[]> {
    const rows = (await this.manager(manager).query(
      `${selectFrom('product')} WHERE x.product_id = $1 ORDER BY x.created_at DESC, x.id`,
      [productId],
    )) as PermitRow[];
    return rows.map((row) => toPermit('product', row));
  }

  /** Seller permits of several businesses at once (the expiry sweep). */
  async forBusinesses(
    businessIds: readonly string[],
    manager?: EntityManager,
  ): Promise<StoredPermit[]> {
    if (businessIds.length === 0) return [];
    const rows = (await this.manager(manager).query(
      `${selectFrom('business')} WHERE x.business_id = ANY($1::uuid[])`,
      [[...businessIds]],
    )) as PermitRow[];
    return rows.map((row) => toPermit('business', row));
  }

  /** The admin queue across both levels, oldest first, with names. */
  async queue(
    filter: PermitQueueFilter,
    manager?: EntityManager,
  ): Promise<{ items: StoredQueuePermit[]; total: number }> {
    const parts = (['business', 'product'] as const)
      .filter((level) => filter.level === undefined || filter.level === level)
      .map((level) => `SELECT '${level}' AS level, q.* FROM (${selectFrom(level)}) q`);
    const union = parts.join(' UNION ALL ');
    const where = `WHERE ($1::text IS NULL OR u.status = $1)
                     AND ($2::text IS NULL OR u.permit_kind = $2)
                     AND ($3::uuid IS NULL OR u.business_id = $3)`;
    const params = [filter.status ?? null, filter.kind ?? null, filter.businessId ?? null];
    const [rows, counted] = await Promise.all([
      this.manager(manager).query(
        `SELECT u.*, b.name AS business_name, p.name AS product_name
           FROM (${union}) u
           LEFT JOIN businesses b ON b.id = u.business_id
           LEFT JOIN products p ON p.id = u.product_id
          ${where}
          ORDER BY u.created_at, u.id
          LIMIT $4 OFFSET $5`,
        [...params, filter.limit, filter.offset],
      ) as Promise<
        (PermitRow & {
          level: PermitLevel;
          business_name: string | null;
          product_name: string | null;
        })[]
      >,
      this.manager(manager).query(
        `SELECT count(*)::int AS total FROM (${union}) u ${where}`,
        params,
      ) as Promise<{ total: number }[]>,
    ]);
    return {
      items: rows.map((row) =>
        Object.assign(toPermit(row.level, row), {
          businessName: row.business_name,
          productName: row.product_name,
        }),
      ),
      total: counted[0]?.total ?? 0,
    };
  }

  /*
   * ----------------------------------------------------------------- writes
   */

  async insert(
    level: PermitLevel,
    subjectId: string,
    write: PermitWrite,
    filedBy: string | null,
    manager: EntityManager,
  ): Promise<string> {
    const { table, subject } = LEVEL_TABLES[level];
    const rows = (await manager.query(
      `INSERT INTO ${table} (${subject}, permit_kind, number, expires_on, proof_media_ids, filed_by)
       VALUES ($1, $2, $3, $4::date, $5::uuid[], $6)
       RETURNING id`,
      [
        subjectId,
        write.permitKind,
        write.number,
        write.expiresOn,
        [...write.proofMediaIds],
        filedBy,
      ],
    )) as { id: string }[];
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`insert into ${table} returned no id`);
    return id;
  }

  /** Replace a permit still under review: new number, date and proofs, review restarted. */
  async replace(
    level: PermitLevel,
    id: string,
    write: PermitWrite,
    filedBy: string | null,
    manager: EntityManager,
  ): Promise<void> {
    const { table } = LEVEL_TABLES[level];
    await manager.query(
      `UPDATE ${table}
          SET number = $2, expires_on = $3::date, proof_media_ids = $4::uuid[], filed_by = $5,
              status = 'reviewing', note = NULL, reviewed_by = NULL, reviewed_at = NULL,
              updated_at = now()
        WHERE id = $1`,
      [id, write.number, write.expiresOn, [...write.proofMediaIds], filedBy],
    );
  }

  /**
   * Move a permit from one of `from` to `status`, conditionally, so two
   * reviewers (or a review and a withdrawal) reduce to one winner. Answers
   * whether this call moved it.
   */
  async transition(
    level: PermitLevel,
    id: string,
    from: readonly PermitStatus[],
    to: { status: PermitStatus; note?: string | null; reviewedBy?: string | null },
    manager: EntityManager,
  ): Promise<boolean> {
    const { table } = LEVEL_TABLES[level];
    const reviewed = to.status === 'approved' || to.status === 'rejected';
    const rows = (await manager.query(
      `WITH moved AS (
         UPDATE ${table}
            SET status = $3,
                note = CASE WHEN $4::boolean THEN $5 ELSE note END,
                reviewed_by = CASE WHEN $4::boolean THEN $6::uuid ELSE reviewed_by END,
                reviewed_at = CASE WHEN $4::boolean THEN now() ELSE reviewed_at END,
                updated_at = now()
          WHERE id = $1 AND status = ANY($2::text[])
          RETURNING id)
       SELECT id FROM moved`,
      [id, [...from], to.status, reviewed, to.note ?? null, to.reviewedBy ?? null],
    )) as { id: string }[];
    return rows.length === 1;
  }

  /*
   * ------------------------------------------------------------------ sweep
   */

  /**
   * Live products whose type **requires** a kind that has an approved permit
   * at its level which lapsed before `today`, and no approved one still valid.
   * The service re-asks `permitBlocks` for each; this only narrows the set.
   */
  async expiryCandidates(
    today: string,
    businessKinds: readonly PermitKind[],
    limit: number,
    manager?: EntityManager,
  ): Promise<ExpiryCandidate[]> {
    const rows = (await this.manager(manager).query(
      `SELECT DISTINCT p.id, p.business_id
         FROM products p
         JOIN product_type_permits tp
           ON tp.product_type_id = p.product_type_id AND tp.required
        WHERE p.status = 'active'
          AND CASE WHEN tp.permit_kind = ANY($2::text[])
                THEN EXISTS (SELECT 1 FROM business_permits bp
                              WHERE bp.business_id = p.business_id
                                AND bp.permit_kind = tp.permit_kind
                                AND bp.status = 'approved' AND bp.expires_on < $1::date)
                 AND NOT EXISTS (SELECT 1 FROM business_permits bp
                                  WHERE bp.business_id = p.business_id
                                    AND bp.permit_kind = tp.permit_kind
                                    AND bp.status = 'approved' AND bp.expires_on >= $1::date)
                ELSE EXISTS (SELECT 1 FROM product_permits pp
                              WHERE pp.product_id = p.id
                                AND pp.permit_kind = tp.permit_kind
                                AND pp.status = 'approved' AND pp.expires_on < $1::date)
                 AND NOT EXISTS (SELECT 1 FROM product_permits pp
                                  WHERE pp.product_id = p.id
                                    AND pp.permit_kind = tp.permit_kind
                                    AND pp.status = 'approved' AND pp.expires_on >= $1::date)
              END
        ORDER BY p.id
        LIMIT $3`,
      [today, [...businessKinds], limit],
    )) as { id: string; business_id: string }[];
    return rows.map((row) => ({ productId: row.id, businessId: row.business_id }));
  }

  /** Approved permits, either level, that expire exactly on `day`. */
  async expiringOn(day: string, manager?: EntityManager): Promise<StoredPermit[]> {
    const [business, product] = await Promise.all([
      this.manager(manager).query(
        `${selectFrom('business')} WHERE x.status = 'approved' AND x.expires_on = $1::date`,
        [day],
      ) as Promise<PermitRow[]>,
      this.manager(manager).query(
        `${selectFrom('product')} WHERE x.status = 'approved' AND x.expires_on = $1::date`,
        [day],
      ) as Promise<PermitRow[]>,
    ]);
    return [
      ...business.map((row) => toPermit('business', row)),
      ...product.map((row) => toPermit('product', row)),
    ];
  }

  /** Live products of a business whose type lists `kind` as required. */
  async liveProductsRequiring(
    businessId: string,
    kind: PermitKind,
    manager?: EntityManager,
  ): Promise<string[]> {
    const rows = (await this.manager(manager).query(
      `SELECT p.id FROM products p
         JOIN product_type_permits tp
           ON tp.product_type_id = p.product_type_id AND tp.required AND tp.permit_kind = $2
        WHERE p.business_id = $1 AND p.status = 'active'
        ORDER BY p.id`,
      [businessId, kind],
    )) as { id: string }[];
    return rows.map((row) => row.id);
  }

  /** Names of products, by id, for a notice. */
  async productNames(
    ids: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = (await this.manager(manager).query(
      `SELECT id, name FROM products WHERE id = ANY($1::uuid[])`,
      [[...ids]],
    )) as { id: string; name: string }[];
    return new Map(rows.map((row) => [row.id, row.name]));
  }
}
