/**
 * `lib/survey-form.ts` — the three things that have to agree about a survey
 * (P85f · `REV-3`).
 *
 * The control names the form renders, the reader that turns a `FormData` into
 * a `GuestSurveyAnswer`, and the `field` paths the API's own refusals come
 * back on. If the form and the reader disagreed a guest's rating would vanish
 * silently; if the reader and the error map disagreed a refusal would render
 * under the wrong control. So this file checks all three against each other
 * and against `validateSurveyAnswer`, which is the rule the API applies.
 */

import { describe, expect, it } from 'vitest';
import { validateSurveyAnswer, type GuestSurveyTemplate } from '@jeiger/contracts';

import {
  aspectField,
  questionField,
  readSurveyAnswer,
  surveyFieldErrors,
  COMMENT_FIELD,
  NPS_FIELD,
} from '@/lib/survey-form';

const FULL: GuestSurveyTemplate = {
  aspects: ['food', 'drinks', 'service', 'staff'],
  askNps: true,
  questions: [
    {
      id: 'again',
      prompt: 'Would you come back?',
      kind: 'choice',
      choices: ['Yes', 'No'],
      required: false,
    },
    { id: 'dish', prompt: 'Best dish?', kind: 'text', required: false },
    { id: 'value', prompt: 'Value for money', kind: 'rating', required: false },
  ],
};

function form(entries: Readonly<Record<string, string>>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) data.set(name, value);
  return data;
}

describe('the control names are the API’s own field paths', () => {
  it('names an aspect the way `validateSurveyAnswer` names it', () => {
    /*
     * Proved against the rule rather than against a string literal: an
     * `unknown` error for an aspect the template did not ask about carries the
     * exact path, so asking for one is asking the contract what it calls the
     * field.
     */
    const [error] = validateSurveyAnswer(
      { aspects: [], askNps: false, questions: [] },
      { ratings: { food: 5 }, nps: null, answers: [], comment: null },
    );
    expect(error?.field).toBe(aspectField('food'));
  });

  it('names a question and the NPS the same way', () => {
    const [nps] = validateSurveyAnswer(
      { aspects: [], askNps: false, questions: [] },
      { ratings: {}, nps: 9, answers: [], comment: null },
    );
    expect(nps?.field).toBe(NPS_FIELD);

    const [question] = validateSurveyAnswer(
      { aspects: [], askNps: false, questions: [] },
      { ratings: {}, nps: null, answers: [{ questionId: 'again', value: 'Yes' }], comment: null },
    );
    expect(question?.field).toBe(questionField('again'));
  });
});

describe('readSurveyAnswer', () => {
  it('reads every kind the template asks for', () => {
    const read = readSurveyAnswer(
      form({
        [aspectField('food')]: '5',
        [aspectField('service')]: '3',
        [NPS_FIELD]: '9',
        [questionField('again')]: 'Yes',
        [questionField('dish')]: 'The risotto',
        [questionField('value')]: '4',
        [COMMENT_FIELD]: '  Lovely evening.  ',
      }),
      FULL,
    );

    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.answer).toEqual({
      ratings: { food: 5, service: 3 },
      nps: 9,
      answers: [
        { questionId: 'again', value: 'Yes' },
        { questionId: 'dish', value: 'The risotto' },
        { questionId: 'value', value: 4 },
      ],
      comment: 'Lovely evening.',
    });
  });

  it('leaves an unset rating out rather than recording a zero', () => {
    const read = readSurveyAnswer(form({ [aspectField('food')]: '4' }), FULL);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // Three aspects were asked about and skipped. None of them is in the
    // record, and `nps` is null rather than 0 — "no answer" is not an opinion.
    expect(read.answer.ratings).toEqual({ food: 4 });
    expect(read.answer.nps).toBeNull();
    expect(read.answer.comment).toBeNull();
    expect(read.answer.answers).toEqual([]);
  });

  it('reads only what the template asked, so a stray field cannot earn a 400', () => {
    const narrow: GuestSurveyTemplate = { aspects: ['food'], askNps: false, questions: [] };
    const read = readSurveyAnswer(
      form({
        [aspectField('food')]: '5',
        // Neither of these was asked. Both would be `unknown` on the API.
        [aspectField('drinks')]: '1',
        [NPS_FIELD]: '10',
      }),
      narrow,
    );

    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.answer.ratings).toEqual({ food: 5 });
    expect(read.answer.nps).toBeNull();
    expect(validateSurveyAnswer(narrow, read.answer)).toEqual([]);
  });

  it('refuses a required question left blank, on that question’s own field', () => {
    const required: GuestSurveyTemplate = {
      aspects: [],
      askNps: false,
      questions: [{ id: 'again', prompt: 'Again?', kind: 'text', required: true }],
    };
    const read = readSurveyAnswer(form({}), required);

    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors).toEqual([
      { field: questionField('again'), code: 'required', message: 'Please answer this question.' },
    ]);
  });

  it('refuses a choice that is not one of the choices', () => {
    const read = readSurveyAnswer(form({ [questionField('again')]: 'Maybe' }), FULL);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors[0]?.code).toBe('not_a_choice');
    expect(read.fieldErrors[0]?.field).toBe(questionField('again'));
  });

  it('sends a non-numeric answer to a rating question as text, so the API names the right field', () => {
    // Dropping it would make the question read as unanswered, which is a
    // different — and untrue — thing to tell the API about.
    const read = readSurveyAnswer(form({ [questionField('value')]: 'great' }), FULL);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors[0]?.code).toBe('wrong_kind');
    expect(read.fieldErrors[0]?.field).toBe(questionField('value'));
  });

  it('refuses a rating outside the scale', () => {
    const read = readSurveyAnswer(form({ [aspectField('food')]: '9' }), FULL);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors[0]?.field).toBe(aspectField('food'));
  });
});

describe('surveyFieldErrors', () => {
  it('reads the API’s structured list', () => {
    expect(
      surveyFieldErrors({
        fieldErrors: [{ field: 'ratings.food', code: 'unknown', message: 'Not asked.' }],
      }),
    ).toEqual([{ field: 'ratings.food', code: 'unknown', message: 'Not asked.' }]);
  });

  it('reads the single `field` a schema rejection names', () => {
    expect(surveyFieldErrors({ field: 'nps' })?.[0]?.field).toBe('nps');
  });

  it('answers undefined when the refusal is not per-field', () => {
    expect(surveyFieldErrors(undefined)).toBeUndefined();
    expect(surveyFieldErrors({ reason: 'survey_answered' })).toBeUndefined();
    expect(surveyFieldErrors({ fieldErrors: [] })).toBeUndefined();
    expect(surveyFieldErrors({ fieldErrors: ['not an error'] })).toBeUndefined();
  });
});
