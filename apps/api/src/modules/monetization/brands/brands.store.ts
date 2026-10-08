/**
 * Every read and write of `brands` and `brand_domains` (TASK-107a · `MON-4`).
 * Nothing outside `brands/` calls it.
 *
 * Parameterised SQL, the affiliates store's reasoning: small rows, and the
 * writes that matter are single statements whose guards are the rules. Every
 * `UPDATE … RETURNING` goes through a CTE, because `manager.query` answers
 * `[rows, affected]` for a bare one.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { BrandDomainState, BrandState } from '@jeiger/contracts';

import type { BrandDomainRow, BrandRow } from './brands.types.js';

type Raw = Record<string, unknown>;

const BRAND_COLUMNS = `id, slug, name, state, state_reason, operator_partner_id, default_country,
  created_at, updated_at`;
const DOMAIN_COLUMNS = `id, brand_id, hostname, state, token, verified_at, created_at`;

function date(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function textOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function toBrand(raw: Raw): BrandRow {
  return {
    id: String(raw['id']),
    slug: String(raw['slug']),
    name: String(raw['name']),
    state: String(raw['state']) as BrandState,
    stateReason: textOrNull(raw['state_reason']),
    operatorPartnerId: String(raw['operator_partner_id']),
    defaultCountry: String(raw['default_country']),
    createdAt: date(raw['created_at']),
    updatedAt: date(raw['updated_at']),
  };
}

function toDomain(raw: Raw): BrandDomainRow {
  return {
    id: String(raw['id']),
    brandId: String(raw['brand_id']),
    hostname: String(raw['hostname']),
    state: String(raw['state']) as BrandDomainState,
    token: String(raw['token']),
    verifiedAt: raw['verified_at'] === null ? null : date(raw['verified_at']),
    createdAt: date(raw['created_at']),
  };
}

/** What the request directory is built from: active brands and their verified names. */
export interface DirectoryRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly operatorPartnerId: string;
  readonly hostname: string | null;
}

@Injectable()
export class BrandsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private q(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* ------------------------------------------------------------------ brands */

  async brand(id: string, manager?: EntityManager, lock = false): Promise<BrandRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${BRAND_COLUMNS} FROM brands WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toBrand(rows[0]);
  }

  async brands(filter: {
    readonly state: BrandState | null;
    readonly operatorPartnerId: string | null;
    readonly after: string | null;
    readonly limit: number;
  }): Promise<BrandRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${BRAND_COLUMNS} FROM brands
        WHERE ($1::text IS NULL OR state = $1)
          AND ($2::uuid IS NULL OR operator_partner_id = $2)
          AND ($3::uuid IS NULL
               OR (created_at, id) < (SELECT created_at, id FROM brands WHERE id = $3))
        ORDER BY created_at DESC, id DESC
        LIMIT $4`,
      [filter.state, filter.operatorPartnerId, filter.after, filter.limit],
    );
    return rows.map(toBrand);
  }

  /** `null` when the slug is taken (`brands_slug_unique`), a retired brand's included. */
  async insertBrand(
    manager: EntityManager,
    input: {
      readonly slug: string;
      readonly name: string;
      readonly operatorPartnerId: string;
      readonly defaultCountry: string;
    },
  ): Promise<BrandRow | null> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO brands (slug, name, operator_partner_id, default_country)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ON CONSTRAINT brands_slug_unique DO NOTHING
       RETURNING ${BRAND_COLUMNS}`,
      [input.slug, input.name, input.operatorPartnerId, input.defaultCountry],
    );
    return rows[0] === undefined ? null : toBrand(rows[0]);
  }

  async updateBrand(
    manager: EntityManager,
    id: string,
    input: { readonly name: string; readonly defaultCountry: string },
  ): Promise<BrandRow> {
    const rows: Raw[] = await manager.query(
      `WITH changed AS (
         UPDATE brands SET name = $2, default_country = $3, updated_at = now()
          WHERE id = $1
          RETURNING ${BRAND_COLUMNS}
       )
       SELECT * FROM changed`,
      [id, input.name, input.defaultCountry],
    );
    return toBrand(rows[0] as Raw);
  }

  async setBrandState(
    manager: EntityManager,
    id: string,
    state: BrandState,
    reason: string | null,
  ): Promise<BrandRow> {
    const rows: Raw[] = await manager.query(
      `WITH changed AS (
         UPDATE brands SET state = $2, state_reason = $3, updated_at = now()
          WHERE id = $1
          RETURNING ${BRAND_COLUMNS}
       )
       SELECT * FROM changed`,
      [id, state, reason],
    );
    return toBrand(rows[0] as Raw);
  }

  /* ----------------------------------------------------------------- domains */

  async domain(id: string, manager?: EntityManager, lock = false): Promise<BrandDomainRow | null> {
    const rows: Raw[] = await this.q(manager).query(
      `SELECT ${DOMAIN_COLUMNS} FROM brand_domains WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] === undefined ? null : toDomain(rows[0]);
  }

  async domainsOf(brandId: string): Promise<BrandDomainRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${DOMAIN_COLUMNS} FROM brand_domains WHERE brand_id = $1 ORDER BY hostname`,
      [brandId],
    );
    return rows.map(toDomain);
  }

  /** `null` when the hostname is any brand's already (`brand_domains_hostname_unique`). */
  async insertDomain(
    manager: EntityManager,
    input: { readonly brandId: string; readonly hostname: string; readonly token: string },
  ): Promise<BrandDomainRow | null> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO brand_domains (brand_id, hostname, token)
       VALUES ($1, $2, $3)
       ON CONFLICT ON CONSTRAINT brand_domains_hostname_unique DO NOTHING
       RETURNING ${DOMAIN_COLUMNS}`,
      [input.brandId, input.hostname, input.token],
    );
    return rows[0] === undefined ? null : toDomain(rows[0]);
  }

  async markVerified(manager: EntityManager, id: string, at: Date): Promise<BrandDomainRow> {
    const rows: Raw[] = await manager.query(
      `WITH changed AS (
         UPDATE brand_domains SET state = 'verified', verified_at = $2
          WHERE id = $1
          RETURNING ${DOMAIN_COLUMNS}
       )
       SELECT * FROM changed`,
      [id, at],
    );
    return toDomain(rows[0] as Raw);
  }

  async deleteDomain(manager: EntityManager, id: string): Promise<void> {
    await manager.query(`DELETE FROM brand_domains WHERE id = $1`, [id]);
  }

  /* --------------------------------------------------------------- directory */

  /**
   * Every active brand, once per verified hostname it has (and once with a
   * `null` hostname when it has none — a brand reached only by its header).
   */
  async directory(): Promise<DirectoryRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT b.id, b.slug, b.name, b.operator_partner_id, d.hostname
         FROM brands b
         LEFT JOIN brand_domains d ON d.brand_id = b.id AND d.state = 'verified'
        WHERE b.state = 'active'
        ORDER BY b.slug, d.hostname`,
    );
    return rows.map((raw) => ({
      id: String(raw['id']),
      slug: String(raw['slug']),
      name: String(raw['name']),
      operatorPartnerId: String(raw['operator_partner_id']),
      hostname: textOrNull(raw['hostname']),
    }));
  }
}
