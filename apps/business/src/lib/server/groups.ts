import 'server-only';

/**
 * The organizer console's reads (`GRP-1`..`GRP-4`, feature map §10
 * Business/Organizer column: "Create/edit; transfer; close", "Submit",
 * "Manage", "Assign", "View", "Moderate").
 *
 * ## `GET /me/groups` is the first read, as `GET /me/businesses` is for listings
 *
 * It answers which groups this account runs and what it may do **at each** —
 * permissions resolved at the group's scope, never flattened. Every console
 * page is gated on that list, and every Server Action re-reads it before it
 * writes (`requireGroupPermission`), because a Co-Organizer grant revoked while
 * a form was open must not still work when the button is pressed.
 *
 * None of this is the authorisation. Every group route re-asks
 * `RbacService.can(userId, permission, groupId)`; what this buys is a screen
 * that does not draw a control its reader will be refused, and a refusal the
 * person can read.
 *
 * `cache()` per request, for the reason `memberships.ts` gives: the layout, the
 * sidebar and the page share one call.
 */

import { cache } from 'react';
import {
  GroupMemberListSchema,
  GroupQuestionListSchema,
  GroupSchema,
  GroupStatisticsSchema,
  MyGroupsSchema,
  SponsorListSchema,
  RoleAssignmentSchema,
  DiscussionSchema,
  DiscussionSortSchema,
  CommunityReportStatusSchema,
  type Group,
  type GroupMemberList,
  type GroupMemberStatus,
  type GroupMembershipQuestion,
  type GroupStatistics,
  type MyGroup,
  type PermissionKey,
  type RoleAssignment,
  type Sponsor,
} from '@jeiger/contracts';
import { z } from 'zod';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { readApi, type ReadResult } from '@/lib/server/read';
import { accessToken } from '@/lib/server/session';

/** Every group this account holds an organizer role at. Empty on any failure. */
export const myGroups = cache(async (): Promise<readonly MyGroup[]> => {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const payload = await apiFetch<unknown>({
      path: '/me/groups',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const result = MyGroupsSchema.safeParse(payload);
    return result.success ? result.data.items : [];
  } catch {
    return [];
  }
});

/** One group from that list, or `undefined` when this account does not run it. */
export async function myGroup(groupId: string): Promise<MyGroup | undefined> {
  return (await myGroups()).find((entry) => entry.id === groupId);
}

/** Presentation only — see the header. */
export function canAtGroup(group: MyGroup | undefined, permission: PermissionKey): boolean {
  return group !== undefined && group.permissions.includes(permission);
}

/**
 * What a Server Action needs before it writes: a token, the group, and the
 * permission **at that group**, all re-read rather than trusted from the page.
 */
export async function requireGroupPermission(
  groupId: string,
  permission: PermissionKey,
): Promise<
  | { readonly ok: true; readonly token: string; readonly group: MyGroup }
  | { readonly ok: false; readonly reason: 'unauthenticated' | 'not_an_organizer' | 'forbidden' }
> {
  const token = await accessToken();
  if (token === undefined) return { ok: false, reason: 'unauthenticated' };

  const found = await myGroup(groupId);
  if (found === undefined) return { ok: false, reason: 'not_an_organizer' };
  if (!canAtGroup(found, permission)) return { ok: false, reason: 'forbidden' };

  return { ok: true, token, group: found };
}

/* --------------------------------------------------------------- the reads */

/** Parse a successful read; a shape this app does not recognise is `unavailable`. */
async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const checked = schema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}

const groupPath = (groupId: string): string => `/groups/${encodeURIComponent(groupId)}`;

/** The group, presented at `organizer` by the API — nothing blanked. */
export const groupDetail = cache(async (groupId: string): Promise<ReadResult<Group>> =>
  parsed(groupPath(groupId), GroupSchema),
);

export async function questionsOf(
  groupId: string,
): Promise<ReadResult<readonly GroupMembershipQuestion[]>> {
  return parsed(`${groupPath(groupId)}/questions`, GroupQuestionListSchema);
}

/**
 * Members in some statuses. The join answers come back only because this
 * caller holds `permission.membership.manage`, and they are filtered by the API
 * to the questions currently on the form.
 */
export async function membersIn(
  groupId: string,
  statuses: readonly GroupMemberStatus[],
  offset = 0,
): Promise<ReadResult<GroupMemberList>> {
  const params = new URLSearchParams({ limit: '50', offset: String(offset) });
  for (const status of statuses) params.append('status', status);
  return parsed(`${groupPath(groupId)}/members?${params}`, GroupMemberListSchema);
}

export async function organizersOf(groupId: string): Promise<ReadResult<RoleAssignment[]>> {
  return parsed(`${groupPath(groupId)}/organizers`, z.array(RoleAssignmentSchema));
}

/**
 * §10's statistics read model. A 503 means no source has answered yet and no
 * row is stored (q296), which the page words as "not computed yet".
 */
export async function statisticsOf(groupId: string): Promise<ReadResult<GroupStatistics>> {
  return parsed(`${groupPath(groupId)}/statistics`, GroupStatisticsSchema);
}

const DiscussionReportSchema = z
  .object({
    id: z.uuid(),
    discussionId: z.uuid(),
    replyId: z.uuid().nullable(),
    reason: z.string(),
    note: z.string().nullable(),
    status: CommunityReportStatusSchema,
    createdAt: z.string(),
  })
  .strict();
export type DiscussionReportView = z.infer<typeof DiscussionReportSchema>;

/** The group's moderation queue: open reports on its discussions. */
export async function openReportsOf(
  groupId: string,
): Promise<ReadResult<readonly DiscussionReportView[]>> {
  const page = await parsed(
    `${groupPath(groupId)}/discussion-reports`,
    z.object({ items: z.array(DiscussionReportSchema) }).strict(),
  );
  return page.ok ? { ok: true, data: page.data.items } : page;
}

const BoardSchema = z
  .object({ items: z.array(DiscussionSchema), total: z.int(), sort: DiscussionSortSchema })
  .strict();

/** The board as a moderator sees it — newest first, so a fresh problem is on top. */
export async function boardOf(groupId: string): Promise<ReadResult<z.infer<typeof BoardSchema>>> {
  return parsed(`${groupPath(groupId)}/discussions?sort=newest&limit=50`, BoardSchema);
}

/**
 * This group's sponsors, waiting ones included (P82b · §25 row 5).
 *
 * The organizer's list, which is not the visitor's: it carries the approval
 * state and the administrator's note, because a rejection nobody can read is a
 * logo that silently never appears. `removed` rows are not in it — the API
 * hides its own tombstones here.
 */
export async function sponsorsOf(groupId: string): Promise<ReadResult<readonly Sponsor[]>> {
  const list = await parsed(`${groupPath(groupId)}/sponsors`, SponsorListSchema);
  return list.ok ? { ok: true, data: list.data.items } : list;
}
