/**
 * Rows → the Guest Manager's wire shapes (`@jeiger/contracts`, P97a). The
 * console parses every one with the `.strict()` schema, so a field added to a
 * row and not to the schema is refused rather than silently dropped (P51).
 */

import type {
  FloorPlan,
  RestaurantTable,
  TableAssignment,
  TableSeating,
  TableSection,
} from '@jeiger/contracts';

import type {
  FloorPlanRow,
  RestaurantTableRow,
  TableSeatingRow,
  TableSectionRow,
} from './guest-manager.store.js';
import type { LiveCommitment } from './table-commitments.service.js';

export function toFloorPlan(row: FloorPlanRow): FloorPlan {
  return {
    id: row.id,
    name: row.name,
    width: row.width,
    height: row.height,
    sortOrder: row.sortOrder,
    archived: row.archivedAt !== null,
  };
}

export function toTableSection(row: TableSectionRow): TableSection {
  return {
    id: row.id,
    name: row.name,
    colour: row.colour,
    staffUserId: row.staffUserId,
    archived: row.archivedAt !== null,
  };
}

export function toRestaurantTable(row: RestaurantTableRow): RestaurantTable {
  return {
    id: row.id,
    floorPlanId: row.floorPlanId,
    label: row.label,
    minCovers: row.minCovers,
    maxCovers: row.maxCovers,
    shape: row.shape,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    rotation: row.rotation,
    areaId: row.areaId,
    sectionId: row.sectionId,
    status: row.status,
    statusChangedAt: row.statusChangedAt.toISOString(),
    seatingId: row.seatingId,
    archived: row.archivedAt !== null,
  };
}

export function toTableSeating(row: TableSeatingRow): TableSeating {
  return {
    id: row.id,
    partyKind: row.partyKind,
    reservationId: row.reservationId,
    waitlistPartyId: row.waitlistPartyId,
    partySize: row.partySize,
    tableIds: [...row.tableIds],
    courseStatus: row.courseStatus,
    visitNote: row.visitNote,
    seatedAt: row.seatedAt.toISOString(),
    expectedEndAt: row.expectedEndAt?.toISOString() ?? null,
    clearedAt: row.clearedAt?.toISOString() ?? null,
  };
}

export function toTableAssignment(commitment: LiveCommitment): TableAssignment {
  return {
    id: commitment.assignmentId,
    tableId: commitment.tableId,
    subjectType: commitment.subjectType,
    subjectId: commitment.subjectId,
    startsAt: commitment.start.toISOString(),
    endsAt: commitment.end.toISOString(),
    partySize: commitment.partySize,
  };
}
