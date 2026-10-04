/**
 * System ▸ Experiments' vocabulary (TASK-105d · `FLAG-1`): every control is
 * the contracts' transition table, swept over every state × action in both
 * directions; the share boxes round-trip to whole basis points; an
 * unmeasured rate is a dash; and the lookup reads only what the API accepts.
 */

import {
  EXPERIMENT_ACTIONS,
  EXPERIMENT_EXCLUSIONS,
  EXPERIMENT_STATES,
  EXPERIMENT_SURFACES,
  ExperimentVariantsSchema,
  experimentTransition,
  type Experiment,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  EXCLUSION_LABELS,
  EXPERIMENT_ACTION_LABELS,
  EXPERIMENT_OUTCOMES,
  EXPERIMENT_OUTCOME_COPY,
  OUTCOME_OF_ACTION,
  assignmentQueryOf,
  bpsText,
  defaultSharePercent,
  editableFieldsFor,
  experimentActionsFor,
  experimentDeletable,
  experimentErrorPath,
  experimentOutcomeOf,
  liveExperimentOn,
  rateText,
  surfaceVariants,
  variantsFromBoxes,
} from '@/lib/experiment-consoles';

const USER = '11111111-1111-4111-8111-111111111111';

function experiment(overrides: Partial<Experiment>): Experiment {
  return {
    key: 'run_one',
    surface: 'liked_you_layout',
    flag: 'liked_you',
    name: 'Run one',
    description: null,
    state: 'draft',
    variants: [
      { key: 'grid', weightBps: 5000 },
      { key: 'list', weightBps: 5000 },
    ],
    control: 'grid',
    audience: {},
    trafficPct: 100,
    goal: 'match.created',
    winner: null,
    startedAt: null,
    endedAt: null,
    createdAt: '2026-10-04T00:00:00.000Z',
    updatedAt: '2026-10-04T00:00:00.000Z',
    ...overrides,
  };
}

describe('the controls are the transition table', () => {
  it.each(EXPERIMENT_STATES)('offers from %s exactly the actions the service allows', (state) => {
    for (const action of EXPERIMENT_ACTIONS) {
      expect(experimentActionsFor(state).includes(action), `${state} × ${action}`).toBe(
        experimentTransition(state, action) !== undefined,
      );
    }
  });

  it('labels every action and lands every action on an outcome the page reads', () => {
    expect(Object.keys(EXPERIMENT_ACTION_LABELS).toSorted()).toEqual(
      [...EXPERIMENT_ACTIONS].toSorted(),
    );
    for (const action of EXPERIMENT_ACTIONS) {
      expect(EXPERIMENT_OUTCOMES).toContain(OUTCOME_OF_ACTION[action]);
    }
    expect(Object.keys(EXPERIMENT_OUTCOME_COPY).toSorted()).toEqual(
      [...EXPERIMENT_OUTCOMES].toSorted(),
    );
  });

  it('edits the arms only as a draft, nothing once concluded, and deletes only a draft', () => {
    expect(editableFieldsFor('draft')).toEqual({ definition: true, arms: true });
    expect(editableFieldsFor('running')).toEqual({ definition: true, arms: false });
    expect(editableFieldsFor('paused')).toEqual({ definition: true, arms: false });
    expect(editableFieldsFor('concluded')).toEqual({ definition: false, arms: false });
    expect(EXPERIMENT_STATES.filter(experimentDeletable)).toEqual(['draft']);
  });

  it('reads ?done= through the closed list only', () => {
    expect(experimentOutcomeOf('started')).toBe('started');
    expect(experimentOutcomeOf('<script>')).toBeUndefined();
    expect(experimentOutcomeOf(['started'])).toBeUndefined();
  });
});

describe('the lookup and the results', () => {
  it('words every exclusion the API can answer, and nothing else', () => {
    expect(Object.keys(EXCLUSION_LABELS).toSorted()).toEqual([...EXPERIMENT_EXCLUSIONS].toSorted());
  });

  it('draws an unmeasured rate as a dash, never 0%', () => {
    expect(rateText(null)).toBe('—');
    expect(rateText(0)).toBe('0.0%');
    expect(rateText(0.256)).toBe('25.6%');
    expect(bpsText(5000)).toBe('50%');
    expect(bpsText(3333)).toBe('33.33%');
  });

  it('reads a lookup only once an id is given, upper-cases the country and names a bad box', () => {
    expect(assignmentQueryOf({})).toEqual({ kind: 'none' });
    expect(assignmentQueryOf({ userId: '  ' })).toEqual({ kind: 'none' });
    expect(assignmentQueryOf({ userId: USER, country: 'us', city: '', platform: 'web' })).toEqual({
      kind: 'query',
      query: { userId: USER, country: 'US', platform: 'web' },
    });
    expect(assignmentQueryOf({ userId: 'nope' }).kind).toBe('invalid');
    expect(assignmentQueryOf({ userId: USER, platform: 'tv' }).kind).toBe('invalid');
  });

  it('finds the experiment holding a surface — running or paused, never a draft or a concluded one', () => {
    const rows = [
      experiment({ key: 'old', state: 'concluded' }),
      experiment({ key: 'next', state: 'draft' }),
      experiment({ key: 'live', state: 'paused' }),
    ];
    expect(liveExperimentOn(rows, 'liked_you_layout')?.key).toBe('live');
    expect(liveExperimentOn(rows, 'bee_pilot')).toBeUndefined();
  });
});

describe('the share boxes', () => {
  it('turns percentages into whole basis points, a blank box leaving its variant out', () => {
    expect(
      variantsFromBoxes([
        ['grid', '12.5'],
        ['list', '87.5'],
        ['other', ''],
      ]),
    ).toEqual({
      variants: [
        { key: 'grid', weightBps: 1250 },
        { key: 'list', weightBps: 8750 },
      ],
      invalid: [],
    });
  });

  it('names a box that is not a whole number of basis points', () => {
    expect(
      variantsFromBoxes([
        ['grid', '33.333'],
        ['list', 'many'],
      ]).invalid,
    ).toEqual(['grid', 'list']);
  });

  it.each([2, 3, 4, 5])('splits %i variants evenly into a set the schema accepts', (count) => {
    const keys = Array.from({ length: count }, (_, index) => `v${index}`);
    const { variants } = variantsFromBoxes(
      keys.map((key, index) => [key, defaultSharePercent(count, index)] as const),
    );
    expect(ExperimentVariantsSchema.safeParse(variants).success).toBe(true);
  });

  it('draws boxes for exactly the surface’s variants, control first', () => {
    for (const definition of EXPERIMENT_SURFACES) {
      expect(surfaceVariants(definition.key)).toEqual(definition.variants);
    }
  });

  it('lands a refusal on the control that holds it', () => {
    expect(experimentErrorPath('variants.1.weightBps')).toBe('variants');
    expect(experimentErrorPath('variants')).toBe('variants');
    expect(experimentErrorPath('audience.countries.0')).toBe('audience');
    expect(experimentErrorPath('trafficPct')).toBe('trafficPct');
  });
});
