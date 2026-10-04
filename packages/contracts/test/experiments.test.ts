import { describe, expect, it } from 'vitest';

import {
  EXPERIMENT_ACTIONS,
  EXPERIMENT_STATES,
  EXPERIMENT_SURFACES,
  ExperimentAssignmentsSchema,
  ExperimentInputSchema,
  ExperimentResultsSchema,
  ExperimentTransitionInputSchema,
  assignExperimentVariant,
  experimentControl,
  experimentTransition,
  experimentUpdateIssues,
  type ExperimentAction,
  type ExperimentState,
} from '../src/experiments.js';
import { FLAG_KEYS } from '../src/flag-keys.js';

const draft = {
  key: 'liked_you_layout_2026_10',
  surface: 'liked_you_layout',
  name: 'Grid or list',
  variants: [
    { key: 'grid', weightBps: 5_000 },
    { key: 'list', weightBps: 5_000 },
  ],
  trafficPct: 50,
  goal: 'match.created',
} as const;

describe('catalogue', () => {
  it('names the three example surfaces of feature map §37', () => {
    expect(EXPERIMENT_SURFACES.map((surface) => surface.key)).toEqual([
      'bee_pilot',
      'suggest_a_date',
      'liked_you_layout',
    ]);
  });

  it('runs each surface inside a catalogued flag', () => {
    const flags = new Set<string>(FLAG_KEYS.map((flag) => flag.key));
    for (const surface of EXPERIMENT_SURFACES) expect(flags.has(surface.flag)).toBe(true);
  });

  it('gives every surface distinct variants and the first as control', () => {
    for (const surface of EXPERIMENT_SURFACES) {
      expect(new Set(surface.variants).size).toBe(surface.variants.length);
      expect(experimentControl(surface.key)).toBe(surface.variants[0]);
    }
    expect(experimentControl('bee_pilot')).toBe('swipe');
  });
});

describe('the state machine', () => {
  const expected: Record<ExperimentState, Partial<Record<ExperimentAction, ExperimentState>>> = {
    draft: { start: 'running' },
    running: { pause: 'paused', conclude: 'concluded' },
    paused: { resume: 'running', conclude: 'concluded' },
    concluded: {},
  };

  for (const state of EXPERIMENT_STATES) {
    for (const action of EXPERIMENT_ACTIONS) {
      const to = expected[state][action];
      it(`${state} --${action}--> ${to ?? 'refused'}`, () => {
        expect(experimentTransition(state, action)).toBe(to);
      });
    }
  }
});

describe('ExperimentInputSchema', () => {
  it('accepts a draft and defaults the audience and description', () => {
    const parsed = ExperimentInputSchema.parse(draft);
    expect(parsed.audience).toEqual({});
    expect(parsed.description).toBeNull();
  });

  it('refuses a variant the surface does not know', () => {
    const result = ExperimentInputSchema.safeParse({
      ...draft,
      variants: [
        { key: 'grid', weightBps: 5_000 },
        { key: 'carousel', weightBps: 5_000 },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['variants', 1, 'key']);
  });

  it('refuses an experiment without the control', () => {
    const result = ExperimentInputSchema.safeParse({
      ...draft,
      surface: 'bee_pilot',
      variants: [
        { key: 'bee', weightBps: 10_000 },
        { key: 'bee', weightBps: 0 },
      ],
      goal: null,
    });
    expect(result.success).toBe(false);
  });

  it('refuses shares that do not add up to 100%', () => {
    const result = ExperimentInputSchema.safeParse({
      ...draft,
      variants: [
        { key: 'grid', weightBps: 5_000 },
        { key: 'list', weightBps: 4_999 },
      ],
    });
    expect(result.success).toBe(false);
  });

  it('refuses a goal the surface cannot count', () => {
    const result = ExperimentInputSchema.safeParse({ ...draft, goal: 'event.sent' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['goal']);
  });

  it('refuses an uncatalogued surface and an unknown field', () => {
    expect(ExperimentInputSchema.safeParse({ ...draft, surface: 'home_feed' }).success).toBe(false);
    expect(ExperimentInputSchema.safeParse({ ...draft, extra: 1 }).success).toBe(false);
  });

  it('says the same things about an update', () => {
    expect(
      experimentUpdateIssues('liked_you_layout', {
        name: 'x',
        description: null,
        variants: [
          { key: 'list', weightBps: 5_000 },
          { key: 'stack', weightBps: 5_000 },
        ],
        audience: {},
        trafficPct: 10,
        goal: 'event.sent',
      }),
    ).toHaveLength(3);
  });
});

describe('ExperimentTransitionInputSchema', () => {
  it('takes a winner only when concluding', () => {
    expect(
      ExperimentTransitionInputSchema.safeParse({ action: 'conclude', winner: 'list' }).success,
    ).toBe(true);
    expect(
      ExperimentTransitionInputSchema.safeParse({ action: 'pause', winner: 'list' }).success,
    ).toBe(false);
  });
});

describe('assignExperimentVariant', () => {
  const variants = [
    { key: 'grid', weightBps: 2_500 },
    { key: 'dead', weightBps: 0 },
    { key: 'list', weightBps: 7_500 },
  ];

  it('lays the shares end to end', () => {
    expect(assignExperimentVariant(0, variants)).toBe('grid');
    expect(assignExperimentVariant(2_499, variants)).toBe('grid');
    expect(assignExperimentVariant(2_500, variants)).toBe('list');
    expect(assignExperimentVariant(9_999, variants)).toBe('list');
  });

  it('never assigns a variant weighted 0', () => {
    for (let bucket = 0; bucket < 10_000; bucket += 1) {
      expect(assignExperimentVariant(bucket, variants)).not.toBe('dead');
    }
  });
});

describe('the consumer and results shapes', () => {
  it('answers every surface, a variant or null', () => {
    expect(
      ExperimentAssignmentsSchema.safeParse({
        assignments: { bee_pilot: null, suggest_a_date: 'shown', liked_you_layout: null },
      }).success,
    ).toBe(true);
    expect(
      ExperimentAssignmentsSchema.safeParse({ assignments: { bee_pilot: null } }).success,
    ).toBe(false);
  });

  it('allows a null rate for an arm nobody saw', () => {
    expect(
      ExperimentResultsSchema.safeParse({
        key: 'bee_pilot_1',
        surface: 'bee_pilot',
        state: 'running',
        goal: 'match.created',
        control: 'swipe',
        startedAt: '2026-10-03T10:00:00.000Z',
        endedAt: null,
        variants: [
          { variant: 'swipe', weightBps: 5_000, exposed: 0, converted: 0, conversionRate: null },
        ],
      }).success,
    ).toBe(true);
  });
});
