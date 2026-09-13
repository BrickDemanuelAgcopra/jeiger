/**
 * `GROUP_EVENTS` — the two questions `modules/event` must ask about a group
 * (`EVT-2`, P43).
 *
 * ADR-050 recorded that `GroupModule` exported nothing, and that P43's event
 * engine would be the first caller to need something. This is it, and it is
 * deliberately not `GroupService`:
 *
 * - **"what state is this group in"** — so a group event can refuse a group
 *   that is not approved, and so `event_index` can leave out an event whose
 *   group is private. The answer is a status and a visibility, never the row.
 * - **"who should hear about a new event"** — §11's "publish announcement",
 *   which is `events.new_event` to the group's active members. The answer is a
 *   list of account ids and nothing about them.
 *
 * Whether somebody may *publish* in a group is not here: it is
 * `permission.event.create` at the group's scope, which `RbacService` already
 * answers and which a port would only duplicate.
 */

import type { GroupStatus, GroupVisibility } from '@jeiger/contracts';

/** What an event needs to know about the group it belongs to. */
export interface GroupEventContext {
  readonly status: GroupStatus;
  readonly visibility: GroupVisibility;
  readonly name: string;
  readonly slug: string;
}

export interface GroupEventsPort {
  /** The group's state, or `undefined` for an id that names no group. */
  contextFor(groupId: string): Promise<GroupEventContext | undefined>;
  /** Batched, for the indexer. An unknown id is absent from the map. */
  contextsFor(groupIds: readonly string[]): Promise<ReadonlyMap<string, GroupEventContext>>;
  /** Every active member's account id, for an announcement. */
  activeMemberIds(groupId: string): Promise<readonly string[]>;
  /** Whether one account is an active member: who may see a private group's event. */
  isActiveMember(groupId: string, userId: string): Promise<boolean>;
}

export const GROUP_EVENTS = Symbol.for('jeiger:group:events');
