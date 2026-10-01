/**
 * The broadcast composers' control names and download links (P88d · `NOT-1`;
 * the network's P100i), named once so the composer that writes them and the
 * action that reads them cannot disagree. Pure — imported by a Client
 * Component, the actions and the tests.
 *
 * Two console subjects compose here: a group (P88d) and a Pro Network (P100b's
 * `network` subject). The subject's id rides in a field named after its type,
 * so an action bound to one subject never reads the other's id.
 */

import { groupConsolePath } from '@/lib/group-nav';
import { networkConsolePath } from '@/lib/network-nav';

/** The subjects this console composes for — `BROADCAST_SUBJECT_TYPES` less `event` (the web app's). */
export type ConsoleBroadcastSubjectType = 'group' | 'network';

export interface ConsoleBroadcastSubject {
  readonly type: ConsoleBroadcastSubjectType;
  readonly id: string;
}

export const BROADCAST_FIELDS = {
  groupId: 'groupId',
  networkId: 'networkId',
  audience: 'audience',
  userIds: 'userIds',
  /** The saved segment a `segment` audience names — `SEGMENT_FIELDS.segmentId`'s name too. */
  segmentId: 'segmentId',
  title: 'title',
  body: 'body',
  idempotencyKey: 'idempotencyKey',
} as const;

/** The hidden field each subject's id is posted in. */
export const SUBJECT_ID_FIELD: Readonly<Record<ConsoleBroadcastSubjectType, string>> = {
  group: BROADCAST_FIELDS.groupId,
  network: BROADCAST_FIELDS.networkId,
};

/** The query the page reads after a send, marking the new campaign. */
export const BROADCAST_SENT_PARAM = 'sent';

/** The CSV relay for the subject's members (`GET /broadcasts/audience/export`). */
export function membersExportHref(subject: ConsoleBroadcastSubject): string {
  return `/api/broadcasts/export?${new URLSearchParams({ [SUBJECT_ID_FIELD[subject.type]]: subject.id }).toString()}`;
}

/** The console section itself. */
export function broadcastsPath(subject: ConsoleBroadcastSubject): string {
  return subject.type === 'group'
    ? groupConsolePath(subject.id, 'broadcasts')
    : networkConsolePath(subject.id, 'broadcasts');
}

/** The `messages/` namespace a subject's composer and history are worded from. */
export function broadcastMessages(type: ConsoleBroadcastSubjectType): string {
  return type === 'group' ? 'groups.broadcasts' : 'networks.broadcasts';
}
