/**
 * The Pro Networks, Segments and registration-form consoles explain real
 * rules (P100g · `NET-1`).
 *
 * Each table in `lib/network-consoles.ts` is held to the shipped catalogue in
 * both directions: a decision button the API refuses, a status with no tab, a
 * config row §27 row 3 adds that no console shows, or a rule kind with no
 * sentence each fails here.
 */

import {
  CONFIG_KEYS,
  FEATURE_KEYS,
  FLAG_KEYS,
  NETWORK_DECISION_SOURCES,
  NETWORK_DECISIONS,
  NETWORK_STATUSES,
  SEGMENT_RULE_KINDS,
  SegmentRuleSchema,
  type SegmentRule,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  FORM_BUILDER_FEATURES,
  FORM_BUILDER_FLAGS,
  FORM_BUILDER_KEYS,
  NETWORK_DECISION_LABELS,
  NETWORK_QUEUES,
  NETWORK_STATUS_MEANING,
  PRO_NETWORK_FEATURES,
  PRO_NETWORK_FLAGS,
  PRO_NETWORK_KEYS,
  PRO_NETWORKS_PATH,
  SEGMENT_FLAGS,
  SEGMENT_KEYS,
  SEGMENT_RULE_LABELS,
  SEGMENT_RULE_ORDER,
  SEGMENTS_PATH,
  decidedHref,
  decidedOf,
  networkDecisionsFrom,
  networkPath,
  networkQueueOf,
  segmentRuleSummary,
  segmentSubjectOf,
  segmentSubjectPath,
  segmentsHref,
} from '@/lib/network-consoles';
import { navNodeAt } from '@/lib/nav';

const NETWORK = 'eeeeeeee-0000-4000-8000-000000000001';
const GROUP = 'bbbbbbbb-0000-4000-8000-000000000001';
const EVENT = 'cccccccc-0000-4000-8000-000000000001';

describe('the approval queue', () => {
  it('gives every status a tab, and the worklist first', () => {
    const statuses = NETWORK_QUEUES.flatMap((queue) =>
      queue.status === undefined ? [] : [queue.status],
    );
    expect(statuses.toSorted()).toEqual([...NETWORK_STATUSES].toSorted());
    expect(NETWORK_QUEUES[0].status).toBe('pending');
    expect(NETWORK_QUEUES.at(-1)?.status).toBeUndefined();
  });

  it('reads a hand-edited queue as the worklist', () => {
    expect(networkQueueOf(undefined).id).toBe('pending');
    expect(networkQueueOf('nonsense').id).toBe('pending');
    expect(networkQueueOf('suspended').status).toBe('suspended');
    expect(networkQueueOf('all').status).toBeUndefined();
  });

  it('explains every status', () => {
    for (const status of NETWORK_STATUSES) {
      expect(NETWORK_STATUS_MEANING[status].length, status).toBeGreaterThan(0);
    }
  });
});

describe('the decision', () => {
  it.each(NETWORK_STATUSES)('offers a %s network exactly what the API accepts', (status) => {
    const offered = networkDecisionsFrom(status);
    for (const decision of NETWORK_DECISIONS) {
      expect(offered.includes(decision), `${decision} from ${status}`).toBe(
        NETWORK_DECISION_SOURCES[decision].includes(status),
      );
    }
  });

  it('offers nothing on a final network, and labels every decision', () => {
    expect(networkDecisionsFrom('rejected')).toEqual([]);
    expect(networkDecisionsFrom('closed')).toEqual([]);
    expect(networkDecisionsFrom('pending')).toEqual(['approve', 'reject']);
    for (const decision of NETWORK_DECISIONS) {
      expect(NETWORK_DECISION_LABELS[decision].length).toBeGreaterThan(0);
    }
  });

  it('redirects to the network with the status it landed in, read back from a closed list', () => {
    expect(decidedHref(NETWORK, 'approve')).toBe(
      `${PRO_NETWORKS_PATH}/${NETWORK}?decided=approved`,
    );
    expect(decidedHref(NETWORK, 'reinstate')).toBe(
      `${PRO_NETWORKS_PATH}/${NETWORK}?decided=approved`,
    );
    for (const decision of NETWORK_DECISIONS) {
      const landed = new URL(decidedHref(NETWORK, decision), 'https://x').searchParams.get(
        'decided',
      );
      expect(decidedOf(landed ?? undefined), decision).toBe(landed);
    }
    // Not a decision's outcome: `pending` and `closed` are never decided here.
    expect(decidedOf('pending')).toBeUndefined();
    expect(decidedOf('closed')).toBeUndefined();
    expect(decidedOf('<script>')).toBeUndefined();
    expect(decidedOf(undefined)).toBeUndefined();
  });
});

describe('the switches each console explains', () => {
  const configKeys = new Set<string>(CONFIG_KEYS.map((entry) => entry.key));
  const flags = new Map(FLAG_KEYS.map((entry) => [entry.key as string, entry]));
  const features = new Set<string>(FEATURE_KEYS);

  it('names only catalogued rows, flags and plan cells', () => {
    for (const key of [...PRO_NETWORK_KEYS, ...SEGMENT_KEYS, ...FORM_BUILDER_KEYS]) {
      expect(configKeys.has(key), key).toBe(true);
    }
    for (const { key } of [...PRO_NETWORK_FLAGS, ...SEGMENT_FLAGS, ...FORM_BUILDER_FLAGS]) {
      expect(flags.has(key), key).toBe(true);
    }
    for (const { key } of [...PRO_NETWORK_FEATURES, ...FORM_BUILDER_FEATURES]) {
      expect(features.has(key), key).toBe(true);
    }
  });

  it('pairs each network flag with the plan cell it gates, as can() asks them', () => {
    expect(flags.get('pro_networks')?.gates).toContain('network.create');
    expect(flags.get('network_events')?.gates).toContain('event.create.network');
  });

  it('gives every config row one home', () => {
    const all = [...PRO_NETWORK_KEYS, ...SEGMENT_KEYS, ...FORM_BUILDER_KEYS];
    expect(all.length).toBe(new Set(all).size);
  });

  it('shows every row §27’s Pro Network and form-builder rows catalogue, so none is unexplained', () => {
    const shown = new Set<string>([...PRO_NETWORK_KEYS, ...SEGMENT_KEYS, ...FORM_BUILDER_KEYS]);
    const catalogued = CONFIG_KEYS.filter(
      (entry) =>
        entry.key.startsWith('network.') ||
        (entry.key.startsWith('rsvp.') && entry.source.includes('§27 row 3')) ||
        entry.key.startsWith('rsvp.answer_retention') ||
        entry.key === 'broadcast.segments_max_per_subject',
    ).map((entry) => entry.key);
    expect(catalogued.length).toBeGreaterThan(5);
    expect(catalogued.filter((key) => !shown.has(key))).toEqual([]);
  });
});

describe('segments', () => {
  const examples: Record<SegmentRule['kind'], SegmentRule> = {
    group: { kind: 'group', groupIds: [GROUP] },
    joined_within: { kind: 'joined_within', days: 30 },
    attended: { kind: 'attended', withinDays: 1 },
    rsvp_status: { kind: 'rsvp_status', eventId: EVENT, statuses: ['going', 'waitlist'] },
    topics: { kind: 'topics', interests: ['hiking'] },
  };

  it('labels every rule kind, in the contracts’ order', () => {
    expect(SEGMENT_RULE_ORDER).toEqual(SEGMENT_RULE_KINDS);
    expect(Object.keys(SEGMENT_RULE_LABELS).toSorted()).toEqual([...SEGMENT_RULE_KINDS].toSorted());
  });

  it.each(SEGMENT_RULE_KINDS)('says what a %s rule asks, without the ids it picks', (kind) => {
    const rule = SegmentRuleSchema.parse(examples[kind]);
    const sentence = segmentRuleSummary(rule);
    expect(sentence.startsWith(SEGMENT_RULE_LABELS[kind])).toBe(true);
    expect(sentence).not.toContain(GROUP);
    expect(sentence).not.toContain(EVENT);
  });

  it('counts in words a person reads', () => {
    expect(segmentRuleSummary(examples.group)).toContain('1 group picked');
    expect(segmentRuleSummary(examples.attended)).toContain('within 1 day');
    expect(segmentRuleSummary(examples.joined_within)).toContain('30 days');
    expect(segmentRuleSummary(examples.rsvp_status)).toContain('going, waitlist');
  });

  it('links a subject to its own page on this console', () => {
    expect(segmentSubjectPath('network', NETWORK)).toBe(networkPath(NETWORK));
    expect(segmentSubjectPath('group', GROUP)).toBe(`/groups/all/${GROUP}`);
  });

  it('reads a hand-edited subject filter as every subject', () => {
    expect(segmentSubjectOf('network')).toBe('network');
    expect(segmentSubjectOf('event')).toBeUndefined();
    expect(segmentSubjectOf(undefined)).toBeUndefined();
  });

  it('builds the list’s filters and pages', () => {
    expect(segmentsHref({})).toBe(SEGMENTS_PATH);
    expect(segmentsHref({ subject: 'network', subjectId: NETWORK, cursor: 'c|d' })).toBe(
      `${SEGMENTS_PATH}?subject=network&subjectId=${NETWORK}&cursor=c%7Cd`,
    );
  });
});

describe('the §40 nodes', () => {
  it('are built, on the read every route they call asks', () => {
    for (const path of [PRO_NETWORKS_PATH, SEGMENTS_PATH]) {
      const node = navNodeAt(path);
      expect(node?.built, path).toBe(true);
      expect(node?.task).toBe('TASK-100g');
      expect(node?.permission).toBe('permission.enterprise.read');
    }
  });
});
