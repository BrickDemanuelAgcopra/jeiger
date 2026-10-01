/**
 * The saved-segment vocabulary (P100e · TASK-100e; ADR-140): what a definition
 * may say, and the problems that can be judged without a database.
 */

import { describe, expect, it } from 'vitest';

import {
  SEGMENT_RULE_KINDS,
  SEGMENT_RULES_BY_SUBJECT,
  SEGMENT_SUBJECT_TYPES,
  SegmentCreateSchema,
  SegmentRuleSchema,
  SegmentRulesSchema,
  SegmentUpdateSchema,
  segmentRuleAllowed,
  segmentRulesProblems,
  BROADCAST_SUBJECT_TYPES,
  type SegmentRule,
} from '../src/index.js';

const ID = '4f6c1c9e-6f53-4d1b-9a55-0c9d1f0e2a11';
const OTHER = '5a7d2d0f-7a64-4e2c-8b66-1d0e2f1a3b22';

const EVERY_KIND: SegmentRule[] = [
  { kind: 'group', groupIds: [ID] },
  { kind: 'joined_within', days: 30 },
  { kind: 'attended', withinDays: 90 },
  { kind: 'rsvp_status', eventId: ID, statuses: ['going', 'waitlist'] },
  { kind: 'topics', interests: ['hiking', 'board_games'] },
];

describe('the vocabulary', () => {
  it('saves segments over memberships — a group or a network, both broadcast subjects', () => {
    expect(SEGMENT_SUBJECT_TYPES).toEqual(['group', 'network']);
    for (const subjectType of SEGMENT_SUBJECT_TYPES) {
      expect(BROADCAST_SUBJECT_TYPES).toContain(subjectType);
    }
  });

  it('gives every rule to a network, and all but `group` to a group', () => {
    expect([...SEGMENT_RULES_BY_SUBJECT.network].toSorted()).toEqual(
      [...SEGMENT_RULE_KINDS].toSorted(),
    );
    expect(segmentRuleAllowed('group', 'group')).toBe(false);
    for (const kind of SEGMENT_RULE_KINDS.filter((value) => value !== 'group')) {
      expect(segmentRuleAllowed('group', kind)).toBe(true);
    }
  });

  it('accepts one of each kind of rule', () => {
    expect(SegmentRulesSchema.parse(EVERY_KIND)).toEqual(EVERY_KIND);
    for (const rule of EVERY_KIND) expect(SegmentRuleSchema.parse(rule)).toEqual(rule);
  });

  it('refuses a kind twice — a rule lists its own alternatives', () => {
    const twice = [
      { kind: 'attended', withinDays: 30 },
      { kind: 'attended', withinDays: 90 },
    ];
    expect(SegmentRulesSchema.safeParse(twice).success).toBe(false);
  });

  it('refuses an empty definition, and a list that repeats itself', () => {
    expect(SegmentRulesSchema.safeParse([]).success).toBe(false);
    for (const rule of [
      { kind: 'group', groupIds: [ID, ID] },
      { kind: 'rsvp_status', eventId: ID, statuses: ['going', 'going'] },
      { kind: 'topics', interests: ['hiking', 'hiking'] },
    ]) {
      expect(SegmentRuleSchema.safeParse(rule).success).toBe(false);
    }
  });

  it('refuses what the vocabulary cannot say', () => {
    for (const rule of [
      { kind: 'joined_within', days: 0 },
      { kind: 'joined_within', days: 3_651 },
      { kind: 'joined_within', days: 1.5 },
      { kind: 'attended', withinDays: 30, extra: true },
      { kind: 'rsvp_status', eventId: ID, statuses: ['removed'] },
      { kind: 'rsvp_status', eventId: ID, statuses: [] },
      { kind: 'topics', interests: ['Hiking'] },
      { kind: 'topics', interests: [] },
      { kind: 'group', groupIds: ['not-an-id'] },
      { kind: 'age', min: 30 },
    ]) {
      expect(SegmentRuleSchema.safeParse(rule).success, JSON.stringify(rule)).toBe(false);
    }
  });
});

describe('segmentRulesProblems', () => {
  it('finds nothing wrong with a network’s full definition', () => {
    expect(segmentRulesProblems('network', EVERY_KIND)).toEqual([]);
  });

  it('names the rule a group cannot answer by its position', () => {
    expect(segmentRulesProblems('group', EVERY_KIND)).toEqual([
      expect.objectContaining({ field: 'rules.0', code: 'not_for_subject' }),
    ]);
  });
});

describe('the wire', () => {
  it('creates with a trimmed name, and refuses an unknown field', () => {
    const body = { subjectType: 'network', subjectId: ID, name: '  New ', rules: EVERY_KIND };
    expect(SegmentCreateSchema.parse(body).name).toBe('New');
    expect(SegmentCreateSchema.safeParse({ ...body, extra: 1 }).success).toBe(false);
    expect(SegmentCreateSchema.safeParse({ ...body, name: '   ' }).success).toBe(false);
    expect(SegmentCreateSchema.safeParse({ ...body, subjectType: 'event' }).success).toBe(false);
  });

  it('updates a name, rules or both — never nothing, never the subject', () => {
    expect(SegmentUpdateSchema.safeParse({ name: 'x' }).success).toBe(true);
    expect(SegmentUpdateSchema.safeParse({ rules: [EVERY_KIND[1]] }).success).toBe(true);
    expect(SegmentUpdateSchema.safeParse({}).success).toBe(false);
    expect(SegmentUpdateSchema.safeParse({ name: 'x', subjectId: OTHER }).success).toBe(false);
  });
});
