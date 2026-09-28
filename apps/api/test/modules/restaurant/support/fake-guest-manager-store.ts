/**
 * An in-memory `GuestManagerStore` (P97a · `RST-2`) for the restaurant harness.
 *
 * It keeps what the real store's SQL guarantees and a service relies on: a
 * table's open seating is the one whose `cleared_at` is null, `lockTables`
 * answers only this business's rows in id order, a live name is unique per
 * scope (thrown as PostgreSQL's `23505` with the index name), one open seating
 * per table, and an assignment link is kept once. Every lock is recorded in
 * the harness's shared `locks` list so a test can read the order.
 */

import { randomUUID } from 'node:crypto';

import type {
  FloorPlanWrite,
  OpenSeating,
  RestaurantTableWrite,
  TableAssignmentSubject,
  TableSectionWrite,
  TableStatus,
} from '@jeiger/contracts';

import type {
  FloorPlanRow,
  NewSeating,
  RestaurantTableRow,
  TableAssignmentRow,
  TableSeatingRow,
  TableSectionRow,
} from '../../../../src/modules/restaurant/guest-manager/guest-manager.store.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function uniqueViolation(constraint: string): Error {
  return Object.assign(
    new Error(`duplicate key value violates unique constraint "${constraint}"`),
    {
      code: '23505',
      constraint,
    },
  );
}

export class FakeGuestManagerStore {
  readonly plans = new Map<string, Mutable<FloorPlanRow>>();
  readonly sections = new Map<string, Mutable<TableSectionRow>>();
  readonly tables = new Map<string, Mutable<Omit<RestaurantTableRow, 'seatingId'>>>();
  readonly seatings = new Map<string, Mutable<TableSeatingRow>>();
  readonly assignments = new Map<string, TableAssignmentRow>();

  constructor(readonly locks: string[] = []) {}

  /* ---------------------------------------------------------- floor plans */

  async listPlans(businessId: string): Promise<FloorPlanRow[]> {
    return [...this.plans.values()]
      .filter((plan) => plan.businessId === businessId)
      .toSorted(
        (a, b) =>
          Number(a.archivedAt !== null) - Number(b.archivedAt !== null) ||
          a.sortOrder - b.sortOrder ||
          a.name.localeCompare(b.name),
      );
  }

  async findPlan(businessId: string, planId: string): Promise<FloorPlanRow | null> {
    const plan = this.plans.get(planId);
    return plan?.businessId === businessId ? { ...plan } : null;
  }

  async lockPlan(businessId: string, planId: string): Promise<FloorPlanRow | null> {
    this.locks.push(`plan:${planId}`);
    return this.findPlan(businessId, planId);
  }

  async countLive(
    table: 'floor_plans' | 'table_sections' | 'restaurant_tables',
    businessId: string,
  ): Promise<number> {
    const rows =
      table === 'floor_plans'
        ? [...this.plans.values()]
        : table === 'table_sections'
          ? [...this.sections.values()]
          : [...this.tables.values()];
    return rows.filter((row) => row.businessId === businessId && row.archivedAt === null).length;
  }

  async insertPlan(businessId: string, plan: FloorPlanWrite): Promise<FloorPlanRow> {
    this.assertLiveName(businessId, plan.name, null);
    const row = {
      id: randomUUID(),
      businessId,
      name: plan.name,
      width: plan.width,
      height: plan.height,
      sortOrder: plan.sortOrder,
      archivedAt: null,
    };
    this.plans.set(row.id, row);
    return { ...row };
  }

  async updatePlan(planId: string, plan: FloorPlanWrite): Promise<FloorPlanRow> {
    const row = this.plans.get(planId) as Mutable<FloorPlanRow>;
    this.assertLiveName(row.businessId, plan.name, planId);
    Object.assign(row, {
      name: plan.name,
      width: plan.width,
      height: plan.height,
      sortOrder: plan.sortOrder,
    });
    return { ...row };
  }

  async archivePlan(planId: string, now: Date): Promise<void> {
    const row = this.plans.get(planId);
    if (row !== undefined) row.archivedAt = now;
  }

  async extentOfTables(planId: string): Promise<{ width: number; height: number }> {
    const live = [...this.tables.values()].filter(
      (table) => table.floorPlanId === planId && table.archivedAt === null,
    );
    return {
      width: Math.max(0, ...live.map((table) => table.x + table.width)),
      height: Math.max(0, ...live.map((table) => table.y + table.height)),
    };
  }

  /* ------------------------------------------------------------- sections */

  async listSections(businessId: string): Promise<TableSectionRow[]> {
    return [...this.sections.values()].filter((row) => row.businessId === businessId);
  }

  async lockSection(businessId: string, sectionId: string): Promise<TableSectionRow | null> {
    this.locks.push(`section:${sectionId}`);
    const row = this.sections.get(sectionId);
    return row?.businessId === businessId ? { ...row } : null;
  }

  async insertSection(businessId: string, section: TableSectionWrite): Promise<TableSectionRow> {
    this.assertLiveSection(businessId, section.name, null);
    const row = {
      id: randomUUID(),
      businessId,
      name: section.name,
      colour: section.colour,
      staffUserId: section.staffUserId,
      archivedAt: null,
    };
    this.sections.set(row.id, row);
    return { ...row };
  }

  async updateSection(sectionId: string, section: TableSectionWrite): Promise<TableSectionRow> {
    const row = this.sections.get(sectionId) as Mutable<TableSectionRow>;
    this.assertLiveSection(row.businessId, section.name, sectionId);
    Object.assign(row, section);
    return { ...row };
  }

  async archiveSection(sectionId: string, now: Date): Promise<void> {
    for (const table of this.tables.values()) {
      if (table.sectionId === sectionId) table.sectionId = null;
    }
    const row = this.sections.get(sectionId);
    if (row !== undefined) row.archivedAt = now;
  }

  async forgetStaff(userId: string): Promise<number> {
    let touched = 0;
    for (const section of this.sections.values()) {
      if (section.staffUserId === userId) {
        section.staffUserId = null;
        touched += 1;
      }
    }
    return touched;
  }

  /* --------------------------------------------------------------- tables */

  async listTables(businessId: string): Promise<RestaurantTableRow[]> {
    return [...this.tables.values()]
      .filter((table) => table.businessId === businessId)
      .map((table) => this.withSeating(table));
  }

  async lockTables(businessId: string, tableIds: readonly string[]): Promise<RestaurantTableRow[]> {
    const ids = [...tableIds].toSorted();
    for (const id of ids) this.locks.push(`table:${id}`);
    return ids.flatMap((id) => {
      const table = this.tables.get(id);
      return table?.businessId === businessId ? [this.withSeating(table)] : [];
    });
  }

  async liveTableIdsOfPlan(businessId: string, planId: string): Promise<string[]> {
    return [...this.tables.values()]
      .filter(
        (table) =>
          table.businessId === businessId &&
          table.floorPlanId === planId &&
          table.archivedAt === null,
      )
      .map((table) => table.id)
      .toSorted();
  }

  async insertTable(businessId: string, table: RestaurantTableWrite): Promise<RestaurantTableRow> {
    this.assertLiveLabel(table.floorPlanId, table.label, null);
    const row = {
      id: randomUUID(),
      businessId,
      ...table,
      status: 'available' as TableStatus,
      statusChangedAt: new Date(),
      archivedAt: null,
    };
    this.tables.set(row.id, row);
    return this.withSeating(row);
  }

  async updateTable(
    _businessId: string,
    tableId: string,
    table: RestaurantTableWrite,
  ): Promise<RestaurantTableRow> {
    this.assertLiveLabel(table.floorPlanId, table.label, tableId);
    const row = this.tables.get(tableId) as Mutable<RestaurantTableRow>;
    Object.assign(row, table);
    return this.withSeating(row);
  }

  async archiveTables(tableIds: readonly string[], now: Date): Promise<void> {
    for (const id of tableIds) {
      const row = this.tables.get(id);
      if (row !== undefined && row.archivedAt === null) row.archivedAt = now;
    }
  }

  async setStatus(tableIds: readonly string[], status: TableStatus, now: Date): Promise<void> {
    for (const id of tableIds) {
      const row = this.tables.get(id);
      if (row !== undefined) Object.assign(row, { status, statusChangedAt: now });
    }
  }

  /* ------------------------------------------------------------- seatings */

  async insertSeating(seating: NewSeating): Promise<TableSeatingRow> {
    for (const tableId of seating.tableIds) {
      if (this.openSeatingOf(tableId) !== null) {
        throw uniqueViolation('table_seating_tables_open_key');
      }
    }
    const row = {
      id: randomUUID(),
      businessId: seating.businessId,
      partyKind: seating.partyKind,
      reservationId: seating.reservationId,
      waitlistPartyId: seating.waitlistPartyId,
      partySize: seating.partySize,
      areaId: seating.areaId,
      courseStatus: null,
      visitNote: null,
      seatedAt: seating.seatedAt,
      expectedEndAt: seating.expectedEndAt,
      clearedAt: null,
      tableIds: [...seating.tableIds].toSorted(),
    };
    this.seatings.set(row.id, row);
    return { ...row };
  }

  async findSeating(businessId: string, seatingId: string): Promise<TableSeatingRow | null> {
    const row = this.seatings.get(seatingId);
    return row?.businessId === businessId ? { ...row } : null;
  }

  async lockSeating(businessId: string, seatingId: string): Promise<TableSeatingRow | null> {
    this.locks.push(`seating:${seatingId}`);
    return this.findSeating(businessId, seatingId);
  }

  async openSeatings(businessId: string): Promise<TableSeatingRow[]> {
    return [...this.seatings.values()]
      .filter((row) => row.businessId === businessId && row.clearedAt === null)
      .map((row) => structuredClone(row));
  }

  async openPartySeatings(businessId: string, to: Date): Promise<OpenSeating[]> {
    return [...this.seatings.values()]
      .filter(
        (row) =>
          row.businessId === businessId &&
          row.clearedAt === null &&
          row.partyKind !== 'reservation' &&
          row.seatedAt < to,
      )
      .map((row) => ({
        partyKind: row.partyKind,
        partySize: row.partySize,
        areaId: row.areaId,
        seatedAt: row.seatedAt,
        expectedEndAt: row.expectedEndAt,
      }));
  }

  async clearSeating(seatingId: string, now: Date): Promise<void> {
    const row = this.seatings.get(seatingId);
    if (row !== undefined) row.clearedAt = now;
  }

  async setCourse(seatingId: string, course: string | null): Promise<void> {
    const row = this.seatings.get(seatingId);
    if (row !== undefined) row.courseStatus = course;
  }

  async setVisitNote(seatingId: string, note: string | null): Promise<void> {
    const row = this.seatings.get(seatingId);
    if (row !== undefined) row.visitNote = note;
  }

  /* ---------------------------------------------------------- assignments */

  async assignmentsOfTables(tableIds: readonly string[]): Promise<TableAssignmentRow[]> {
    return [...this.assignments.values()].filter((row) => tableIds.includes(row.tableId));
  }

  async assignmentsOfBusiness(businessId: string): Promise<TableAssignmentRow[]> {
    return [...this.assignments.values()].filter((row) => row.businessId === businessId);
  }

  async insertAssignments(
    businessId: string,
    tableIds: readonly string[],
    subjectType: TableAssignmentSubject,
    subjectId: string,
  ): Promise<void> {
    for (const tableId of tableIds) {
      const exists = [...this.assignments.values()].some(
        (row) =>
          row.tableId === tableId && row.subjectType === subjectType && row.subjectId === subjectId,
      );
      if (exists) continue;
      const row = { id: randomUUID(), businessId, tableId, subjectType, subjectId };
      this.assignments.set(row.id, row);
    }
  }

  async deleteAssignment(businessId: string, assignmentId: string): Promise<boolean> {
    const row = this.assignments.get(assignmentId);
    if (row?.businessId !== businessId) return false;
    return this.assignments.delete(assignmentId);
  }

  async deleteAssignmentsOf(
    subjectType: TableAssignmentSubject,
    subjectId: string,
  ): Promise<number> {
    let removed = 0;
    for (const [id, row] of this.assignments) {
      if (row.subjectType === subjectType && row.subjectId === subjectId) {
        this.assignments.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  /* -------------------------------------------------------------- private */

  private openSeatingOf(tableId: string): string | null {
    for (const seating of this.seatings.values()) {
      if (seating.clearedAt === null && seating.tableIds.includes(tableId)) return seating.id;
    }
    return null;
  }

  private withSeating(table: Omit<RestaurantTableRow, 'seatingId'>): RestaurantTableRow {
    return { ...table, seatingId: this.openSeatingOf(table.id) };
  }

  private assertLiveName(businessId: string, name: string, except: string | null): void {
    const clash = [...this.plans.values()].some(
      (plan) =>
        plan.businessId === businessId &&
        plan.archivedAt === null &&
        plan.id !== except &&
        plan.name.toLowerCase() === name.toLowerCase(),
    );
    if (clash) throw uniqueViolation('floor_plans_live_name_key');
  }

  private assertLiveSection(businessId: string, name: string, except: string | null): void {
    const clash = [...this.sections.values()].some(
      (section) =>
        section.businessId === businessId &&
        section.archivedAt === null &&
        section.id !== except &&
        section.name.toLowerCase() === name.toLowerCase(),
    );
    if (clash) throw uniqueViolation('table_sections_live_name_key');
  }

  private assertLiveLabel(planId: string, label: string, except: string | null): void {
    const clash = [...this.tables.values()].some(
      (table) =>
        table.floorPlanId === planId &&
        table.archivedAt === null &&
        table.id !== except &&
        table.label.toLowerCase() === label.toLowerCase(),
    );
    if (clash) throw uniqueViolation('restaurant_tables_live_label_key');
  }
}
