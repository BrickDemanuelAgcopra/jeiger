/**
 * What a surface draws for a question and an answer, and how a voice or typed
 * phrase's interpretation is applied — the two rules TASK-094g moved out of
 * `apps/web` when the phone became their second surface (P56's test).
 *
 * The control rules are swept over every combination of their inputs against a
 * reference written as the web's original inline conditions, so the move is
 * proved to change nothing the web drew. The interpretation merge is swept for
 * "explicit wins" and "omit drops exactly one".
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  INTERPRETED_FIELDS,
  interpretedFields,
  interpretedFiltersToApply,
  qaAnswerControls,
  qaQuestionControls,
  type InterpretedField,
  type SearchInterpretation,
} from '../src/index.js';

const BOOLS = [true, false] as const;

describe('qaQuestionControls', () => {
  it('equals the web card’s original conditions for every input', () => {
    for (const signedIn of BOOLS)
      for (const full of BOOLS)
        for (const hasBody of BOOLS)
          for (const canAnswer of BOOLS)
            for (const canEdit of BOOLS)
              for (const [answerCount, shown] of [
                [0, 0],
                [3, 3],
                [7, 3],
              ] as const) {
                const question = {
                  body: hasBody ? 'Is there parking?' : null,
                  canAnswer,
                  canEdit,
                  answerCount,
                  answers: Array.from({ length: shown }, () => ({}) as never),
                };
                expect(qaQuestionControls(question, { signedIn, full })).toEqual({
                  answer: canAnswer,
                  follow: signedIn && question.body !== null,
                  report: signedIn && !canEdit && question.body !== null,
                  hiddenAnswers: full ? 0 : answerCount - shown,
                });
              }
  });

  it('never reports a negative number of hidden answers', () => {
    // A question whose count lags a newly posted answer on the same read.
    const controls = qaQuestionControls(
      { body: 'x', canAnswer: true, canEdit: false, answerCount: 1, answers: [{}, {}] as never },
      { signedIn: true, full: false },
    );
    expect(controls.hiddenAnswers).toBe(0);
  });
});

describe('qaAnswerControls', () => {
  it('offers nothing on a tombstone, and otherwise the web’s two conditions', () => {
    for (const signedIn of BOOLS)
      for (const hasBody of BOOLS)
        for (const canVote of BOOLS)
          for (const canEdit of BOOLS) {
            const answer = { body: hasBody ? 'Yes, round the back.' : null, canVote, canEdit };
            expect(qaAnswerControls(answer, { signedIn })).toEqual(
              hasBody
                ? { vote: canVote, report: signedIn && !canEdit }
                : { vote: false, report: false },
            );
          }
  });
});

const ID = '9a444444-0000-4000-8000-000000000001';

const interpretation = fc.record(
  {
    text: fc.string({ maxLength: 20 }),
    categoryIds: fc.constant([ID]),
    locationId: fc.constant(ID),
    types: fc.constant(['business' as const]),
    openNow: fc.constant(true as const),
    priceLevels: fc.constant([2]),
    minRating: fc.constant(4),
    formats: fc.constant(['online' as const]),
    timesOfDay: fc.constant(['evening' as const]),
    inferred: fc.constant([] as string[]),
  },
  { requiredKeys: ['text', 'inferred'] },
) as fc.Arbitrary<SearchInterpretation>;

describe('interpretedFiltersToApply', () => {
  it('applies every filled field the reader did not set, and nothing else', () => {
    fc.assert(
      fc.property(
        interpretation,
        fc.subarray([...INTERPRETED_FIELDS]),
        fc.option(fc.constantFrom(...INTERPRETED_FIELDS), { nil: undefined }),
        (interpreted, explicit, omit) => {
          const applied = interpretedFiltersToApply(
            interpreted,
            (field) => explicit.includes(field),
            omit,
          );
          const expected = interpretedFields(interpreted).filter(
            (field) => !explicit.includes(field) && field !== omit,
          );
          expect(Object.keys(applied)).toEqual(expected);
          for (const field of expected) expect(applied[field]).toEqual(interpreted[field]);
        },
      ),
    );
  });

  it('keeps catalogue order, whatever order the model answered in', () => {
    const interpreted: SearchInterpretation = {
      timesOfDay: ['evening'],
      text: 'ramen',
      openNow: true,
      categoryIds: [ID],
      inferred: ['open now'],
    };
    const keys = Object.keys(interpretedFiltersToApply(interpreted, () => false));
    expect(keys).toEqual(['categoryIds', 'openNow', 'timesOfDay'] satisfies InterpretedField[]);
  });
});
