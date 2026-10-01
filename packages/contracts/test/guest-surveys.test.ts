/**
 * The guest experience survey's rules (P85d · `REV-3`; feature map §16 row 8;
 * ADR-102): what a valid answer is, how the figures are arrived at, and what a
 * model is allowed to have said.
 *
 * The three properties worth sweeping are the ones a second implementation
 * could get wrong and nobody would notice for a quarter: an average that is
 * `0` when it should be `null`, an NPS score that is not
 * `(promoters − detractors) / answers`, and a summary that quotes a guest who
 * did not say that.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_GUEST_SURVEY_TEMPLATE,
  GUEST_SURVEY_STATUSES,
  GuestSurveyAnswerSchema,
  GuestSurveyTemplateSchema,
  MAX_SURVEY_SUMMARY_LENGTH,
  NPS_MAX,
  NPS_MIN,
  SURVEY_ASPECTS,
  SURVEY_RATING_MAX,
  SURVEY_RATING_MIN,
  acceptSurveySummary,
  canTransitionGuestSurvey,
  npsBucketOf,
  parseSurveySentiment,
  summariseSurveys,
  surveyAnswerPath,
  validateSurveyAnswer,
  type GuestSurveyTemplate,
  type SurveyAspect,
  type SurveyResponseFacts,
  organizationSurveyTemplate,
} from '../src/index.js';

const ratingArb = fc.integer({ min: SURVEY_RATING_MIN, max: SURVEY_RATING_MAX });

/** A one-question template, for the choice/kind rules. */
function oneQuestion(choices: string[] | undefined, kind = 'choice'): unknown {
  return {
    aspects: [],
    askNps: false,
    questions: [
      { id: 'q1', prompt: 'How?', kind, required: false, ...(choices ? { choices } : {}) },
    ],
  };
}

/** A complete, valid answer to the template in `validateSurveyAnswer`'s suite, one field replaced. */
function answerTo(patch: Record<string, unknown> = {}): never {
  return GuestSurveyAnswerSchema.parse({
    ratings: { food: 5, service: 4 },
    nps: 9,
    answers: [{ questionId: 'again', value: 'yes' }],
    comment: null,
    ...patch,
  }) as never;
}

/** One response carrying a single custom-question answer. */
function answeredQuestion(value: unknown, id: string): SurveyResponseFacts {
  return {
    ratings: {},
    nps: null,
    answers: [{ questionId: id, value: value as never }],
    sentiment: null,
    hasComment: false,
  };
}

const responseArb: fc.Arbitrary<SurveyResponseFacts> = fc.record({
  ratings: fc.dictionary(fc.constantFrom(...SURVEY_ASPECTS), ratingArb) as fc.Arbitrary<
    Partial<Record<SurveyAspect, number>>
  >,
  nps: fc.option(fc.integer({ min: NPS_MIN, max: NPS_MAX }), { nil: null }),
  answers: fc.constant([]),
  sentiment: fc.option(
    fc.constantFrom('positive' as const, 'neutral' as const, 'negative' as const),
    {
      nil: null,
    },
  ),
  hasComment: fc.boolean(),
});

describe('the shipped template', () => {
  it('is §16’s four aspects, the NPS question and no custom questions', () => {
    expect(GuestSurveyTemplateSchema.safeParse(DEFAULT_GUEST_SURVEY_TEMPLATE).success).toBe(true);
    expect(DEFAULT_GUEST_SURVEY_TEMPLATE.aspects).toEqual(['food', 'drinks', 'service', 'staff']);
    expect(DEFAULT_GUEST_SURVEY_TEMPLATE.askNps).toBe(true);
    expect(DEFAULT_GUEST_SURVEY_TEMPLATE.questions).toEqual([]);
  });

  it('refuses a choice question with fewer than two choices, and choices on any other kind', () => {
    expect(GuestSurveyTemplateSchema.safeParse(oneQuestion(['a', 'b'])).success).toBe(true);
    expect(GuestSurveyTemplateSchema.safeParse(oneQuestion(['a'])).success).toBe(false);
    expect(GuestSurveyTemplateSchema.safeParse(oneQuestion(['a', 'a'])).success).toBe(false);
    expect(GuestSurveyTemplateSchema.safeParse(oneQuestion(undefined)).success).toBe(false);
    expect(GuestSurveyTemplateSchema.safeParse(oneQuestion(['a', 'b'], 'text')).success).toBe(
      false,
    );
  });

  it('refuses a repeated aspect and a repeated question id', () => {
    expect(
      GuestSurveyTemplateSchema.safeParse({
        aspects: ['food', 'food'],
        askNps: false,
        questions: [],
      }).success,
    ).toBe(false);
    const question = { prompt: 'How?', kind: 'text', required: false };
    expect(
      GuestSurveyTemplateSchema.safeParse({
        aspects: [],
        askNps: false,
        questions: [
          { id: 'q1', ...question },
          { id: 'q1', ...question },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('the survey’s own state', () => {
  it('lets a sent survey be answered or expire, and moves nothing after that', () => {
    expect(canTransitionGuestSurvey('sent', 'answered')).toBe(true);
    expect(canTransitionGuestSurvey('sent', 'expired')).toBe(true);
    for (const from of ['answered', 'expired'] as const) {
      for (const to of GUEST_SURVEY_STATUSES) {
        expect(canTransitionGuestSurvey(from, to)).toBe(false);
      }
    }
  });
});

describe('validateSurveyAnswer', () => {
  const template: GuestSurveyTemplate = {
    aspects: ['food', 'service'],
    askNps: true,
    questions: [
      {
        id: 'again',
        prompt: 'Would you come again?',
        kind: 'choice',
        choices: ['yes', 'no'],
        required: true,
      },
      { id: 'dish', prompt: 'Best dish?', kind: 'text', required: false },
      { id: 'value', prompt: 'Value for money', kind: 'rating', required: false },
    ],
  };
  it('accepts an answer to the survey that was asked', () => {
    expect(validateSurveyAnswer(template, answerTo())).toEqual([]);
  });

  it('refuses an aspect the survey did not ask about, with its field', () => {
    const errors = validateSurveyAnswer(template, answerTo({ ratings: { food: 5, drinks: 3 } }));
    expect(errors).toEqual([
      { field: 'ratings.drinks', code: 'unknown', message: expect.stringContaining('drinks') },
    ]);
  });

  it('refuses an NPS answer when the survey did not ask for one', () => {
    const noNps: GuestSurveyTemplate = { ...template, askNps: false };
    expect(validateSurveyAnswer(noNps, answerTo())[0]?.field).toBe('nps');
    expect(validateSurveyAnswer(noNps, answerTo({ nps: null }))).toEqual([]);
  });

  it('names a required question left out, and an unknown one that was sent', () => {
    expect(validateSurveyAnswer(template, answerTo({ answers: [] }))).toEqual([
      { field: 'answers.again', code: 'required', message: expect.any(String) },
    ]);
    const errors = validateSurveyAnswer(
      template,
      answerTo({
        answers: [
          { questionId: 'again', value: 'yes' },
          { questionId: 'ghost', value: 'x' },
        ],
      }),
    );
    expect(errors).toEqual([
      { field: 'answers.ghost', code: 'unknown', message: expect.any(String) },
    ]);
  });

  it('refuses a choice that is not one of the choices, and a kind mismatch both ways', () => {
    expect(
      validateSurveyAnswer(
        template,
        answerTo({ answers: [{ questionId: 'again', value: 'maybe' }] }),
      ),
    ).toEqual([{ field: 'answers.again', code: 'not_a_choice', message: expect.any(String) }]);
    expect(
      validateSurveyAnswer(
        template,
        answerTo({
          answers: [
            { questionId: 'again', value: 'yes' },
            { questionId: 'value', value: 'five' },
          ],
        }),
      ),
    ).toEqual([{ field: 'answers.value', code: 'wrong_kind', message: expect.any(String) }]);
    expect(
      validateSurveyAnswer(template, answerTo({ answers: [{ questionId: 'again', value: 3 }] })),
    ).toEqual([
      // One message per field: a required question answered in the wrong shape
      // was answered, so it is `wrong_kind` and not also `required`.
      { field: 'answers.again', code: 'wrong_kind', message: expect.any(String) },
    ]);
  });
});

describe('summariseSurveys', () => {
  it('answers null rather than zero for every figure nobody has given', () => {
    const figures = summariseSurveys(DEFAULT_GUEST_SURVEY_TEMPLATE, []);
    expect(figures.responses).toBe(0);
    expect(figures.nps.score).toBeNull();
    for (const aspect of figures.aspects) {
      expect(aspect.average).toBeNull();
      expect(aspect.responses).toBe(0);
      expect(aspect.distribution).toEqual([0, 0, 0, 0, 0]);
    }
  });

  it('counts only aspects the template asks about', () => {
    const template: GuestSurveyTemplate = { aspects: ['food'], askNps: false, questions: [] };
    const figures = summariseSurveys(template, [
      {
        ratings: { food: 4, drinks: 1 },
        nps: null,
        answers: [],
        sentiment: null,
        hasComment: false,
      },
    ]);
    expect(figures.aspects.map((a) => a.aspect)).toEqual(['food']);
    expect(figures.aspects[0]?.average).toBe(4);
  });

  it('labels only responses that left a comment, and says how many are unscored', () => {
    const figures = summariseSurveys(DEFAULT_GUEST_SURVEY_TEMPLATE, [
      { ratings: {}, nps: null, answers: [], sentiment: 'positive', hasComment: true },
      { ratings: {}, nps: null, answers: [], sentiment: null, hasComment: true },
      // Rated five stars, wrote nothing: silent, not neutral.
      { ratings: { food: 5 }, nps: null, answers: [], sentiment: null, hasComment: false },
    ]);
    expect(figures.sentiment).toEqual({ positive: 1, neutral: 0, negative: 0, unscored: 1 });
  });

  it('tallies a choice question by its catalogued choices and averages a rating one', () => {
    const template: GuestSurveyTemplate = {
      aspects: [],
      askNps: false,
      questions: [
        { id: 'again', prompt: 'Again?', kind: 'choice', choices: ['yes', 'no'], required: false },
        { id: 'value', prompt: 'Value', kind: 'rating', required: false },
        { id: 'dish', prompt: 'Dish', kind: 'text', required: false },
      ],
    };
    const figures = summariseSurveys(template, [
      answeredQuestion('yes', 'again'),
      answeredQuestion('yes', 'again'),
      answeredQuestion('no', 'again'),
      answeredQuestion(4, 'value'),
      answeredQuestion(2, 'value'),
      answeredQuestion('the pie', 'dish'),
    ]);
    expect(figures.questions[0]?.choices).toEqual([
      { choice: 'yes', count: 2 },
      { choice: 'no', count: 1 },
    ]);
    expect(figures.questions[1]?.average).toBe(3);
    expect(figures.questions[2]?.average).toBeNull();
    expect(figures.questions[2]?.responses).toBe(1);
  });

  it('property: the NPS score is (promoters − detractors) / answers, and the buckets partition', () => {
    fc.assert(
      fc.property(fc.array(responseArb, { maxLength: 40 }), (responses) => {
        const { nps } = summariseSurveys(DEFAULT_GUEST_SURVEY_TEMPLATE, responses);
        const scores = responses
          .map((response) => response.nps)
          .filter((value): value is number => value !== null);
        expect(nps.responses).toBe(scores.length);
        expect(nps.promoters + nps.passives + nps.detractors).toBe(scores.length);
        if (scores.length === 0) {
          expect(nps.score).toBeNull();
          return;
        }
        expect(nps.score).toBe(
          Math.round(((nps.promoters - nps.detractors) / scores.length) * 100),
        );
        expect(nps.score).toBeGreaterThanOrEqual(-100);
        expect(nps.score).toBeLessThanOrEqual(100);
      }),
    );
  });

  it('property: every average sits inside the scale and the distribution sums to the count', () => {
    fc.assert(
      fc.property(fc.array(responseArb, { maxLength: 40 }), (responses) => {
        const { aspects } = summariseSurveys(DEFAULT_GUEST_SURVEY_TEMPLATE, responses);
        for (const aspect of aspects) {
          expect(aspect.distribution.reduce((sum, count) => sum + count, 0)).toBe(aspect.responses);
          if (aspect.responses === 0) expect(aspect.average).toBeNull();
          else {
            expect(aspect.average).toBeGreaterThanOrEqual(SURVEY_RATING_MIN);
            expect(aspect.average).toBeLessThanOrEqual(SURVEY_RATING_MAX);
          }
        }
      }),
    );
  });

  it('property: npsBucketOf is the standard 9–10 / 7–8 / 0–6 split', () => {
    fc.assert(
      fc.property(fc.integer({ min: NPS_MIN, max: NPS_MAX }), (score) => {
        const expected = score >= 9 ? 'promoter' : score >= 7 ? 'passive' : 'detractor';
        expect(npsBucketOf(score)).toBe(expected);
      }),
    );
  });
});

describe('parseSurveySentiment', () => {
  it('reads the shape the prompt is asked for, wherever in the answer it sits', () => {
    expect(parseSurveySentiment('{"sentiment":"positive","score":0.9212}')).toEqual({
      sentiment: 'positive',
      score: 0.921,
    });
    expect(
      parseSurveySentiment(
        'Here you go:\n{"sentiment": "negative", "score": 0.4}\nHope that helps.',
      ),
    ).toEqual({ sentiment: 'negative', score: 0.4 });
  });

  it('refuses prose, a label outside the three, and a score outside 0…1', () => {
    expect(parseSurveySentiment('The guest seemed happy.')).toBeNull();
    expect(parseSurveySentiment('{"sentiment":"delighted","score":0.9}')).toBeNull();
    expect(parseSurveySentiment('{"sentiment":"positive","score":1.4}')).toBeNull();
    expect(parseSurveySentiment('{"sentiment":"positive"}')).toBeNull();
    expect(parseSurveySentiment('{ not json')).toBeNull();
  });
});

describe('acceptSurveySummary', () => {
  const comments = ['The risotto was outstanding, but we waited 40 minutes for it.'];

  it('accepts prose with no quotations at all', () => {
    expect(
      acceptSurveySummary('Guests praised the food and mentioned slow service.', comments),
    ).toBe('Guests praised the food and mentioned slow service.');
  });

  it('accepts a quotation that is in a comment, ignoring case and spacing', () => {
    expect(acceptSurveySummary('One guest called the risotto "OUTSTANDING".', comments)).toContain(
      'OUTSTANDING',
    );
    expect(
      acceptSurveySummary('One guest wrote "we   waited 40 minutes".', comments),
    ).not.toBeNull();
  });

  it('refuses the whole summary when a quotation was never written', () => {
    expect(acceptSurveySummary('A guest said "the worst meal of my life".', comments)).toBeNull();
    expect(
      acceptSurveySummary('Mostly good, though one wrote “the pasta was cold”.', comments),
    ).toBeNull();
  });

  it('refuses an empty summary and one past the length bound', () => {
    expect(acceptSurveySummary('   ', comments)).toBeNull();
    expect(acceptSurveySummary('x'.repeat(MAX_SURVEY_SUMMARY_LENGTH + 1), comments)).toBeNull();
    expect(acceptSurveySummary('x'.repeat(MAX_SURVEY_SUMMARY_LENGTH), comments)).not.toBeNull();
  });

  it('property: a summary quoting one whole comment is always accepted', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 80 }), (comment) => {
        const quoted = comment.replace(/["“”]/gu, '');
        const summary = `A guest wrote "${quoted}".`;
        if (summary.length > MAX_SURVEY_SUMMARY_LENGTH) return;
        expect(acceptSurveySummary(summary, [quoted])).toBe(summary);
      }),
    );
  });
});

describe('surveyAnswerPath', () => {
  it('is the bare route with no token and carries one as ?t=', () => {
    expect(surveyAnswerPath()).toBe('/survey');
    expect(surveyAnswerPath('ab-cd_ef')).toBe('/survey?t=ab-cd_ef');
    expect(surveyAnswerPath('a/b')).toBe('/survey?t=a%2Fb');
  });
});

const locationAnswer = (food: number, nps: number) => ({
  ratings: { food },
  nps,
  answers: [],
  sentiment: null,
  hasComment: false,
});

describe('organizationSurveyTemplate (P101b · multi-location figures)', () => {
  it('counts every aspect any market asks, in catalogue order, the NPS if any asks, no custom questions', () => {
    const question = { id: 'q1', kind: 'rating', prompt: 'Parking?' } as const;
    expect(
      organizationSurveyTemplate([
        { aspects: ['staff', 'food'], askNps: false, questions: [question] as never },
        { aspects: ['service'], askNps: true, questions: [] },
      ]),
    ).toEqual({ aspects: ['food', 'service', 'staff'], askNps: true, questions: [] });
    expect(organizationSurveyTemplate([])).toEqual({ aspects: [], askNps: false, questions: [] });
  });

  it('summarises every location’s answers as one set under it', () => {
    const template = organizationSurveyTemplate([DEFAULT_GUEST_SURVEY_TEMPLATE]);
    const figures = summariseSurveys(template, [locationAnswer(5, 10), locationAnswer(3, 6)]);
    expect(figures.responses).toBe(2);
    expect(figures.nps).toMatchObject({ promoters: 1, detractors: 1, score: 0 });
    expect(figures.aspects.find((stat) => stat.aspect === 'food')?.average).toBe(4);
  });
});
