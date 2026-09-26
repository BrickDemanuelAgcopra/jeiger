/**
 * `ORGANIZER_GROUPS` — the two questions per-group billing asks about the
 * groups somebody runs (TASK-092f · `MON-2`, feature map §39 "group count
 * drives price").
 *
 * `modules/commerce` prices an organizer's per-group subscription by how many
 * groups they run, and may not read `groups` to find out. It asks two things,
 * and the answers are a count and an account id — never a group's content:
 *
 * - **how many billable groups an account runs** — groups where it is the
 *   primary organizer and whose status is in `PER_GROUP_BILLABLE_STATUSES`
 *   (approved, q811);
 * - **who runs a group now** — so a `group.updated` envelope, which names only
 *   the group, can be turned into the account whose price may have moved.
 *
 * Both **throw** on a failed read. A count that silently answered zero would
 * be billed as the plan's minimum — a refund nobody asked for — while a thrown
 * read leaves the stored quantity alone and the event is redelivered.
 */

export interface OrganizerGroupsPort {
  /** Groups the account runs whose status a per-group plan charges for. */
  billableGroupCount(userId: string): Promise<number>;
  /** The primary organizer, or `null` for an id that names no group. */
  primaryOrganizerOf(groupId: string): Promise<string | null>;
}

export const ORGANIZER_GROUPS = Symbol.for('jeiger:group:organizer-groups');
