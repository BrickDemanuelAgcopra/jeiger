import 'server-only';

/**
 * The floor console's reads (P97c · `RST-2`; feature map §22 row 3).
 *
 * Both are parsed with the contracts wire schema (the P51 rule): a table's
 * status is what decides which controls the console draws, and a shape this
 * app does not recognise is `unavailable` rather than a floor drawn from a
 * guess.
 *
 * Neither carries an entitlement. `GET …/floor` and `…/floor/assignments` ask
 * `permission.reservation.manage` alone, so a restaurant whose Guest Manager
 * add-on lapsed still sees its floor and clears the guests it has (ADR-130
 * §2) — which is why the pages draw every working control unconditionally
 * and let the write answer.
 */

import {
  FloorRotationViewSchema,
  FloorServerOptionListSchema,
  FloorStateSchema,
  TableAssignmentSchema,
  type FloorRotationView,
  type FloorServerOption,
  type FloorState,
  type TableAssignment,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/floor`;

/** The whole floor at the API's instant: plans, sections, tables, open seatings, courses, `now`. */
export async function floorState(businessId: string): Promise<ReadResult<FloorState>> {
  return readApi(base(businessId), FloorStateSchema);
}

/**
 * Tables set aside for bookings that still stand, each with its booking's own
 * slot, over an overlap-shaped window (`from`/`to`, ISO instants): a slot that
 * ends after `from` and starts before `to`.
 */
export async function floorAssignments(
  businessId: string,
  window: { readonly from?: string; readonly to?: string } = {},
): Promise<ReadResult<readonly TableAssignment[]>> {
  return readApi(
    `${base(businessId)}/assignments${queryString({ from: window.from, to: window.to })}`,
    z.array(TableAssignmentSchema),
  );
}

/** TASK-331 · whose turn it is: every section in turn order, by the venue's rule. */
export async function floorRotation(businessId: string): Promise<ReadResult<FloorRotationView>> {
  return readApi(`${base(businessId)}/rotation`, FloorRotationViewSchema);
}

/** TASK-331 · the people who may work this floor, for choosing a section's server. */
export async function floorServers(
  businessId: string,
): Promise<ReadResult<readonly FloorServerOption[]>> {
  const read = await readApi(`${base(businessId)}/servers`, FloorServerOptionListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}
