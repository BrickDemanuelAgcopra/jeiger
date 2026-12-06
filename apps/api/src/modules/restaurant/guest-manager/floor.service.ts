/**
 * The Guest Manager's floor: its plans, server sections and tables, and the
 * one read the console draws (P97a · `RST-2`; feature map §22 row 3; ADR-130).
 *
 * ## Setting the floor up is the add-on; working it is not
 *
 * Creating or changing a floor plan, a section or a table is taking on the
 * Guest Manager, so it asks `can('guest_manager')` — at the route
 * (`@Requires`, the caller's plan) **and here, of the owner's plan**, the way
 * the kiosk asks `can('kiosk')` (ADR-089 §2): a host who holds no plan of their
 * own is working somebody else's add-on. Archiving asks neither — a lapsed
 * add-on must not trap a table in a plan nobody can change — and nor does
 * anything in `SeatingService`.
 *
 * ## Every write takes the venue lock
 *
 * The caps, a label's uniqueness among live tables and "is this table in use"
 * are questions about several rows, so every write here takes
 * `RestaurantStore.lockVenue` first — the same key the reservations, the venue
 * bookings and the seatings take — and then locks the rows it changes. Lookups
 * that need another connection (the owner's plan, a staff member's roles) run
 * **before** it (P60).
 */

import { Injectable } from '@nestjs/common';
import {
  FLOOR_PLANS_MAX,
  FloorPlanWriteSchema,
  RESTAURANT_TABLES_MAX,
  RestaurantTableWriteSchema,
  TABLE_SECTIONS_MAX,
  TableSectionWriteSchema,
  tableFitsPlan,
  type FloorPlan,
  type FloorState,
  type RestaurantTable,
  type RestaurantTableWrite,
  type TableSection,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  RESERVATION_PERMISSION,
  RestaurantCapabilities,
} from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import { RestaurantStore } from '../restaurant.store.js';
import { TableCommitments } from './table-commitments.service.js';
import { GuestManagerStore } from './guest-manager.store.js';
import {
  toFloorPlan,
  toRestaurantTable,
  toTableSection,
  toTableSeating,
} from './guest-manager.views.js';

/** TASK-268: every floor write is setup — allowed while the listing waits for review. */
const SETUP = { setup: true } as const;

@Injectable()
export class FloorService {
  constructor(
    private readonly store: GuestManagerStore,
    private readonly restaurant: RestaurantStore,
    private readonly commitments: TableCommitments,
    private readonly capabilities: RestaurantCapabilities,
    private readonly rbac: RbacService,
    private readonly config: ConfigStore,
  ) {}

  /* ------------------------------------------------------------------- read */

  /** The whole floor now: what the console draws. Never gated. */
  async floor(businessId: string, now = new Date()): Promise<FloorState> {
    const [plans, sections, tables, seatings, courseStatuses] = await Promise.all([
      this.store.listPlans(businessId),
      this.store.listSections(businessId),
      this.store.listTables(businessId),
      this.store.openSeatings(businessId),
      this.config.get('guest_manager.course_statuses'),
    ]);
    return {
      plans: plans.map(toFloorPlan),
      sections: sections.map(toTableSection),
      tables: tables.map(toRestaurantTable),
      seatings: seatings.map(toTableSeating),
      courseStatuses: [...courseStatuses],
      now: now.toISOString(),
    };
  }

  /* ------------------------------------------------------------ floor plans */

  async createPlan(businessId: string, body: unknown, actorId: string): Promise<FloorPlan> {
    const plan = parse(FloorPlanWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId, SETUP);
    return this.write(businessId, async (manager) => {
      const live = await this.store.countLive('floor_plans', businessId, manager);
      if (live >= FLOOR_PLANS_MAX) throw limit('floor plans', FLOOR_PLANS_MAX);
      return toFloorPlan(await this.store.insertPlan(businessId, plan, actorId, manager));
    });
  }

  async updatePlan(
    businessId: string,
    planId: string,
    body: unknown,
    actorId: string,
  ): Promise<FloorPlan> {
    const plan = parse(FloorPlanWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId, SETUP);
    return this.write(businessId, async (manager) => {
      const found = await this.store.lockPlan(businessId, planId, manager);
      if (found === null || found.archivedAt !== null) throw notFound();
      const extent = await this.store.extentOfTables(planId, manager);
      if (plan.width < extent.width || plan.height < extent.height) {
        throw new RestaurantRejectedError(
          'invalid',
          'The floor plan would no longer hold its tables. Move them first.',
          { field: plan.width < extent.width ? 'width' : 'height', ...extent },
        );
      }
      return toFloorPlan(await this.store.updatePlan(planId, plan, actorId, manager));
    });
  }

  /** Archive a plan and its tables — refused while any of them is in use. Never gated. */
  async archivePlan(businessId: string, planId: string, now = new Date()): Promise<void> {
    await this.write(businessId, async (manager) => {
      const found = await this.store.lockPlan(businessId, planId, manager);
      if (found === null) throw notFound();
      if (found.archivedAt !== null) return;
      const tableIds = await this.store.liveTableIdsOfPlan(businessId, planId, manager);
      await this.assertFree(businessId, tableIds, now, manager);
      await this.store.archiveTables(tableIds, now, manager);
      await this.store.archivePlan(planId, now, manager);
    });
  }

  /* --------------------------------------------------------------- sections */

  async createSection(businessId: string, body: unknown): Promise<TableSection> {
    const section = parse(TableSectionWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId, SETUP);
    await this.assertStaff(businessId, section.staffUserId);
    return this.write(businessId, async (manager) => {
      const live = await this.store.countLive('table_sections', businessId, manager);
      if (live >= TABLE_SECTIONS_MAX) throw limit('sections', TABLE_SECTIONS_MAX);
      return toTableSection(await this.store.insertSection(businessId, section, manager));
    });
  }

  async updateSection(businessId: string, sectionId: string, body: unknown): Promise<TableSection> {
    const section = parse(TableSectionWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId, SETUP);
    await this.assertStaff(businessId, section.staffUserId);
    return this.write(businessId, async (manager) => {
      const found = await this.store.lockSection(businessId, sectionId, manager);
      if (found === null || found.archivedAt !== null) throw notFound();
      return toTableSection(await this.store.updateSection(sectionId, section, manager));
    });
  }

  /** Archive a section; its tables stay, in no section. Never gated. */
  async archiveSection(businessId: string, sectionId: string, now = new Date()): Promise<void> {
    await this.write(businessId, async (manager) => {
      const found = await this.store.lockSection(businessId, sectionId, manager);
      if (found === null) throw notFound();
      if (found.archivedAt === null) await this.store.archiveSection(sectionId, now, manager);
    });
  }

  /* ----------------------------------------------------------------- tables */

  async createTable(businessId: string, body: unknown): Promise<RestaurantTable> {
    const table = parse(RestaurantTableWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId, SETUP);
    return this.write(businessId, async (manager) => {
      const live = await this.store.countLive('restaurant_tables', businessId, manager);
      if (live >= RESTAURANT_TABLES_MAX) throw limit('tables', RESTAURANT_TABLES_MAX);
      await this.assertPlacement(businessId, table, manager);
      return toRestaurantTable(await this.store.insertTable(businessId, table, manager));
    });
  }

  /**
   * Move, resize, relabel or re-section a table. Its status and seating are
   * not the setup's to change — the floor moves them.
   */
  async updateTable(businessId: string, tableId: string, body: unknown): Promise<RestaurantTable> {
    const table = parse(RestaurantTableWriteSchema, body);
    await this.capabilities.assertGuestManager(businessId, SETUP);
    return this.write(businessId, async (manager) => {
      const [found] = await this.store.lockTables(businessId, [tableId], manager);
      if (found === undefined || found.archivedAt !== null) throw notFound();
      await this.assertPlacement(businessId, table, manager);
      return toRestaurantTable(await this.store.updateTable(businessId, tableId, table, manager));
    });
  }

  /** Take a table off the floor — refused while it is seated or set aside ahead. Never gated. */
  async archiveTable(businessId: string, tableId: string, now = new Date()): Promise<void> {
    await this.write(businessId, async (manager) => {
      const [found] = await this.store.lockTables(businessId, [tableId], manager);
      if (found === undefined) throw notFound();
      if (found.archivedAt !== null) return;
      await this.assertFree(businessId, [tableId], now, manager);
      await this.store.archiveTables([tableId], now, manager);
    });
  }

  /* ---------------------------------------------------------------- private */

  /** A section's server must run this business's front of house. */
  private async assertStaff(businessId: string, staffUserId: string | null): Promise<void> {
    if (staffUserId === null) return;
    let allowed = false;
    try {
      allowed = await this.rbac.can(staffUserId, RESERVATION_PERMISSION, businessId);
    } catch {
      allowed = false;
    }
    if (!allowed) {
      throw new RestaurantRejectedError(
        'invalid',
        'That person does not work this restaurant’s front of house.',
        { field: 'staffUserId' },
      );
    }
  }

  /** The plan, the area and the section a table names must all be this business's and live. */
  private async assertPlacement(
    businessId: string,
    table: RestaurantTableWrite,
    manager: EntityManager,
  ): Promise<void> {
    const plan = await this.store.lockPlan(businessId, table.floorPlanId, manager);
    if (plan === null || plan.archivedAt !== null) {
      throw new RestaurantRejectedError('invalid', 'No such floor plan.', { field: 'floorPlanId' });
    }
    if (!tableFitsPlan(table, plan)) {
      throw new RestaurantRejectedError('invalid', 'The table lies outside its floor plan.', {
        field: 'x',
      });
    }
    if (table.areaId !== null) {
      const areas = await this.restaurant.areasOf(businessId, manager);
      if (!areas.some((area) => area.id === table.areaId)) {
        throw new RestaurantRejectedError('invalid', 'No such seating area.', { field: 'areaId' });
      }
    }
    if (table.sectionId !== null) {
      const section = await this.store.lockSection(businessId, table.sectionId, manager);
      if (section === null || section.archivedAt !== null) {
        throw new RestaurantRejectedError('invalid', 'No such section.', { field: 'sectionId' });
      }
    }
  }

  /** Refuse while any of these tables is seated or set aside for a booking still ahead. */
  private async assertFree(
    businessId: string,
    tableIds: readonly string[],
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    if (tableIds.length === 0) return;
    const tables = await this.store.lockTables(businessId, tableIds, manager);
    const seated = tables.filter((table) => table.status === 'seated').map((table) => table.id);
    if (seated.length > 0) {
      throw new RestaurantRejectedError('table_in_use', 'A party is seated at this table.', {
        tableIds: seated,
      });
    }
    const ahead = (await this.commitments.ofTables(businessId, tableIds, now, manager)).filter(
      (commitment) => commitment.end.getTime() > now.getTime(),
    );
    if (ahead.length > 0) {
      throw new RestaurantRejectedError(
        'table_in_use',
        'This table is set aside for a booking. Move the booking first.',
        { tableIds: [...new Set(ahead.map((commitment) => commitment.tableId))] },
      );
    }
  }

  /** Under the venue lock, translating a duplicate live name into a field error. */
  private async write<T>(
    businessId: string,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.restaurant.transaction(async (manager) => {
        await this.restaurant.lockVenue(businessId, manager);
        return work(manager);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new RestaurantRejectedError(
          'duplicate_name',
          'Another floor plan, section or table already has that name.',
          { field: constraintField(error) },
        );
      }
      throw error;
    }
  }
}

function notFound(): RestaurantRejectedError {
  return new RestaurantRejectedError('not_found', 'Not found.');
}

function limit(what: string, max: number): RestaurantRejectedError {
  return new RestaurantRejectedError('floor_limit', `A restaurant keeps at most ${max} ${what}.`, {
    max,
  });
}

function isUniqueViolation(error: unknown): boolean {
  const direct = (error as { code?: unknown }).code;
  const driver = (error as { driverError?: { code?: unknown } }).driverError?.code;
  return direct === '23505' || driver === '23505';
}

function constraintField(error: unknown): string {
  const constraint =
    (error as { constraint?: unknown }).constraint ??
    (error as { driverError?: { constraint?: unknown } }).driverError?.constraint;
  return constraint === 'restaurant_tables_live_label_key' ? 'label' : 'name';
}
