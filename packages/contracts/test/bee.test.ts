import { describe, expect, it } from 'vitest';

import {
  BEE_QUESTION_ACTIONS,
  BEE_QUESTION_STATES,
  BEE_REASON_MAX_LENGTH,
  AdminBeeCountriesInputSchema,
  BeeAnswersInputSchema,
  BeeHomeSchema,
  BeeModelAnswerSchema,
  BeeQuestionInputSchema,
  BeeRespondResultSchema,
  beeAnswerIssue,
  beeAnswerSimilarity,
  beeCompatibility,
  beeProposalStatusAt,
  beeQuestionTransition,
  beeQuestionUpdateIssues,
  beeQuestionnaireComplete,
  beeResolvePicks,
  beeRespondDecision,
  type BeeAnswerValue,
  type BeeDecision,
  type BeeQuestionAction,
  type BeeQuestionShape,
  type BeeQuestionState,
  type BeeResponse,
  type BeeStoredProposalStatus,
} from '../src/bee.js';
import { MATCH_ORIGINS } from '../src/dating.js';

const choice = {
  key: 'weekend',
  kind: 'single' as const,
  prompt: { en: 'Your ideal weekend?' },
  options: [
    { key: 'outdoors', labels: { en: 'Outdoors' } },
    { key: 'city', labels: { en: 'In the city' } },
  ],
  required: true,
  position: 1,
};

describe('the questionnaire catalogue', () => {
  it('accepts a choice question and a scale question', () => {
    expect(BeeQuestionInputSchema.safeParse(choice).success).toBe(true);
    expect(
      BeeQuestionInputSchema.safeParse({
        ...choice,
        key: 'energy',
        kind: 'scale',
        options: [],
      }).success,
    ).toBe(true);
  });

  it('refuses a choice question with fewer than two options or a repeated key', () => {
    expect(
      BeeQuestionInputSchema.safeParse({ ...choice, options: [choice.options[0]] }).success,
    ).toBe(false);
    expect(
      BeeQuestionInputSchema.safeParse({
        ...choice,
        options: [choice.options[0], choice.options[0]],
      }).success,
    ).toBe(false);
  });

  it('refuses options on a scale, a prompt with no language and an unknown field', () => {
    expect(BeeQuestionInputSchema.safeParse({ ...choice, kind: 'scale' }).success).toBe(false);
    expect(BeeQuestionInputSchema.safeParse({ ...choice, prompt: {} }).success).toBe(false);
    expect(BeeQuestionInputSchema.safeParse({ ...choice, freeText: true }).success).toBe(false);
  });

  it('has no free-text kind (q1082)', () => {
    expect(BeeQuestionInputSchema.safeParse({ ...choice, kind: 'text', options: [] }).success).toBe(
      false,
    );
  });

  it.each(
    BEE_QUESTION_STATES.flatMap((state) =>
      BEE_QUESTION_ACTIONS.map((action) => [state, action] as const),
    ),
  )('%s × %s', (state: BeeQuestionState, action: BeeQuestionAction) => {
    const expected =
      state === 'draft' && action === 'publish'
        ? 'live'
        : state === 'live' && action === 'retire'
          ? 'retired'
          : undefined;
    expect(beeQuestionTransition(state, action)).toBe(expected);
  });

  it('lets a draft change anything and freezes a live question’s kind and options', () => {
    const before = { kind: 'single' as const, options: choice.options };
    const { key: _key, ...fields } = choice;
    expect(
      beeQuestionUpdateIssues('draft', before, { ...fields, kind: 'scale', options: [] }),
    ).toEqual([]);
    expect(beeQuestionUpdateIssues('live', before, { ...fields, kind: 'multi' })).toHaveLength(1);
    expect(
      beeQuestionUpdateIssues('live', before, { ...fields, options: [choice.options[0]!] }),
    ).toEqual([expect.stringContaining('city')]);
    // Relabelling and adding an option are fine.
    expect(
      beeQuestionUpdateIssues('live', before, {
        ...fields,
        options: [
          { key: 'outdoors', labels: { en: 'Out of doors' } },
          choice.options[1]!,
          { key: 'home', labels: { en: 'At home' } },
        ],
      }),
    ).toEqual([]);
    expect(beeQuestionUpdateIssues('retired', before, fields)).toEqual([
      'A retired question is read-only.',
    ]);
  });
});

describe('answers', () => {
  const single: BeeQuestionShape = {
    key: 'weekend',
    kind: 'single',
    options: [{ key: 'outdoors' }, { key: 'city' }],
    required: true,
  };
  const multi: BeeQuestionShape = { ...single, key: 'music', kind: 'multi' };
  const scale: BeeQuestionShape = { key: 'energy', kind: 'scale', options: [], required: false };

  it('checks each kind', () => {
    expect(beeAnswerIssue(single, ['outdoors'])).toBeNull();
    expect(beeAnswerIssue(single, ['outdoors', 'city'])).toMatch(/exactly one/u);
    expect(beeAnswerIssue(single, ['beach'])).toMatch(/no option beach/u);
    expect(beeAnswerIssue(single, 3)).toMatch(/its options/u);
    expect(beeAnswerIssue(multi, ['outdoors', 'city'])).toBeNull();
    expect(beeAnswerIssue(multi, ['city', 'city'])).toMatch(/twice/u);
    expect(beeAnswerIssue(scale, 4)).toBeNull();
    expect(beeAnswerIssue(scale, ['outdoors'])).toMatch(/number/u);
  });

  it('bounds the scale and refuses a question answered twice', () => {
    expect(
      BeeAnswersInputSchema.safeParse({ answers: [{ questionKey: 'energy', value: 6 }] }).success,
    ).toBe(false);
    expect(
      BeeAnswersInputSchema.safeParse({
        answers: [
          { questionKey: 'energy', value: 2 },
          { questionKey: 'energy', value: 3 },
        ],
      }).success,
    ).toBe(false);
  });

  it('is complete when every required live question is answered, and never with none live', () => {
    expect(beeQuestionnaireComplete([single, scale], new Set(['weekend']))).toBe(true);
    expect(beeQuestionnaireComplete([single, scale], new Set(['energy']))).toBe(false);
    expect(beeQuestionnaireComplete([], new Set())).toBe(false);
  });
});

describe('compatibility', () => {
  it('scores each kind 0…1', () => {
    expect(beeAnswerSimilarity({ kind: 'single' }, ['a'], ['a'])).toBe(1);
    expect(beeAnswerSimilarity({ kind: 'single' }, ['a'], ['b'])).toBe(0);
    expect(beeAnswerSimilarity({ kind: 'multi' }, ['a', 'b'], ['b', 'c'])).toBeCloseTo(1 / 3);
    expect(beeAnswerSimilarity({ kind: 'scale' }, 1, 5)).toBe(0);
    expect(beeAnswerSimilarity({ kind: 'scale' }, 2, 3)).toBe(0.75);
    expect(beeAnswerSimilarity({ kind: 'scale' }, ['a'], 3)).toBe(0);
  });

  it('averages over the questions both answered, and is null when they share none', () => {
    const questions = [
      { key: 'q1', kind: 'single' as const },
      { key: 'q2', kind: 'scale' as const },
      { key: 'q3', kind: 'multi' as const },
    ];
    const a = new Map<string, BeeAnswerValue>([
      ['q1', ['x']],
      ['q2', 5],
    ]);
    const b = new Map<string, BeeAnswerValue>([
      ['q1', ['x']],
      ['q2', 3],
      ['q3', ['y']],
    ]);
    expect(beeCompatibility(questions, a, b)).toEqual({ score: 0.75, shared: 2 });
    expect(beeCompatibility(questions, new Map([['q3', ['y']]]), a)).toEqual({
      score: null,
      shared: 0,
    });
  });
});

describe('the model’s answer', () => {
  const byTag = new Map([
    ['C1', 'u1'],
    ['C2', 'u2'],
    ['C3', 'u3'],
  ]);

  it('is strict: prose, an id or an extra field is not an answer', () => {
    expect(BeeModelAnswerSchema.safeParse({ picks: [{ tag: 'C1', reason: 'x' }] }).success).toBe(
      true,
    );
    expect(BeeModelAnswerSchema.safeParse({ picks: [{ tag: 'u1', reason: 'x' }] }).success).toBe(
      false,
    );
    expect(
      BeeModelAnswerSchema.safeParse({ picks: [{ tag: 'C1', reason: 'x', score: 1 }] }).success,
    ).toBe(false);
    expect(BeeModelAnswerSchema.safeParse('C1 is great').success).toBe(false);
  });

  it('drops unknown tags and repeats, nulls a blank or too-long reason, and cuts to the limit', () => {
    const picks = beeResolvePicks(
      {
        picks: [
          { tag: 'C9', reason: 'invented' },
          { tag: 'C2', reason: '  You both like hiking.  ' },
          { tag: 'C2', reason: 'again' },
          { tag: 'C1', reason: 'x'.repeat(BEE_REASON_MAX_LENGTH + 1) },
          { tag: 'C3', reason: ' ' },
        ],
      },
      byTag,
      2,
    );
    expect(picks).toEqual([
      { candidate: 'u2', reason: 'You both like hiking.' },
      { candidate: 'u1', reason: null },
    ]);
  });
});

describe('proposals', () => {
  const now = new Date('2026-10-03T12:00:00Z');
  const later = new Date('2026-10-04T12:00:00Z');
  const earlier = new Date('2026-10-02T12:00:00Z');

  it('derives expired from an open row past its expiry', () => {
    expect(beeProposalStatusAt({ status: 'open', expiresAt: earlier }, now)).toBe('expired');
    expect(beeProposalStatusAt({ status: 'open', expiresAt: later }, now)).toBe('open');
    expect(beeProposalStatusAt({ status: 'matched', expiresAt: earlier }, now)).toBe('matched');
  });

  const cases: [BeeStoredProposalStatus, Date, BeeDecision, BeeDecision, BeeResponse, string][] = [
    ['open', later, 'pending', 'pending', 'accept', 'accepted'],
    ['open', later, 'pending', 'accepted', 'accept', 'match'],
    ['open', later, 'pending', 'pending', 'decline', 'declined'],
    ['open', later, 'pending', 'accepted', 'decline', 'declined'],
    ['open', later, 'accepted', 'pending', 'accept', 'unchanged'],
    ['open', later, 'accepted', 'pending', 'decline', 'already_answered'],
    ['open', earlier, 'pending', 'accepted', 'accept', 'expired'],
    ['open', earlier, 'accepted', 'pending', 'accept', 'expired'],
    ['matched', earlier, 'accepted', 'accepted', 'accept', 'unchanged'],
    ['matched', later, 'accepted', 'accepted', 'decline', 'closed'],
    ['declined', later, 'declined', 'pending', 'decline', 'unchanged'],
    ['declined', later, 'pending', 'declined', 'accept', 'closed'],
    ['declined', later, 'pending', 'declined', 'decline', 'closed'],
  ];
  it.each(cases)(
    '%s (expires %s), mine %s, theirs %s, %s → %s',
    (status, expiresAt, mine, theirs, response, expected) => {
      expect(beeRespondDecision({ status, expiresAt, mine, theirs }, response, now)).toBe(expected);
    },
  );
});

describe('reads and admin inputs', () => {
  it('shows nothing but `offered: false` outside the pilot', () => {
    expect(BeeHomeSchema.safeParse({ offered: false }).success).toBe(true);
    expect(BeeHomeSchema.safeParse({ offered: false, questions: [] }).success).toBe(false);
  });

  it('refuses a country listed twice and accepts none (no restriction)', () => {
    expect(AdminBeeCountriesInputSchema.safeParse({ countries: ['GB', 'GB'] }).success).toBe(false);
    expect(AdminBeeCountriesInputSchema.safeParse({ countries: [] }).success).toBe(true);
  });

  it('catalogues the bee match origin', () => {
    expect(MATCH_ORIGINS).toContain('bee');
  });

  it('reads an answer to a proposal strictly — the other person’s answer is never in it', () => {
    const proposal = {
      id: '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11',
      counterpartId: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
      reason: null,
      rankedBy: 'answers',
      status: 'matched',
      myDecision: 'accepted',
      matchId: '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
      expiresAt: '2026-10-07T12:00:00.000Z',
      createdAt: '2026-10-04T12:00:00.000Z',
    };
    expect(BeeRespondResultSchema.safeParse({ proposal, matched: true }).success).toBe(true);
    expect(BeeRespondResultSchema.safeParse({ proposal }).success).toBe(false);
    expect(
      BeeRespondResultSchema.safeParse({
        proposal: { ...proposal, theirs: 'accepted' },
        matched: true,
      }).success,
    ).toBe(false);
  });
});
