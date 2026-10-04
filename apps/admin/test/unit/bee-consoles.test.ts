/**
 * Dating ▸ Bee/Experiments' vocabulary (TASK-105d · `DATE-7`): the
 * questionnaire's controls are its transition table; the editor's text formats
 * round-trip through the contracts' write schema, a language with no box
 * included; and the readiness sentence names the first missing piece in fix
 * order — flag, invite list, experiment, questionnaire.
 */

import {
  BEE_QUESTION_ACTIONS,
  BEE_QUESTION_STATES,
  BeeQuestionInputSchema,
  beeQuestionTransition,
  type AdminBeeOverview,
  type BeeQuestion,
  type Experiment,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  BEE_OUTCOMES,
  BEE_OUTCOME_COPY,
  BEE_QUESTION_ACTION_LABELS,
  OUTCOME_OF_QUESTION_ACTION,
  beeOutcomeOf,
  beeQuestionActionsFor,
  beeQuestionDeletable,
  beeQuestionEditable,
  beeReadiness,
  countriesFromText,
  extraLocalesFromField,
  extraLocalesOf,
  optionsFromText,
  optionsText,
  promptFrom,
  questionErrorTarget,
  userIdsFromText,
} from '@/lib/bee-consoles';

const QUESTION: BeeQuestion = {
  key: 'weekend',
  kind: 'single',
  prompt: { en: 'Your weekend?', es: '¿Tu fin de semana?', fr: 'Ton week-end ?' },
  options: [
    { key: 'outdoors', labels: { en: 'Outdoors', es: 'Al aire libre', fr: 'Dehors' } },
    { key: 'home', labels: { en: 'At home' } },
  ],
  required: true,
  position: 10,
  state: 'live',
  publishedAt: '2026-10-04T00:00:00.000Z',
  retiredAt: null,
  createdAt: '2026-10-04T00:00:00.000Z',
  updatedAt: '2026-10-04T00:00:00.000Z',
};

describe('the questionnaire controls are its transition table', () => {
  it.each(BEE_QUESTION_STATES)('offers from %s exactly what the service allows', (state) => {
    for (const action of BEE_QUESTION_ACTIONS) {
      expect(beeQuestionActionsFor(state).includes(action), `${state} × ${action}`).toBe(
        beeQuestionTransition(state, action) !== undefined,
      );
    }
  });

  it('edits anything but a retired question and deletes only a draft', () => {
    expect(BEE_QUESTION_STATES.filter(beeQuestionEditable)).toEqual(['draft', 'live']);
    expect(BEE_QUESTION_STATES.filter(beeQuestionDeletable)).toEqual(['draft']);
  });

  it('labels every action and lands it on an outcome the page reads', () => {
    expect(Object.keys(BEE_QUESTION_ACTION_LABELS).toSorted()).toEqual(
      [...BEE_QUESTION_ACTIONS].toSorted(),
    );
    for (const action of BEE_QUESTION_ACTIONS) {
      expect(BEE_OUTCOMES).toContain(OUTCOME_OF_QUESTION_ACTION[action]);
    }
    expect(Object.keys(BEE_OUTCOME_COPY).toSorted()).toEqual([...BEE_OUTCOMES].toSorted());
    expect(beeOutcomeOf('published')).toBe('published');
    expect(beeOutcomeOf('hacked')).toBeUndefined();
  });
});

describe('the editor round-trips a question', () => {
  it('writes the options as key | English | Spanish and reads them back with the extra languages', () => {
    const text = optionsText(QUESTION.options);
    expect(text).toBe('outdoors | Outdoors | Al aire libre\nhome | At home');
    const extras = extraLocalesFromField(JSON.stringify(extraLocalesOf(QUESTION)));
    expect(optionsFromText(text, extras)).toEqual(QUESTION.options);
    expect(promptFrom({ en: QUESTION.prompt['en'], es: QUESTION.prompt['es'] }, extras)).toEqual(
      QUESTION.prompt,
    );
  });

  it('builds what the write schema accepts, from boxes as typed', () => {
    const parsed = BeeQuestionInputSchema.safeParse({
      key: 'pace',
      kind: 'single',
      prompt: promptFrom({ en: ' Your pace? ', es: '' }, extraLocalesFromField(null)),
      options: optionsFromText('\n slow | Slow \n\nfast|Fast|Rápido\n', extraLocalesFromField('')),
      required: false,
      position: 0,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.prompt).toEqual({ en: 'Your pace?' });
    expect(parsed.data?.options).toEqual([
      { key: 'slow', labels: { en: 'Slow' } },
      { key: 'fast', labels: { en: 'Fast', es: 'Rápido' } },
    ]);
  });

  it('treats an unreadable extras field as none', () => {
    expect(extraLocalesFromField('{not json')).toEqual({ prompt: {}, options: {} });
  });

  it('lands an option refusal on the textarea with its line', () => {
    expect(questionErrorTarget('options.2.labels.en', 'Too long')).toEqual({
      path: 'options',
      message: 'Line 3 (labels.en): Too long',
    });
    expect(questionErrorTarget('options', 'Two at least')).toEqual({
      path: 'options',
      message: 'Two at least',
    });
    expect(questionErrorTarget('prompt.en', 'Required')).toEqual({
      path: 'prompt.en',
      message: 'Required',
    });
  });
});

describe('the cohort boxes', () => {
  it('reads ids one per line or separated, once each', () => {
    expect(userIdsFromText(' a,b\n\nc a ; b ')).toEqual(['a', 'b', 'c']);
    expect(userIdsFromText('')).toEqual([]);
  });

  it('upper-cases countries and keeps a repeat for the schema to name', () => {
    expect(countriesFromText('us, gb us')).toEqual(['US', 'GB', 'US']);
    expect(countriesFromText('  ')).toEqual([]);
  });
});

describe('readiness, in fix order', () => {
  const overview = (
    flag: Partial<AdminBeeOverview['flag']>,
    live = 3,
  ): Pick<AdminBeeOverview, 'flag' | 'questions'> => ({
    flag: {
      key: 'bee_pilot',
      state: 'beta',
      cohortSize: 4,
      countries: [],
      editedAt: '',
      ...flag,
    },
    questions: { draft: 0, live, retired: 0 },
  });
  const running = (overrides: Partial<Experiment> = {}): Experiment => ({
    key: 'bee_run',
    surface: 'bee_pilot',
    flag: 'bee_pilot',
    name: 'Bee',
    description: null,
    state: 'running',
    variants: [
      { key: 'swipe', weightBps: 5000 },
      { key: 'bee', weightBps: 5000 },
    ],
    control: 'swipe',
    audience: {},
    trafficPct: 100,
    goal: 'match.created',
    winner: null,
    startedAt: null,
    endedAt: null,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  });

  it('names the flag first, even when everything else is missing too', () => {
    const answer = beeReadiness(overview({ state: 'disabled', cohortSize: 0 }, 0), []);
    expect(answer.ready).toBe(false);
    expect(answer.sentence).toMatch(/disabled/u);
  });

  it('then an empty invite list, but only while the flag is beta', () => {
    expect(beeReadiness(overview({ cohortSize: 0 }), [running()]).sentence).toMatch(
      /nobody is invited/u,
    );
    expect(beeReadiness(overview({ state: 'enabled', cohortSize: 0 }), [running()]).ready).toBe(
      true,
    );
  });

  it('then the experiment: unreadable, none, paused, or giving Bee nothing', () => {
    expect(beeReadiness(overview({}), undefined).sentence).toMatch(/permission\.flag\.read/u);
    expect(beeReadiness(overview({}), []).sentence).toMatch(/no experiment is running/u);
    expect(beeReadiness(overview({}), [running({ state: 'paused' })]).sentence).toMatch(/paused/u);
    expect(beeReadiness(overview({}), [running({ state: 'concluded' })]).sentence).toMatch(
      /no experiment is running/u,
    );
    expect(beeReadiness(overview({}), [running({ surface: 'liked_you_layout' })]).ready).toBe(
      false,
    );
    expect(
      beeReadiness(overview({}), [
        running({
          variants: [
            { key: 'swipe', weightBps: 10_000 },
            { key: 'bee', weightBps: 0 },
          ],
        }),
      ]).sentence,
    ).toMatch(/no share/u);
    expect(beeReadiness(overview({}), [running({ trafficPct: 0 })]).sentence).toMatch(
      /no traffic/u,
    );
  });

  it('names the experiment before the questionnaire when both are missing', () => {
    expect(beeReadiness(overview({}, 0), []).sentence).toMatch(/no experiment is running/u);
    expect(beeReadiness(overview({}, 0), undefined).sentence).toMatch(/permission\.flag\.read/u);
  });

  it('then the questionnaire, and otherwise says it is open', () => {
    expect(beeReadiness(overview({}, 0), [running()]).sentence).toMatch(/no question is live/u);
    const open = beeReadiness(overview({}, 1), [running()]);
    expect(open).toEqual({
      ready: true,
      sentence: 'Bee is open: bee_run is running and 1 question is live.',
    });
  });
});
