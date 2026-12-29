/**
 * Every query over the enterprise organization tables (P101a · `ADS-3`; ADR-141).
 *
 * The business module owns them beside `businesses`, so this store is the one
 * place their SQL lives. A state move is **conditional on the status it
 * expects**, wrapped in a CTE so the count is the rows moved (P50).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  REACHING_ORGANIZATION_STATUSES,
  type OrganizationImportProblem,
  type OrganizationImportResult,
  type OrganizationImportRow,
  type OrganizationLocationStatus,
  type OrganizationStatus,
} from '@jeiger/contracts';
import { DataSource, In, type EntityManager } from 'typeorm';

import {
  OrganizationImportRecordRow,
  OrganizationLocationGroupRow,
  OrganizationLocationRow,
  OrganizationRow,
} from './organization.entity.js';

export type NewOrganization = Pick<
  OrganizationRow,
  'name' | 'description' | 'ownerUserId' | 'createdBy'
>;

export interface OrganizationListPage {
  readonly rows: readonly OrganizationRow[];
  readonly nextCursor: string | null;
}

/** A location the import engine resolved, keyed by the reference the file used. */
export interface ResolvedLocation {
  readonly businessId: string;
  readonly storeCode: string | null;
}

@Injectable()
export class OrganizationStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* -------------------------------------------------------- organizations */

  async findById(id: string, manager?: EntityManager): Promise<OrganizationRow | undefined> {
    return (
      (await this.manager(manager).getRepository(OrganizationRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async findMany(ids: readonly string[]): Promise<OrganizationRow[]> {
    if (ids.length === 0) return [];
    return this.dataSource.manager
      .getRepository(OrganizationRow)
      .find({ where: { id: In([...ids]) }, order: { name: 'ASC' } });
  }

  /** The row, locked for the rest of `manager`'s transaction. The parent lock every write takes. */
  async lock(id: string, manager: EntityManager): Promise<OrganizationRow | undefined> {
    return (
      (await manager
        .getRepository(OrganizationRow)
        .createQueryBuilder('organization')
        .setLock('pessimistic_write')
        .where('organization.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  async insert(row: NewOrganization, manager: EntityManager): Promise<OrganizationRow> {
    const repository = manager.getRepository(OrganizationRow);
    return repository.save(repository.create({ ...row, status: 'active' }));
  }

  async update(
    id: string,
    patch: Partial<OrganizationRow>,
    manager: EntityManager,
  ): Promise<OrganizationRow> {
    const repository = manager.getRepository(OrganizationRow);
    await repository.update({ id }, patch);
    return repository.findOneOrFail({ where: { id } });
  }

  /** The admin list: newest first, keyset on `(created_at, id)`, optionally one status. */
  async list(
    status: OrganizationStatus | undefined,
    cursor: { readonly createdAt: Date; readonly id: string } | null,
    limit: number,
  ): Promise<OrganizationListPage> {
    const rows = await this.dataSource.manager
      .getRepository(OrganizationRow)
      .createQueryBuilder('organization')
      .where(status === undefined ? '1=1' : 'organization.status = :status', { status })
      .andWhere(
        cursor === null
          ? '1=1'
          : '(organization.created_at, organization.id) < (:createdAt::timestamptz, :id::uuid)',
        cursor === null ? {} : { createdAt: cursor.createdAt.toISOString(), id: cursor.id },
      )
      .orderBy('organization.created_at', 'DESC')
      .addOrderBy('organization.id', 'DESC')
      .take(limit + 1)
      .getMany();
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      rows: page,
      nextCursor:
        rows.length > limit && last !== undefined
          ? `${last.createdAt.toISOString()}|${last.id}`
          : null,
    };
  }

  /** Active locations per organization. */
  async activeLocationCounts(ids: readonly string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await this.dataSource.query<{ organization_id: string; count: string }[]>(
      `SELECT organization_id, count(*)::text AS count
         FROM organization_locations
        WHERE organization_id = ANY($1::uuid[]) AND status = 'active'
        GROUP BY organization_id`,
      [[...ids]],
    );
    return new Map(rows.map((row) => [row.organization_id, Number(row.count)]));
  }

  /**
   * ADR-141 §1: the subjects above a listing whose business-ladder grants reach
   * it — its organization and the location groups holding it — while the
   * listing is an **active** location and the organization is **active**.
   */
  async reachingParentsOf(businessId: string): Promise<string[]> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT l.organization_id AS id
         FROM organization_locations l
         JOIN business_organizations o ON o.id = l.organization_id
        WHERE l.business_id = $1 AND l.status = 'active' AND o.status = ANY($2::text[])
       UNION
       SELECT m.group_id AS id
         FROM organization_location_group_members m
         JOIN organization_location_groups g ON g.id = m.group_id
         JOIN organization_locations l
           ON l.organization_id = g.organization_id
          AND l.business_id = m.business_id
          AND l.status = 'active'
         JOIN business_organizations o ON o.id = g.organization_id
        WHERE m.business_id = $1 AND o.status = ANY($2::text[])`,
      [businessId, [...REACHING_ORGANIZATION_STATUSES]],
    );
    return rows.map((row) => row.id);
  }

  /**
   * P101b: the active organization this listing is an active location of now
   * — the condition `reachingParentsOf` uses, without the groups.
   */
  async activeOrganizationOfBusiness(businessId: string): Promise<string | null> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT l.organization_id AS id
         FROM organization_locations l
         JOIN business_organizations o ON o.id = l.organization_id
        WHERE l.business_id = $1 AND l.status = 'active' AND o.status = ANY($2::text[])
        LIMIT 1`,
      [businessId, [...REACHING_ORGANIZATION_STATUSES]],
    );
    return rows[0]?.id ?? null;
  }

  /**
   * P101b: businessId → organizationId for every location row overlapping
   * `[from, until)` — it began before the span ended and had not ended before
   * it began; the latest when a listing moved inside the span. The
   * `networksOfGroupsDuring` rule.
   */
  async organizationsOfBusinessesDuring(from: Date, until: Date): Promise<Map<string, string>> {
    const rows = await this.dataSource.query<{ business_id: string; organization_id: string }[]>(
      `SELECT DISTINCT ON (business_id) business_id, organization_id
         FROM organization_locations
        WHERE joined_at < $2 AND (ended_at IS NULL OR ended_at > $1)
        ORDER BY business_id, joined_at DESC`,
      [from, until],
    );
    return new Map(rows.map((row) => [row.business_id, row.organization_id]));
  }

  /**
   * TASK-337 · (business, UTC day) for every day of `[from, until)` on which the
   * listing counted as this organization's location: the same pick as
   * `organizationsOfBusinessesDuring`, asked of each day. Days are stepped by 24
   * hours and named in UTC, whatever the session's time zone.
   */
  async locationDaysOf(
    organizationId: string,
    from: Date,
    until: Date,
  ): Promise<{ businessId: string; day: string }[]> {
    return this.dataSource.query(
      `SELECT pick.business_id AS "businessId",
              to_char(d.day AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
         FROM generate_series($2::timestamptz, $3::timestamptz - interval '1 second',
                              interval '24 hours') AS d(day)
        CROSS JOIN LATERAL (
          SELECT DISTINCT ON (business_id) business_id, organization_id
            FROM organization_locations
           WHERE joined_at < d.day + interval '24 hours'
             AND (ended_at IS NULL OR ended_at > d.day)
           ORDER BY business_id, joined_at DESC
        ) pick
        WHERE pick.organization_id = $1
        ORDER BY 1, 2`,
      [organizationId, from, until],
    );
  }

  /** TASK-337 · group → its member listings. */
  async groupMembersOf(organizationId: string): Promise<{ groupId: string; businessId: string }[]> {
    return this.dataSource.query(
      `SELECT m.group_id AS "groupId", m.business_id AS "businessId"
         FROM organization_location_group_members m
         JOIN organization_location_groups g ON g.id = m.group_id
        WHERE g.organization_id = $1
        ORDER BY 1, 2`,
      [organizationId],
    );
  }

  /**
   * The organizations behind a set of grant scopes: an id that is an
   * organization, or a location group of one. For `GET /me/organizations`.
   */
  async organizationsOfScopes(
    scopeIds: readonly string[],
  ): Promise<{ organizationId: string; groupId: string | null }[]> {
    if (scopeIds.length === 0) return [];
    return this.dataSource.query<{ organizationId: string; groupId: string | null }[]>(
      `SELECT id AS "organizationId", NULL::uuid AS "groupId"
         FROM business_organizations WHERE id = ANY($1::uuid[])
       UNION ALL
       SELECT organization_id AS "organizationId", id AS "groupId"
         FROM organization_location_groups WHERE id = ANY($1::uuid[])`,
      [[...scopeIds]],
    );
  }

  /* ------------------------------------------------------------ locations */

  async location(
    id: string,
    manager?: EntityManager,
  ): Promise<OrganizationLocationRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(OrganizationLocationRow)
        .findOne({ where: { id } })) ?? undefined
    );
  }

  async activeLocationOf(
    businessId: string,
    manager?: EntityManager,
  ): Promise<OrganizationLocationRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(OrganizationLocationRow)
        .findOne({ where: { businessId, status: 'active' } })) ?? undefined
    );
  }

  async locationsOf(
    organizationId: string,
    activeOnly: boolean,
    manager?: EntityManager,
  ): Promise<OrganizationLocationRow[]> {
    return this.manager(manager)
      .getRepository(OrganizationLocationRow)
      .find({
        where: activeOnly ? { organizationId, status: 'active' } : { organizationId },
        order: { joinedAt: 'ASC', id: 'ASC' },
      });
  }

  async storeCodeTaken(
    organizationId: string,
    storeCode: string,
    exceptId: string | null,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `SELECT id FROM organization_locations
        WHERE organization_id = $1 AND status = 'active' AND lower(store_code) = lower($2)
          AND ($3::uuid IS NULL OR id <> $3)
        LIMIT 1`,
      [organizationId, storeCode, exceptId],
    );
    return rows.length > 0;
  }

  async insertLocation(
    row: Pick<OrganizationLocationRow, 'organizationId' | 'businessId' | 'storeCode' | 'addedBy'>,
    manager: EntityManager,
  ): Promise<OrganizationLocationRow> {
    const repository = manager.getRepository(OrganizationLocationRow);
    return repository.save(repository.create({ ...row, status: 'active' }));
  }

  async setStoreCode(id: string, storeCode: string | null, manager: EntityManager): Promise<void> {
    await manager.getRepository(OrganizationLocationRow).update({ id }, { storeCode });
  }

  /** Ends an active location. Conditional on `active`; answers whether it moved. */
  async endLocation(
    id: string,
    status: Exclude<OrganizationLocationStatus, 'active'>,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE organization_locations SET status = $2, ended_at = now()
          WHERE id = $1 AND status = 'active'
         RETURNING id)
       SELECT id FROM moved`,
      [id, status],
    );
    return rows.length > 0;
  }

  /** A closing organization lets every location go. */
  async endAllLocations(organizationId: string, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE organization_locations SET status = 'removed', ended_at = now()
          WHERE organization_id = $1 AND status = 'active'
         RETURNING id)
       SELECT id FROM moved`,
      [organizationId],
    );
    return rows.length;
  }

  /**
   * The import engine's lookup: each reference — a store code (case-blind) or
   * a business id — that names an **active** location of this organization.
   */
  async resolveLocations(
    organizationId: string,
    references: readonly string[],
  ): Promise<Map<string, ResolvedLocation>> {
    if (references.length === 0) return new Map();
    const rows = await this.dataSource.query<{ business_id: string; store_code: string | null }[]>(
      `SELECT business_id, store_code FROM organization_locations
        WHERE organization_id = $1 AND status = 'active'`,
      [organizationId],
    );
    const byCode = new Map<string, ResolvedLocation>();
    const byId = new Map<string, ResolvedLocation>();
    for (const row of rows) {
      const resolved = { businessId: row.business_id, storeCode: row.store_code };
      byId.set(row.business_id.toLowerCase(), resolved);
      if (row.store_code !== null) byCode.set(row.store_code.toLowerCase(), resolved);
    }
    const answer = new Map<string, ResolvedLocation>();
    for (const reference of references) {
      const key = reference.toLowerCase();
      const found = byCode.get(key) ?? byId.get(key);
      if (found !== undefined) answer.set(reference, found);
    }
    return answer;
  }

  /* ------------------------------------------------------ location groups */

  async group(
    id: string,
    manager?: EntityManager,
  ): Promise<OrganizationLocationGroupRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(OrganizationLocationGroupRow)
        .findOne({ where: { id } })) ?? undefined
    );
  }

  async groupsOf(organizationId: string): Promise<OrganizationLocationGroupRow[]> {
    return this.dataSource.manager
      .getRepository(OrganizationLocationGroupRow)
      .find({ where: { organizationId }, order: { createdAt: 'ASC', id: 'ASC' } });
  }

  async insertGroup(
    organizationId: string,
    name: string,
    manager: EntityManager,
  ): Promise<OrganizationLocationGroupRow> {
    const repository = manager.getRepository(OrganizationLocationGroupRow);
    return repository.save(repository.create({ organizationId, name }));
  }

  async renameGroup(id: string, name: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(OrganizationLocationGroupRow).update({ id }, { name });
  }

  async deleteGroup(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(OrganizationLocationGroupRow).delete({ id });
  }

  async replaceGroupMembers(
    groupId: string,
    businessIds: readonly string[],
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(`DELETE FROM organization_location_group_members WHERE group_id = $1`, [
      groupId,
    ]);
    if (businessIds.length === 0) return;
    await manager.query(
      `INSERT INTO organization_location_group_members (group_id, business_id)
       SELECT $1, unnest($2::uuid[])`,
      [groupId, [...new Set(businessIds)]],
    );
  }

  /** Takes a listing out of every group of this organization — a location that ends leaves them. */
  async dropFromGroups(
    organizationId: string,
    businessId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `DELETE FROM organization_location_group_members m
        USING organization_location_groups g
        WHERE g.id = m.group_id AND g.organization_id = $1 AND m.business_id = $2`,
      [organizationId, businessId],
    );
  }

  /** Each group's members that are active locations now. */
  async activeMembersOfGroups(groupIds: readonly string[]): Promise<Map<string, string[]>> {
    const answer = new Map<string, string[]>(groupIds.map((id) => [id, []]));
    if (groupIds.length === 0) return answer;
    const rows = await this.dataSource.query<{ group_id: string; business_id: string }[]>(
      `SELECT m.group_id, m.business_id
         FROM organization_location_group_members m
         JOIN organization_location_groups g ON g.id = m.group_id
         JOIN organization_locations l
           ON l.organization_id = g.organization_id
          AND l.business_id = m.business_id
          AND l.status = 'active'
        WHERE m.group_id = ANY($1::uuid[])
        ORDER BY m.added_at, m.business_id`,
      [[...groupIds]],
    );
    for (const row of rows) answer.get(row.group_id)?.push(row.business_id);
    return answer;
  }

  /** Which of this organization's groups hold each listing. */
  async groupIdsOfBusinesses(
    organizationId: string,
    businessIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const answer = new Map<string, string[]>();
    if (businessIds.length === 0) return answer;
    const rows = await this.dataSource.query<{ group_id: string; business_id: string }[]>(
      `SELECT m.group_id, m.business_id
         FROM organization_location_group_members m
         JOIN organization_location_groups g ON g.id = m.group_id
        WHERE g.organization_id = $1 AND m.business_id = ANY($2::uuid[])
        ORDER BY m.group_id`,
      [organizationId, [...businessIds]],
    );
    for (const row of rows) {
      const list = answer.get(row.business_id) ?? [];
      list.push(row.group_id);
      answer.set(row.business_id, list);
    }
    return answer;
  }

  /* -------------------------------------------------------------- imports */

  async insertImport(
    row: {
      readonly organizationId: string;
      readonly rows: readonly OrganizationImportRow[];
      readonly problems: readonly OrganizationImportProblem[];
      readonly createdBy: string;
    },
    manager?: EntityManager,
  ): Promise<OrganizationImportRecordRow> {
    const repository = this.manager(manager).getRepository(OrganizationImportRecordRow);
    return repository.save(
      repository.create({
        organizationId: row.organizationId,
        rows: [...row.rows],
        problems: [...row.problems],
        createdBy: row.createdBy,
        status: 'validated',
      }),
    );
  }

  async importById(
    id: string,
    manager?: EntityManager,
  ): Promise<OrganizationImportRecordRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(OrganizationImportRecordRow)
        .findOne({ where: { id } })) ?? undefined
    );
  }

  async lockImport(
    id: string,
    manager: EntityManager,
  ): Promise<OrganizationImportRecordRow | undefined> {
    return (
      (await manager
        .getRepository(OrganizationImportRecordRow)
        .createQueryBuilder('import')
        .setLock('pessimistic_write')
        .where('import.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  async importsOf(organizationId: string, limit: number): Promise<OrganizationImportRecordRow[]> {
    return this.dataSource.manager.getRepository(OrganizationImportRecordRow).find({
      where: { organizationId },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: limit,
    });
  }

  async markImportApplied(
    id: string,
    results: readonly OrganizationImportResult[],
    appliedBy: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE organization_imports
          SET status = 'applied', results_json = $2::jsonb, applied_by = $3, applied_at = now()
        WHERE id = $1 AND status = 'validated'`,
      [id, JSON.stringify(results), appliedBy],
    );
  }

  /** Conditional on `validated`; answers whether it moved. */
  async markImportDiscarded(id: string, manager: EntityManager): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE organization_imports SET status = 'discarded'
          WHERE id = $1 AND status = 'validated'
         RETURNING id)
       SELECT id FROM moved`,
      [id],
    );
    return rows.length > 0;
  }

  /* ---------------------------------------------------------- data rights */

  async foundedBy(userId: string, manager?: EntityManager): Promise<OrganizationRow[]> {
    return this.manager(manager)
      .getRepository(OrganizationRow)
      .find({ where: { ownerUserId: userId }, order: { createdAt: 'ASC' } });
  }

  /** Nulls the account wherever these tables name it; the rows stay. */
  async forget(userId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE business_organizations
          SET owner_user_id = CASE WHEN owner_user_id = $1 THEN NULL ELSE owner_user_id END,
              created_by = CASE WHEN created_by = $1 THEN NULL ELSE created_by END,
              decided_by = CASE WHEN decided_by = $1 THEN NULL ELSE decided_by END
        WHERE $1 IN (owner_user_id, created_by, decided_by)`,
      [userId],
    );
    await manager.query(`UPDATE organization_locations SET added_by = NULL WHERE added_by = $1`, [
      userId,
    ]);
    await manager.query(
      `UPDATE organization_imports
          SET created_by = CASE WHEN created_by = $1 THEN NULL ELSE created_by END,
              applied_by = CASE WHEN applied_by = $1 THEN NULL ELSE applied_by END
        WHERE $1 IN (created_by, applied_by)`,
      [userId],
    );
  }
}
