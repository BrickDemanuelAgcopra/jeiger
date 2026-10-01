/**
 * §40 Enterprise & Networks ▸ Pro Networks and ▸ Segments, and feature map
 * §27 row 3's form-builder column — the pure vocabulary (P100g · `NET-1`).
 *
 * Not `server-only`, so `test/unit/network-consoles.test.ts` can hold every
 * table here to the shipped catalogues in both directions: a decision the
 * contracts add, a config row renamed, a rule kind added — each fails there
 * rather than drawing a control the API refuses or a row nobody can find.
 *
 * Three consoles, one shape (the P74 rule): **explained, then edited through
 * the editor that already owns it**. The only decision any of them makes is a
 * network's approval; everything else is a flag, a feature key or a config row
 * with an audited editor already.
 */

import {
  NETWORK_DECISION_SOURCES,
  NETWORK_DECISION_TARGETS,
  NETWORK_DECISIONS,
  NETWORK_STATUSES,
  SEGMENT_RULE_KINDS,
  SEGMENT_SUBJECT_TYPES,
  type ConfigKey,
  type FeatureKey,
  type FlagKey,
  type NetworkDecision,
  type NetworkStatus,
  type SegmentRule,
  type SegmentRuleKind,
  type SegmentSubjectType,
} from '@jeiger/contracts';

export const PRO_NETWORKS_PATH = '/enterprise-networks/pro-networks';
export const SEGMENTS_PATH = '/enterprise-networks/segments';

/** One network's page. */
export function networkPath(networkId: string): string {
  return `${PRO_NETWORKS_PATH}/${encodeURIComponent(networkId)}`;
}

/* --------------------------------------------------------------- the queue */

/**
 * The queue's tabs. `pending` first because it is the worklist; `all` last
 * because it is a search, not a queue. Every status has a tab, so a network
 * is never only findable by its URL.
 */
export const NETWORK_QUEUES = [
  { id: 'pending', label: 'Waiting for a decision', status: 'pending' },
  { id: 'approved', label: 'Approved', status: 'approved' },
  { id: 'suspended', label: 'Suspended', status: 'suspended' },
  { id: 'rejected', label: 'Rejected', status: 'rejected' },
  { id: 'closed', label: 'Closed by its admins', status: 'closed' },
  { id: 'all', label: 'All', status: undefined },
] as const satisfies readonly {
  readonly id: string;
  readonly label: string;
  readonly status: NetworkStatus | undefined;
}[];

export type NetworkQueueId = (typeof NETWORK_QUEUES)[number]['id'];

/** A hand-edited `?queue=` narrows to the worklist, never to an error. */
export function networkQueueOf(value: string | undefined): (typeof NETWORK_QUEUES)[number] {
  return NETWORK_QUEUES.find((queue) => queue.id === value) ?? NETWORK_QUEUES[0];
}

/** What each status means to the people running the network — the page says it beside the badge. */
export const NETWORK_STATUS_MEANING: Readonly<Record<NetworkStatus, string>> = {
  pending:
    'Founded and waiting for a decision. Its admins may shape the profile and invite groups; nobody else sees it, and its admins reach none of its groups yet.',
  approved:
    'Live: its page is public, and its admins hold their organizer verbs at every active group in it.',
  rejected: 'Refused. Final — its admins cannot reopen it, and its URL stays taken.',
  suspended:
    'Stopped by an administrator. Its admins reach none of its groups until it is reinstated; nothing else about it changes.',
  closed: 'Ended by its own admins, which let every group go. Final; its URL stays taken.',
};

export function networkStatusTone(
  status: NetworkStatus,
): 'success' | 'warning' | 'danger' | 'neutral' {
  switch (status) {
    case 'approved':
      return 'success';
    case 'pending':
      return 'warning';
    case 'suspended':
    case 'rejected':
      return 'danger';
    case 'closed':
      return 'neutral';
  }
}

/* ------------------------------------------------------------ the decision */

export const NETWORK_DECISION_LABELS: Readonly<Record<NetworkDecision, string>> = {
  approve: 'Approve',
  reject: 'Reject',
  suspend: 'Suspend',
  reinstate: 'Reinstate',
};

/**
 * The decisions a network in `status` may be given — derived from the
 * contracts' source table, never restated, so a status the API adds cannot
 * leave a button it refuses.
 */
export function networkDecisionsFrom(status: NetworkStatus): readonly NetworkDecision[] {
  return NETWORK_DECISIONS.filter((decision) =>
    NETWORK_DECISION_SOURCES[decision].includes(status),
  );
}

/**
 * The outcome a decision redirects with, read back from a closed list — never
 * echoed raw (the P52 rule). The value is the status the network landed in.
 */
export function decidedOf(value: string | undefined): NetworkStatus | undefined {
  const decided = NETWORK_STATUSES.find((status) => status === value);
  return decided !== undefined && Object.values(NETWORK_DECISION_TARGETS).includes(decided)
    ? decided
    : undefined;
}

/** The redirect after a decision: the network's own page, saying what it now is. */
export function decidedHref(networkId: string, decision: NetworkDecision): string {
  return `${networkPath(networkId)}?decided=${NETWORK_DECISION_TARGETS[decision]}`;
}

/* ------------------------------------------- the switches each console reads */

/** A switch an operator flips elsewhere, and what it decides. */
export interface ExplainedSwitch<K extends string> {
  readonly key: K;
  readonly decides: string;
}

/** §27 row 2's "entitlement": who may found one, and run a cross-group event. */
export const PRO_NETWORK_FLAGS = [
  {
    key: 'pro_networks',
    decides:
      'Whether anybody may found a network at all. Off refuses every founding at can()’s flag step; networks already founded keep working.',
  },
  {
    key: 'network_events',
    decides: 'Whether a network’s admins may create an event run across several of its groups.',
  },
] as const satisfies readonly ExplainedSwitch<FlagKey>[];

export const PRO_NETWORK_FEATURES = [
  {
    key: 'network.create',
    decides:
      'Founding a network — a cell on the business and organizer plans. Without it, founding is refused at can()’s plan step even with the flag on.',
  },
  {
    key: 'event.create.network',
    decides: 'Creating a network (cross-group) event — an organizer plan cell.',
  },
] as const satisfies readonly ExplainedSwitch<FeatureKey>[];

/** §27 row 2's "limits". "Unlimited groups" is the row's own words, so there is no group cap. */
export const PRO_NETWORK_KEYS = ['network.admins_max'] as const satisfies readonly ConfigKey[];

/** §27 row 3 / §32: the segment builder's Super Admin side. */
export const SEGMENT_FLAGS = [
  {
    key: 'broadcast_segments',
    decides:
      'Whether organizers may save, change, count or send to a segment. Off still lists and deletes saved ones; a campaign to a segment is refused.',
  },
  {
    key: 'organizer_broadcasts',
    decides: 'Whether organizers may broadcast at all — a campaign to a segment is a broadcast.',
  },
] as const satisfies readonly ExplainedSwitch<FlagKey>[];

export const SEGMENT_KEYS = [
  'broadcast.segments_max_per_subject',
] as const satisfies readonly ConfigKey[];

/**
 * §27 row 3's form-builder column, row by row: field types, max questions,
 * sensitive-field restrictions, retention, export/consent permissions — and
 * the two length bounds and the sweep's schedule that the same rules read.
 * Drawn on RSVPs & Attendance ▸ RSVPs, where the answers are.
 */
export const FORM_BUILDER_KEYS = [
  'rsvp.form_field_types',
  'rsvp.max_questions',
  'rsvp.question_max_length',
  'rsvp.answer_max_length',
  'rsvp.form_sensitive_fields',
  'rsvp.answers_export',
  'rsvp.answer_retention_days',
  'rsvp.answer_retention_cron',
] as const satisfies readonly ConfigKey[];

export const FORM_BUILDER_FLAGS = [
  {
    key: 'registration_form_builder',
    decides:
      'Off holds every form to the four question types P48 could ask (short text, long text, single choice, yes/no); questions already saved still read.',
  },
] as const satisfies readonly ExplainedSwitch<FlagKey>[];

export const FORM_BUILDER_FEATURES = [
  {
    key: 'registration.forms',
    decides:
      'Anything past one plain text question — an organizer plan cell, asked when the form is saved.',
  },
] as const satisfies readonly ExplainedSwitch<FeatureKey>[];

/* ---------------------------------------------------------------- segments */

export const SEGMENT_SUBJECT_LABELS: Readonly<Record<SegmentSubjectType, string>> = {
  group: 'Group',
  network: 'Pro Network',
};

/** A hand-edited `?subject=` is "every subject", never an error. */
export function segmentSubjectOf(value: string | undefined): SegmentSubjectType | undefined {
  return SEGMENT_SUBJECT_TYPES.find((type) => type === value);
}

export const SEGMENT_RULE_LABELS: Readonly<Record<SegmentRuleKind, string>> = {
  group: 'In one of the network’s groups',
  joined_within: 'New to the subject',
  attended: 'Checked in recently',
  rsvp_status: 'Answered one event',
  topics: 'Shares a public interest',
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * One rule as a sentence. Counts, never the ids themselves: a group or an
 * event a segment names is the organizer's, and this list is about what the
 * platform lets people say, not about who they said it of.
 */
export function segmentRuleSummary(rule: SegmentRule): string {
  switch (rule.kind) {
    case 'group':
      return `${SEGMENT_RULE_LABELS.group}: ${plural(rule.groupIds.length, 'group')} picked`;
    case 'joined_within':
      return `${SEGMENT_RULE_LABELS.joined_within}: joined within ${plural(rule.days, 'day')}`;
    case 'attended':
      return `${SEGMENT_RULE_LABELS.attended}: within ${plural(rule.withinDays, 'day')}`;
    case 'rsvp_status':
      return `${SEGMENT_RULE_LABELS.rsvp_status}: ${rule.statuses.join(', ')}`;
    case 'topics':
      return `${SEGMENT_RULE_LABELS.topics}: ${rule.interests.join(', ')}`;
  }
}

/** Every kind in the contracts' order — the vocabulary panel lists them all. */
export const SEGMENT_RULE_ORDER: readonly SegmentRuleKind[] = SEGMENT_RULE_KINDS;

/** Where a segment's subject is read on this console: a network's page, or a group's. */
export function segmentSubjectPath(type: SegmentSubjectType, id: string): string {
  return type === 'network' ? networkPath(id) : `/groups/all/${encodeURIComponent(id)}`;
}

/** The segments list, one filter at a time — the network page links its own. */
export function segmentsHref(params: {
  readonly subject?: SegmentSubjectType | undefined;
  readonly subjectId?: string | undefined;
  readonly cursor?: string | undefined;
}): string {
  const search = new URLSearchParams();
  if (params.subject !== undefined) search.set('subject', params.subject);
  if (params.subjectId !== undefined) search.set('subjectId', params.subjectId);
  if (params.cursor !== undefined) search.set('cursor', params.cursor);
  const query = search.toString();
  return query === '' ? SEGMENTS_PATH : `${SEGMENTS_PATH}?${query}`;
}
