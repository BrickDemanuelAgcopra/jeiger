/**
 * The Guest Manager's tables — the only code that reads or writes
 * `floor_plans`, `table_sections`, `restaurant_tables`, `table_seatings`,
 * `table_seating_tables` and `table_assignments` (P97a · `RST-2`; ADR-130;
 * migration `1789008950000-CreateGuestManager`).
 *
 * Parameterised SQL and no TypeORM entities, the way P88a's broadcast
 * recipients and P89a's analytics facts are kept: every read here is a
 * projection the service maps itself, and an entity would add an identity map
 * that deduplicates by primary key (q681) for nothing.
 *
 * Nothing here takes the venue lock: the service takes
 * `RestaurantStore.lockVenue` first, then locks the rows it will change
 * through this store, always tables in id order so two seatings of
 * overlapping tables queue rather than deadlock.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  FloorPlanWrite,
  OpenSeating,
  RestaurantTableWrite,
  SeatingPartyKind,
  TableAssignmentSubject,
  TableSectionWrite,
  TableShape,
  TableStatus,
} from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

export interface FloorPlanRow {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly sortOrder: number;
  readonly archivedAt: Date | null;
}

export interface TableSectionRow {
  readonly id: string;
  readonly businessId: string;
  readonly name: string;
  readonly colour: string;
  readonly staffUserId: string | null;
  readonly archivedAt: Date | null;
}

export interface RestaurantTableRow {
  readonly id: string;
  readonly businessId: string;
  readonly floorPlanId: string;
  readonly areaId: string | null;
  readonly sectionId: string | null;
  readonly label: string;
  readonly minCovers: number;
  readonly maxCovers: number;
  readonly shape: TableShape;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly status: TableStatus;
  readonly statusChangedAt: Date;
  readonly archivedAt: Date | null;
  /** The open seating at this table, if any. */
  readonly seatingId: string | null;
}

export interface TableSeatingRow {
  readonly id: string;
  readonly businessId: string;
  readonly partyKind: SeatingPartyKind;
  readonly reservationId: string | null;
  readonly waitlistPartyId: string | null;
  readonly partySize: number;
  readonly areaId: string | null;
  readonly courseStatus: string | null;
  /** P97b: the host's note on this visit. */
  readonly visitNote: string | null;
  readonly seatedAt: Date;
  readonly expectedEndAt: Date | null;
  readonly clearedAt: Date | null;
  readonly tableIds: readonly string[];
}

export interface TableAssignmentRow {
  readonly id: string;
  readonly businessId: string;
  readonly tableId: string;
  readonly subjectType: TableAssignmentSubject;
  readonly subjectId: string;
}

export interface NewSeating {
  readonly businessId: string;
  readonly partyKind: SeatingPartyKind;
  readonly reservationId: string | null;
  readonly waitlistPartyId: string | null;
  readonly partySize: number;
  readonly areaId: string | null;
  readonly seatedAt: Date;
  readonly expectedEndAt: Date | null;
  readonly seatedBy: string;
  readonly tableIds: readonly string[];
}

interface PlanRecord {
  id: string;
  business_id: string;
  name: string;
  width: number;
  height: number;
  sort_order: number;
  archived_at: Date | null;
}

interface SectionRecord {
  id: string;
  business_id: string;
  name: string;
  colour: string;
  staff_user_id: string | null;
  archived_at: Date | null;
}

interface TableRecord {
  id: string;
  business_id: string;
  floor_plan_id: string;
  area_id: string | null;
  section_id: string | null;
  label: string;
  min_covers: number;
  max_covers: number;
  shape: TableShape;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  status: TableStatus;
  status_changed_at: Date;
  archived_at: Date | null;
  seating_id: string | null;
}

interface SeatingRecord {
  id: string;
  business_id: string;
  party_kind: SeatingPartyKind;
  reservation_id: string | null;
  waitlist_party_id: string | null;
  party_size: number;
  area_id: string | null;
  course_status: string | null;
  visit_note: string | null;
  seated_at: Date;
  expected_end_at: Date | null;
  cleared_at: Date | null;
  table_ids: string[] | null;
}

interface AssignmentRecord {
  id: string;
  business_id: string;
  table_id: string;
  subject_type: TableAssignmentSubject;
  subject_id: string;
}

const date = (value: Date | string): Date => new Date(value);
const dateOrNull = (value: Date | string | null): Date | null =>
  value === null ? null : new Date(value);

function planOf(row: PlanRecord): FloorPlanRow {
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    width: Number(row.width),
    height: Number(row.height),
    sortOrder: Number(row.sort_order),
    archivedAt: dateOrNull(row.archived_at),
  };
}

function sectionOf(row: SectionRecord): TableSectionRow {
  return {
    id: row.id,
    businessId: row.business_id,
    name: row.name,
    colour: row.colour,
    staffUserId: row.staff_user_id,
    archivedAt: dateOrNull(row.archived_at),
  };
}

function tableOf(row: TableRecord): RestaurantTableRow {
  return {
    id: row.id,
    businessId: row.business_id,
    floorPlanId: row.floor_plan_id,
    areaId: row.area_id,
    sectionId: row.section_id,
    label: row.label,
    minCovers: Number(row.min_covers),
    maxCovers: Number(row.max_covers),
    shape: row.shape,
    x: Number(row.x),
    y: Number(row.y),
    width: Number(row.width),
    height: Number(row.height),
    rotation: Number(row.rotation),
    status: row.status,
    statusChangedAt: date(row.status_changed_at),
    archivedAt: dateOrNull(row.archived_at),
    seatingId: row.seating_id,
  };
}

function seatingOf(row: SeatingRecord): TableSeatingRow {
  return {
    id: row.id,
    businessId: row.business_id,
    partyKind: row.party_kind,
    reservationId: row.reservation_id,
    waitlistPartyId: row.waitlist_party_id,
    partySize: Number(row.party_size),
    areaId: row.area_id,
    courseStatus: row.course_status,
    visitNote: row.visit_note,
    seatedAt: date(row.seated_at),
    expectedEndAt: dateOrNull(row.expected_end_at),
    clearedAt: dateOrNull(row.cleared_at),
    tableIds: [...(row.table_ids ?? [])].toSorted(),
  };
}

function assignmentOf(row: AssignmentRecord): TableAssignmentRow {
  return {
    id: row.id,
    businessId: row.business_id,
    tableId: row.table_id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
  };
}

const PLAN_COLUMNS = 'id, business_id, name, width, height, sort_order, archived_at';
const SECTION_COLUMNS = 'id, business_id, name, colour, staff_user_id, archived_at';
const TABLE_SELECT = `
  SELECT t.id, t.business_id, t.floor_plan_id, t.area_id, t.section_id, t.label,
         t.min_covers, t.max_covers, t.shape, t.x, t.y, t.width, t.height, t.rotation,
         t.status, t.status_changed_at, t.archived_at,
         (SELECT st.seating_id FROM table_seating_tables st
           WHERE st.table_id = t.id AND st.open) AS seating_id
    FROM restaurant_tables t`;
const SEATING_SELECT = `
  SELECT s.id, s.business_id, s.party_kind, s.reservation_id, s.waitlist_party_id,
         s.party_size, s.area_id, s.course_status, s.visit_note, s.seated_at, s.expected_end_at,
         s.cleared_at,
         (SELECT array_agg(st.table_id) FROM table_seating_tables st
           WHERE st.seating_id = s.id) AS table_ids
    FROM table_seatings s`;

@Injectable()
export class GuestManagerStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * -------------------------------------------------------------- floor plans
   */

  async listPlans(businessId: string, manager?: EntityManager): Promise<FloorPlanRow[]> {
    const rows = await this.manager(manager).query<PlanRecord[]>(
      `SELECT ${PLAN_COLUMNS} FROM floor_plans WHERE business_id = $1
        ORDER BY archived_at IS NOT NULL, sort_order, lower(name), id`,
      [businessId],
    );
    return rows.map(planOf);
  }

  async findPlan(
    businessId: string,
    planId: string,
    manager?: EntityManager,
  ): Promise<FloorPlanRow | null> {
    const rows = await this.manager(manager).query<PlanRecord[]>(
      `SELECT ${PLAN_COLUMNS} FROM floor_plans WHERE business_id = $1 AND id = $2`,
      [businessId, planId],
    );
    return rows[0] === undefined ? null : planOf(rows[0]);
  }

  async lockPlan(
    businessId: string,
    planId: string,
    manager: EntityManager,
  ): Promise<FloorPlanRow | null> {
    const rows = await manager.query<PlanRecord[]>(
      `SELECT ${PLAN_COLUMNS} FROM floor_plans WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [businessId, planId],
    );
    return rows[0] === undefined ? null : planOf(rows[0]);
  }

  async countLive(
    table: 'floor_plans' | 'table_sections' | 'restaurant_tables',
    businessId: string,
    manager: EntityManager,
  ): Promise<number> {
    // `table` is one of three literals the type admits; never caller input.
    const rows = await manager.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM ${table} WHERE business_id = $1 AND archived_at IS NULL`,
      [businessId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async insertPlan(
    businessId: string,
    plan: FloorPlanWrite,
    actorId: string,
    manager: EntityManager,
  ): Promise<FloorPlanRow> {
    const rows = await manager.query<PlanRecord[]>(
      `INSERT INTO floor_plans (business_id, name, width, height, sort_order, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${PLAN_COLUMNS}`,
      [businessId, plan.name, plan.width, plan.height, plan.sortOrder, actorId],
    );
    return planOf(rows[0] as PlanRecord);
  }

  async updatePlan(
    planId: string,
    plan: FloorPlanWrite,
    actorId: string,
    manager: EntityManager,
  ): Promise<FloorPlanRow> {
    const rows = await manager.query<PlanRecord[]>(
      `WITH changed AS (
         UPDATE floor_plans
            SET name = $2, width = $3, height = $4, sort_order = $5, updated_by = $6,
                updated_at = now()
          WHERE id = $1
         RETURNING ${PLAN_COLUMNS})
       SELECT * FROM changed`,
      [planId, plan.name, plan.width, plan.height, plan.sortOrder, actorId],
    );
    return planOf(rows[0] as PlanRecord);
  }

  async archivePlan(planId: string, now: Date, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE floor_plans SET archived_at = $2, updated_at = now() WHERE id = $1`,
      [planId, now],
    );
  }

  /** The largest right and bottom edge of the plan's live tables: how small the plan may become. */
  async extentOfTables(
    planId: string,
    manager: EntityManager,
  ): Promise<{ width: number; height: number }> {
    const rows = await manager.query<{ w: number; h: number }[]>(
      `SELECT coalesce(max(x + width), 0)::int AS w, coalesce(max(y + height), 0)::int AS h
         FROM restaurant_tables WHERE floor_plan_id = $1 AND archived_at IS NULL`,
      [planId],
    );
    return { width: Number(rows[0]?.w ?? 0), height: Number(rows[0]?.h ?? 0) };
  }

  /*
   * ----------------------------------------------------------------- sections
   */

  async listSections(businessId: string, manager?: EntityManager): Promise<TableSectionRow[]> {
    const rows = await this.manager(manager).query<SectionRecord[]>(
      `SELECT ${SECTION_COLUMNS} FROM table_sections WHERE business_id = $1
        ORDER BY archived_at IS NOT NULL, lower(name), id`,
      [businessId],
    );
    return rows.map(sectionOf);
  }

  async lockSection(
    businessId: string,
    sectionId: string,
    manager: EntityManager,
  ): Promise<TableSectionRow | null> {
    const rows = await manager.query<SectionRecord[]>(
      `SELECT ${SECTION_COLUMNS} FROM table_sections
        WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [businessId, sectionId],
    );
    return rows[0] === undefined ? null : sectionOf(rows[0]);
  }

  async insertSection(
    businessId: string,
    section: TableSectionWrite,
    manager: EntityManager,
  ): Promise<TableSectionRow> {
    const rows = await manager.query<SectionRecord[]>(
      `INSERT INTO table_sections (business_id, name, colour, staff_user_id)
       VALUES ($1, $2, $3, $4)
       RETURNING ${SECTION_COLUMNS}`,
      [businessId, section.name, section.colour, section.staffUserId],
    );
    return sectionOf(rows[0] as SectionRecord);
  }

  async updateSection(
    sectionId: string,
    section: TableSectionWrite,
    manager: EntityManager,
  ): Promise<TableSectionRow> {
    const rows = await manager.query<SectionRecord[]>(
      `WITH changed AS (
         UPDATE table_sections
            SET name = $2, colour = $3, staff_user_id = $4, updated_at = now()
          WHERE id = $1
         RETURNING ${SECTION_COLUMNS})
       SELECT * FROM changed`,
      [sectionId, section.name, section.colour, section.staffUserId],
    );
    return sectionOf(rows[0] as SectionRecord);
  }

  /** Archiving a section takes it off its tables: a table in no section is still a table. */
  async archiveSection(sectionId: string, now: Date, manager: EntityManager): Promise<void> {
    await manager.query(`UPDATE restaurant_tables SET section_id = NULL WHERE section_id = $1`, [
      sectionId,
    ]);
    await manager.query(
      `UPDATE table_sections SET archived_at = $2, updated_at = now() WHERE id = $1`,
      [sectionId, now],
    );
  }

  /**
   * `AUTH-6`: who on the team did what is forgotten and the rows are kept —
   * a person who leaves is nobody's server, and the floor's history keeps its
   * counts without their name on them. Returns the rows touched.
   */
  async forgetStaff(userId: string, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ n: number }[]>(
      `WITH sections AS (
         UPDATE table_sections SET staff_user_id = NULL, updated_at = now()
          WHERE staff_user_id = $1 RETURNING 1),
       plans AS (
         UPDATE floor_plans SET updated_by = NULL WHERE updated_by = $1 RETURNING 1),
       seated AS (
         UPDATE table_seatings
            SET seated_by = CASE WHEN seated_by = $1 THEN NULL ELSE seated_by END,
                cleared_by = CASE WHEN cleared_by = $1 THEN NULL ELSE cleared_by END
          WHERE seated_by = $1 OR cleared_by = $1 RETURNING 1),
       assigned AS (
         UPDATE table_assignments SET created_by = NULL WHERE created_by = $1 RETURNING 1)
       SELECT ((SELECT count(*) FROM sections) + (SELECT count(*) FROM plans)
             + (SELECT count(*) FROM seated) + (SELECT count(*) FROM assigned))::int AS n`,
      [userId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /*
   * ------------------------------------------------------------------- tables
   */

  async listTables(businessId: string, manager?: EntityManager): Promise<RestaurantTableRow[]> {
    const rows = await this.manager(manager).query<TableRecord[]>(
      `${TABLE_SELECT} WHERE t.business_id = $1
        ORDER BY t.archived_at IS NOT NULL, t.floor_plan_id, lower(t.label), t.id`,
      [businessId],
    );
    return rows.map(tableOf);
  }

  /** Lock these tables of this business, in id order, and read them. Missing ids are simply absent. */
  async lockTables(
    businessId: string,
    tableIds: readonly string[],
    manager: EntityManager,
  ): Promise<RestaurantTableRow[]> {
    if (tableIds.length === 0) return [];
    await manager.query(
      `SELECT id FROM restaurant_tables
        WHERE business_id = $1 AND id = ANY($2::uuid[])
        ORDER BY id FOR UPDATE`,
      [businessId, [...tableIds]],
    );
    const rows = await manager.query<TableRecord[]>(
      `${TABLE_SELECT} WHERE t.business_id = $1 AND t.id = ANY($2::uuid[]) ORDER BY t.id`,
      [businessId, [...tableIds]],
    );
    return rows.map(tableOf);
  }

  async liveTableIdsOfPlan(
    businessId: string,
    planId: string,
    manager: EntityManager,
  ): Promise<string[]> {
    const rows = await manager.query<{ id: string }[]>(
      `SELECT id FROM restaurant_tables
        WHERE business_id = $1 AND floor_plan_id = $2 AND archived_at IS NULL
        ORDER BY id`,
      [businessId, planId],
    );
    return rows.map((row) => row.id);
  }

  async insertTable(
    businessId: string,
    table: RestaurantTableWrite,
    manager: EntityManager,
  ): Promise<RestaurantTableRow> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO restaurant_tables
         (business_id, floor_plan_id, area_id, section_id, label, min_covers, max_covers,
          shape, x, y, width, height, rotation)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id`,
      [
        businessId,
        table.floorPlanId,
        table.areaId,
        table.sectionId,
        table.label,
        table.minCovers,
        table.maxCovers,
        table.shape,
        table.x,
        table.y,
        table.width,
        table.height,
        table.rotation,
      ],
    );
    const [inserted] = await this.lockTables(businessId, [(rows[0] as { id: string }).id], manager);
    return inserted as RestaurantTableRow;
  }

  async updateTable(
    businessId: string,
    tableId: string,
    table: RestaurantTableWrite,
    manager: EntityManager,
  ): Promise<RestaurantTableRow> {
    await manager.query(
      `UPDATE restaurant_tables
          SET floor_plan_id = $2, area_id = $3, section_id = $4, label = $5, min_covers = $6,
              max_covers = $7, shape = $8, x = $9, y = $10, width = $11, height = $12,
              rotation = $13, updated_at = now()
        WHERE id = $1`,
      [
        tableId,
        table.floorPlanId,
        table.areaId,
        table.sectionId,
        table.label,
        table.minCovers,
        table.maxCovers,
        table.shape,
        table.x,
        table.y,
        table.width,
        table.height,
        table.rotation,
      ],
    );
    const [updated] = await this.lockTables(businessId, [tableId], manager);
    return updated as RestaurantTableRow;
  }

  async archiveTables(
    tableIds: readonly string[],
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    if (tableIds.length === 0) return;
    await manager.query(
      `UPDATE restaurant_tables SET archived_at = $2, updated_at = now()
        WHERE id = ANY($1::uuid[]) AND archived_at IS NULL`,
      [[...tableIds], now],
    );
  }

  async setStatus(
    tableIds: readonly string[],
    status: TableStatus,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE restaurant_tables SET status = $2, status_changed_at = $3, updated_at = now()
        WHERE id = ANY($1::uuid[])`,
      [[...tableIds], status, now],
    );
  }

  /*
   * ----------------------------------------------------------------- seatings
   */

  async insertSeating(seating: NewSeating, manager: EntityManager): Promise<TableSeatingRow> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO table_seatings
         (business_id, party_kind, reservation_id, waitlist_party_id, party_size, area_id,
          seated_at, expected_end_at, seated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        seating.businessId,
        seating.partyKind,
        seating.reservationId,
        seating.waitlistPartyId,
        seating.partySize,
        seating.areaId,
        seating.seatedAt,
        seating.expectedEndAt,
        seating.seatedBy,
      ],
    );
    const id = (rows[0] as { id: string }).id;
    await manager.query(
      `INSERT INTO table_seating_tables (seating_id, table_id)
       SELECT $1, unnest($2::uuid[])`,
      [id, [...seating.tableIds]],
    );
    return (await this.findSeating(seating.businessId, id, manager)) as TableSeatingRow;
  }

  async findSeating(
    businessId: string,
    seatingId: string,
    manager?: EntityManager,
  ): Promise<TableSeatingRow | null> {
    const rows = await this.manager(manager).query<SeatingRecord[]>(
      `${SEATING_SELECT} WHERE s.business_id = $1 AND s.id = $2`,
      [businessId, seatingId],
    );
    return rows[0] === undefined ? null : seatingOf(rows[0]);
  }

  async lockSeating(
    businessId: string,
    seatingId: string,
    manager: EntityManager,
  ): Promise<TableSeatingRow | null> {
    await manager.query(
      `SELECT id FROM table_seatings WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [businessId, seatingId],
    );
    return this.findSeating(businessId, seatingId, manager);
  }

  async openSeatings(businessId: string, manager?: EntityManager): Promise<TableSeatingRow[]> {
    const rows = await this.manager(manager).query<SeatingRecord[]>(
      `${SEATING_SELECT} WHERE s.business_id = $1 AND s.cleared_at IS NULL
        ORDER BY s.seated_at, s.id`,
      [businessId],
    );
    return rows.map(seatingOf);
  }

  /**
   * What the open seatings of parties **without** a reservation hold, for the
   * occupancy engine (PRD §12 q535). Only those seated before `to`; whether
   * each still overlaps the window is `openSeatingHoldings`' arithmetic.
   */
  async openPartySeatings(
    businessId: string,
    to: Date,
    manager?: EntityManager,
  ): Promise<OpenSeating[]> {
    const rows = await this.manager(manager).query<
      {
        party_kind: SeatingPartyKind;
        party_size: number;
        area_id: string | null;
        seated_at: Date;
        expected_end_at: Date | null;
      }[]
    >(
      `SELECT party_kind, party_size, area_id, seated_at, expected_end_at
         FROM table_seatings
        WHERE business_id = $1
          AND cleared_at IS NULL
          AND party_kind <> 'reservation'
          AND seated_at < $2`,
      [businessId, to],
    );
    return rows.map((row) => ({
      partyKind: row.party_kind,
      partySize: Number(row.party_size),
      areaId: row.area_id,
      seatedAt: date(row.seated_at),
      expectedEndAt: dateOrNull(row.expected_end_at),
    }));
  }

  async clearSeating(
    seatingId: string,
    now: Date,
    actorId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE table_seatings SET cleared_at = $2, cleared_by = $3 WHERE id = $1`,
      [seatingId, now, actorId],
    );
    await manager.query(`UPDATE table_seating_tables SET open = false WHERE seating_id = $1`, [
      seatingId,
    ]);
  }

  async setCourse(seatingId: string, course: string | null, manager: EntityManager): Promise<void> {
    await manager.query(`UPDATE table_seatings SET course_status = $2 WHERE id = $1`, [
      seatingId,
      course,
    ]);
  }

  /** P97b: the host's note on this visit; `null` removes it. */
  async setVisitNote(
    seatingId: string,
    note: string | null,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(`UPDATE table_seatings SET visit_note = $2 WHERE id = $1`, [
      seatingId,
      note,
    ]);
  }

  /*
   * -------------------------------------------------------------- assignments
   */

  async assignmentsOfTables(
    tableIds: readonly string[],
    manager?: EntityManager,
  ): Promise<TableAssignmentRow[]> {
    if (tableIds.length === 0) return [];
    const rows = await this.manager(manager).query<AssignmentRecord[]>(
      `SELECT id, business_id, table_id, subject_type, subject_id
         FROM table_assignments WHERE table_id = ANY($1::uuid[])
        ORDER BY created_at, id`,
      [[...tableIds]],
    );
    return rows.map(assignmentOf);
  }

  async assignmentsOfBusiness(
    businessId: string,
    manager?: EntityManager,
  ): Promise<TableAssignmentRow[]> {
    const rows = await this.manager(manager).query<AssignmentRecord[]>(
      `SELECT id, business_id, table_id, subject_type, subject_id
         FROM table_assignments WHERE business_id = $1
        ORDER BY created_at, id`,
      [businessId],
    );
    return rows.map(assignmentOf);
  }

  /** Set these tables aside for one subject. An existing link is kept, not duplicated. */
  async insertAssignments(
    businessId: string,
    tableIds: readonly string[],
    subjectType: TableAssignmentSubject,
    subjectId: string,
    actorId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO table_assignments (business_id, table_id, subject_type, subject_id, created_by)
       SELECT $1, unnest($2::uuid[]), $3, $4, $5
       ON CONFLICT (table_id, subject_type, subject_id) DO NOTHING`,
      [businessId, [...tableIds], subjectType, subjectId, actorId],
    );
  }

  async deleteAssignment(
    businessId: string,
    assignmentId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH gone AS (
         DELETE FROM table_assignments WHERE business_id = $1 AND id = $2 RETURNING id)
       SELECT id FROM gone`,
      [businessId, assignmentId],
    );
    return rows.length > 0;
  }

  /** Every table set aside for one subject is released — a booking that moved is re-seated by hand. */
  async deleteAssignmentsOf(
    subjectType: TableAssignmentSubject,
    subjectId: string,
    manager: EntityManager,
  ): Promise<number> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH gone AS (
         DELETE FROM table_assignments WHERE subject_type = $1 AND subject_id = $2 RETURNING id)
       SELECT id FROM gone`,
      [subjectType, subjectId],
    );
    return rows.length;
  }
}
