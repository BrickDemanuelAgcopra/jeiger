/**
 * An in-memory `OrganizationStore` (P101a · `ADS-3`). Every method the services
 * and the scope-parent contributor call, with the same rules the SQL states:
 * a parent reaches only while the organization is active and the listing an
 * active location; group members count only while they are active locations.
 */

import {
  REACHING_ORGANIZATION_STATUSES,
  type OrganizationImportProblem,
  type OrganizationImportResult,
  type OrganizationImportRow,
  type OrganizationLocationStatus,
} from '@jeiger/contracts';

import type {
  OrganizationImportRecordRow,
  OrganizationLocationGroupRow,
  OrganizationLocationRow,
  OrganizationRow,
} from '../../../../src/modules/business/organizations/organization.entity.js';
import type {
  NewOrganization,
  ResolvedLocation,
} from '../../../../src/modules/business/organizations/organization.store.js';

let sequence = 0;
const nextId = (prefix: string): string =>
  `${prefix}-0000-4000-8000-${String((sequence += 1)).padStart(12, '0')}`;

export function organizationRow(overrides: Partial<OrganizationRow> = {}): OrganizationRow {
  return {
    id: nextId('0a0a0a0a'),
    name: 'Brand',
    description: null,
    status: 'active',
    ownerUserId: null,
    createdBy: null,
    decidedBy: null,
    decidedAt: null,
    decisionNote: null,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-01T00:00:00.000Z'),
    ...overrides,
  };
}

export class FakeOrganizationStore {
  readonly organizations = new Map<string, OrganizationRow>();
  readonly locations: OrganizationLocationRow[] = [];
  readonly groups = new Map<string, OrganizationLocationGroupRow>();
  readonly members: { groupId: string; businessId: string }[] = [];
  readonly imports = new Map<string, OrganizationImportRecordRow>();

  seedOrganization(row: OrganizationRow): OrganizationRow {
    this.organizations.set(row.id, row);
    return row;
  }

  seedLocation(
    organizationId: string,
    businessId: string,
    storeCode: string | null = null,
  ): OrganizationLocationRow {
    const row: OrganizationLocationRow = {
      id: nextId('0c0c0c0c'),
      organizationId,
      businessId,
      storeCode,
      status: 'active',
      addedBy: null,
      joinedAt: new Date('2026-10-01T00:00:00.000Z'),
      endedAt: null,
    };
    this.locations.push(row);
    return row;
  }

  seedGroup(
    organizationId: string,
    businessIds: readonly string[],
    id = nextId('0d0d0d0d'),
  ): OrganizationLocationGroupRow {
    const row: OrganizationLocationGroupRow = {
      id,
      organizationId,
      name: 'Group',
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
      updatedAt: new Date('2026-10-01T00:00:00.000Z'),
    };
    this.groups.set(id, row);
    for (const businessId of businessIds) this.members.push({ groupId: id, businessId });
    return row;
  }

  /* organizations */
  async findById(id: string): Promise<OrganizationRow | undefined> {
    return this.organizations.get(id);
  }
  async findMany(ids: readonly string[]): Promise<OrganizationRow[]> {
    return ids.flatMap((id) => this.organizations.get(id) ?? []);
  }
  async lock(id: string): Promise<OrganizationRow | undefined> {
    return this.organizations.get(id);
  }
  async insert(row: NewOrganization): Promise<OrganizationRow> {
    return this.seedOrganization(organizationRow({ ...row, status: 'active' }));
  }
  async update(id: string, patch: Partial<OrganizationRow>): Promise<OrganizationRow> {
    const row = { ...(this.organizations.get(id) as OrganizationRow), ...patch };
    this.organizations.set(id, row);
    return row;
  }
  async activeLocationCounts(ids: readonly string[]): Promise<Map<string, number>> {
    return new Map(
      ids.map((id) => [
        id,
        this.locations.filter((l) => l.organizationId === id && l.status === 'active').length,
      ]),
    );
  }
  async reachingParentsOf(businessId: string): Promise<string[]> {
    const reaching = (organizationId: string): boolean =>
      REACHING_ORGANIZATION_STATUSES.includes(
        this.organizations.get(organizationId)?.status ?? 'closed',
      );
    const active = this.locations.filter(
      (l) => l.businessId === businessId && l.status === 'active',
    );
    const parents = active.filter((l) => reaching(l.organizationId)).map((l) => l.organizationId);
    for (const member of this.members.filter((m) => m.businessId === businessId)) {
      const group = this.groups.get(member.groupId);
      if (group === undefined || !reaching(group.organizationId)) continue;
      if (active.some((l) => l.organizationId === group.organizationId)) parents.push(group.id);
    }
    return [...new Set(parents)];
  }
  /** P101b: the active organization a listing is an active location of. */
  async activeOrganizationOfBusiness(businessId: string): Promise<string | null> {
    const location = this.locations.find(
      (l) =>
        l.businessId === businessId &&
        l.status === 'active' &&
        REACHING_ORGANIZATION_STATUSES.includes(
          this.organizations.get(l.organizationId)?.status ?? 'closed',
        ),
    );
    return location?.organizationId ?? null;
  }
  async organizationsOfScopes(
    scopeIds: readonly string[],
  ): Promise<{ organizationId: string; groupId: string | null }[]> {
    return [
      ...scopeIds
        .filter((id) => this.organizations.has(id))
        .map((id) => ({ organizationId: id, groupId: null })),
      ...scopeIds.flatMap((id) => {
        const group = this.groups.get(id);
        return group === undefined ? [] : [{ organizationId: group.organizationId, groupId: id }];
      }),
    ];
  }

  /* locations */
  async location(id: string): Promise<OrganizationLocationRow | undefined> {
    return this.locations.find((l) => l.id === id);
  }
  async activeLocationOf(businessId: string): Promise<OrganizationLocationRow | undefined> {
    return this.locations.find((l) => l.businessId === businessId && l.status === 'active');
  }
  async locationsOf(
    organizationId: string,
    activeOnly: boolean,
  ): Promise<OrganizationLocationRow[]> {
    return this.locations.filter(
      (l) => l.organizationId === organizationId && (!activeOnly || l.status === 'active'),
    );
  }
  async storeCodeTaken(
    organizationId: string,
    storeCode: string,
    exceptId: string | null,
  ): Promise<boolean> {
    return this.locations.some(
      (l) =>
        l.organizationId === organizationId &&
        l.status === 'active' &&
        l.storeCode?.toLowerCase() === storeCode.toLowerCase() &&
        l.id !== exceptId,
    );
  }
  async insertLocation(
    row: Pick<OrganizationLocationRow, 'organizationId' | 'businessId' | 'storeCode' | 'addedBy'>,
  ): Promise<OrganizationLocationRow> {
    const inserted = this.seedLocation(row.organizationId, row.businessId, row.storeCode);
    inserted.addedBy = row.addedBy;
    return inserted;
  }
  async setStoreCode(id: string, storeCode: string | null): Promise<void> {
    const row = this.locations.find((l) => l.id === id);
    if (row !== undefined) row.storeCode = storeCode;
  }
  async endLocation(
    id: string,
    status: Exclude<OrganizationLocationStatus, 'active'>,
  ): Promise<boolean> {
    const row = this.locations.find((l) => l.id === id && l.status === 'active');
    if (row === undefined) return false;
    row.status = status;
    row.endedAt = new Date();
    return true;
  }
  async endAllLocations(organizationId: string): Promise<number> {
    let count = 0;
    for (const row of this.locations) {
      if (row.organizationId === organizationId && row.status === 'active') {
        row.status = 'removed';
        row.endedAt = new Date();
        count += 1;
      }
    }
    return count;
  }
  async resolveLocations(
    organizationId: string,
    references: readonly string[],
  ): Promise<Map<string, ResolvedLocation>> {
    const active = this.locations.filter(
      (l) => l.organizationId === organizationId && l.status === 'active',
    );
    const answer = new Map<string, ResolvedLocation>();
    for (const reference of references) {
      const key = reference.toLowerCase();
      const found =
        active.find((l) => l.storeCode?.toLowerCase() === key) ??
        active.find((l) => l.businessId.toLowerCase() === key);
      if (found !== undefined)
        answer.set(reference, { businessId: found.businessId, storeCode: found.storeCode });
    }
    return answer;
  }

  /* groups */
  async group(id: string): Promise<OrganizationLocationGroupRow | undefined> {
    return this.groups.get(id);
  }
  async groupsOf(organizationId: string): Promise<OrganizationLocationGroupRow[]> {
    return [...this.groups.values()].filter((g) => g.organizationId === organizationId);
  }
  async insertGroup(organizationId: string, name: string): Promise<OrganizationLocationGroupRow> {
    const row = this.seedGroup(organizationId, []);
    row.name = name;
    return row;
  }
  async renameGroup(id: string, name: string): Promise<void> {
    const row = this.groups.get(id);
    if (row !== undefined) row.name = name;
  }
  async deleteGroup(id: string): Promise<void> {
    this.groups.delete(id);
    for (let index = this.members.length - 1; index >= 0; index -= 1) {
      if (this.members[index]?.groupId === id) this.members.splice(index, 1);
    }
  }
  async replaceGroupMembers(groupId: string, businessIds: readonly string[]): Promise<void> {
    for (let index = this.members.length - 1; index >= 0; index -= 1) {
      if (this.members[index]?.groupId === groupId) this.members.splice(index, 1);
    }
    for (const businessId of new Set(businessIds)) this.members.push({ groupId, businessId });
  }
  async dropFromGroups(organizationId: string, businessId: string): Promise<void> {
    for (let index = this.members.length - 1; index >= 0; index -= 1) {
      const member = this.members[index];
      if (
        member?.businessId === businessId &&
        this.groups.get(member.groupId)?.organizationId === organizationId
      ) {
        this.members.splice(index, 1);
      }
    }
  }
  async activeMembersOfGroups(groupIds: readonly string[]): Promise<Map<string, string[]>> {
    return new Map(
      groupIds.map((groupId) => {
        const organizationId = this.groups.get(groupId)?.organizationId;
        return [
          groupId,
          this.members
            .filter((m) => m.groupId === groupId)
            .map((m) => m.businessId)
            .filter((businessId) =>
              this.locations.some(
                (l) =>
                  l.organizationId === organizationId &&
                  l.businessId === businessId &&
                  l.status === 'active',
              ),
            ),
        ];
      }),
    );
  }
  async groupIdsOfBusinesses(
    organizationId: string,
    businessIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const answer = new Map<string, string[]>();
    for (const member of this.members) {
      if (!businessIds.includes(member.businessId)) continue;
      if (this.groups.get(member.groupId)?.organizationId !== organizationId) continue;
      answer.set(member.businessId, [...(answer.get(member.businessId) ?? []), member.groupId]);
    }
    return answer;
  }

  /* imports */
  async insertImport(row: {
    organizationId: string;
    rows: readonly OrganizationImportRow[];
    problems: readonly OrganizationImportProblem[];
    createdBy: string;
  }): Promise<OrganizationImportRecordRow> {
    const record: OrganizationImportRecordRow = {
      id: nextId('0e0e0e0e'),
      organizationId: row.organizationId,
      status: 'validated',
      rows: [...row.rows],
      problems: [...row.problems],
      results: null,
      createdBy: row.createdBy,
      appliedBy: null,
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
      appliedAt: null,
    };
    this.imports.set(record.id, record);
    return record;
  }
  async importById(id: string): Promise<OrganizationImportRecordRow | undefined> {
    return this.imports.get(id);
  }
  async lockImport(id: string): Promise<OrganizationImportRecordRow | undefined> {
    return this.imports.get(id);
  }
  async importsOf(organizationId: string): Promise<OrganizationImportRecordRow[]> {
    return [...this.imports.values()].filter((r) => r.organizationId === organizationId);
  }
  async markImportApplied(
    id: string,
    results: readonly OrganizationImportResult[],
    appliedBy: string,
  ): Promise<void> {
    const record = this.imports.get(id);
    if (record?.status !== 'validated') return;
    record.status = 'applied';
    record.results = [...results];
    record.appliedBy = appliedBy;
    record.appliedAt = new Date();
  }
  async markImportDiscarded(id: string): Promise<boolean> {
    const record = this.imports.get(id);
    if (record?.status !== 'validated') return false;
    record.status = 'discarded';
    return true;
  }
}
