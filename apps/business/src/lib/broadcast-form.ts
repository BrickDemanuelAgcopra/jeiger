/**
 * The group composer's control names and download link (P88d · `NOT-1`),
 * named once so the composer that writes them and the action that reads them
 * cannot disagree. Pure — imported by a Client Component, the action and the
 * tests.
 */

import { groupConsolePath } from '@/lib/group-nav';

export const GROUP_BROADCAST_FIELDS = {
  groupId: 'groupId',
  audience: 'audience',
  userIds: 'userIds',
  title: 'title',
  body: 'body',
  idempotencyKey: 'idempotencyKey',
} as const;

/** The query the page reads after a send, marking the new campaign. */
export const GROUP_BROADCAST_SENT_PARAM = 'sent';

/** The CSV relay for the group's members (`GET /broadcasts/audience/export`). */
export function groupMembersExportHref(groupId: string): string {
  return `/api/broadcasts/export?${new URLSearchParams({ groupId }).toString()}`;
}

/** The console section itself. */
export function groupBroadcastsPath(groupId: string): string {
  return groupConsolePath(groupId, 'broadcasts');
}
