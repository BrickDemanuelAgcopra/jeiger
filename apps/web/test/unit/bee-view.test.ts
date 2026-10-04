/**
 * Bee's pure view rules (`lib/bee-view.ts`, TASK-105c · `DATE-7`).
 *
 * - Catalogue text falls back reader's language → English → any, never blank.
 * - The control names carry the kind, and reading a form gives back exactly
 *   the answers drawn — one option, several options, a scale point — with an
 *   empty control left out (no answer, never a zero) and foreign fields
 *   ignored.
 * - A refusal naming `answers.N` lands on the question that was N-th sent.
 * - A card offers Accept and Decline **exactly** where the API's own table
 *   (`beeRespondDecision`) would take both answers — swept over every status
 *   and every pair of decisions.
 */

import { describe, expect, it } from 'vitest';
import {
  BEE_DECISIONS,
  BEE_PROPOSAL_STATUSES,
  beeRespondDecision,
  type BeeDecision,
  type BeeProposalStatus,
} from '@jeiger/contracts';

import {
  beeAnswersFromForm,
  beeDraftOf,
  beeErrorsByQuestion,
  beeFieldName,
  beeProposalStepOf,
  beeText,
  beeUnansweredRequired,
} from '@/lib/bee-view';

describe('beeText', () => {
  it('reads the reader’s language, then English, then whatever there is', () => {
    expect(beeText({ en: 'Coffee', es: 'Café' }, 'es')).toBe('Café');
    expect(beeText({ en: 'Coffee' }, 'es')).toBe('Coffee');
    expect(beeText({ fr: 'Café' }, 'es')).toBe('Café');
    expect(beeText({}, 'en')).toBe('');
  });
});

describe('the questionnaire form', () => {
  const questions = [
    { key: 'weekend', kind: 'single', required: true },
    { key: 'cuisines', kind: 'multi', required: true },
    { key: 'outdoors', kind: 'scale', required: false },
    { key: 'pets', kind: 'single', required: false },
  ] as const;

  it('reads back exactly what the controls named', () => {
    const form = new FormData();
    form.set('csrf', 'token');
    form.set(beeFieldName(questions[0]), 'hike');
    form.append(beeFieldName(questions[1]), 'thai');
    form.append(beeFieldName(questions[1]), 'mexican');
    form.set(beeFieldName(questions[2]), '4');
    form.set(beeFieldName(questions[3]), '');
    form.set('bee.single.Not A Key', 'x');
    form.set('bee.essay.weekend', 'free text');

    expect(beeAnswersFromForm(form)).toEqual([
      { questionKey: 'weekend', value: ['hike'] },
      { questionKey: 'cuisines', value: ['thai', 'mexican'] },
      { questionKey: 'outdoors', value: 4 },
    ]);
  });

  it('keeps one option for a single-choice question even if two arrive', () => {
    const form = new FormData();
    form.append('bee.single.weekend', 'hike');
    form.append('bee.single.weekend', 'film');
    expect(beeAnswersFromForm(form)).toEqual([{ questionKey: 'weekend', value: ['film'] }]);
  });

  it('starts from the saved answers and names the required ones left empty', () => {
    const draft = beeDraftOf(questions, [
      { questionKey: 'weekend', value: ['hike'] },
      { questionKey: 'outdoors', value: 2 },
    ]);
    expect(draft).toEqual({ weekend: ['hike'], cuisines: null, outdoors: 2, pets: null });
    expect(beeUnansweredRequired(questions, draft)).toEqual(['cuisines']);
    expect(beeUnansweredRequired(questions, { ...draft, cuisines: [] })).toEqual(['cuisines']);
    expect(beeUnansweredRequired(questions, { ...draft, cuisines: ['thai'] })).toEqual([]);
  });

  it('puts a refusal of answers.N on the N-th question sent', () => {
    const sent = [{ questionKey: 'weekend' }, { questionKey: 'outdoors' }];
    expect(
      beeErrorsByQuestion(
        [
          { path: 'answers.1', message: 'Pick a point from 1 to 5.' },
          { path: 'answers.0.value', message: 'Pick one option.' },
          { path: 'answers.7', message: 'Lost.' },
          { path: 'answers', message: 'Answer each question once.' },
        ],
        sent,
      ),
    ).toEqual({
      outdoors: 'Pick a point from 1 to 5.',
      weekend: 'Pick one option.',
      '': 'Lost. Answer each question once.',
    });
  });
});

describe('beeProposalStepOf', () => {
  const now = new Date('2026-10-04T12:00:00.000Z');
  const later = new Date('2026-10-05T12:00:00.000Z');
  const earlier = new Date('2026-10-03T12:00:00.000Z');

  /** A stored proposal the read could have answered with this status. */
  const stored = (status: BeeProposalStatus) =>
    status === 'expired'
      ? { status: 'open' as const, expiresAt: earlier }
      : { status, expiresAt: later };

  it('offers both answers exactly where the API would take both', () => {
    for (const status of BEE_PROPOSAL_STATUSES) {
      for (const mine of BEE_DECISIONS) {
        for (const theirs of BEE_DECISIONS) {
          const step = beeProposalStepOf({ status, myDecision: mine });
          const takes = (response: 'accept' | 'decline'): boolean => {
            const decision = beeRespondDecision(
              { ...stored(status), mine, theirs: theirs as BeeDecision },
              response,
              now,
            );
            return decision === 'accepted' || decision === 'match' || decision === 'declined';
          };
          const label = `${status}/${mine}/${theirs}`;
          expect(step === 'answer', label).toBe(takes('accept') && takes('decline'));
          if (step !== 'answer')
            expect([takes('accept'), takes('decline')], label).toEqual([false, false]);
        }
      }
    }
  });

  it('says why a card has no buttons', () => {
    expect(beeProposalStepOf({ status: 'open', myDecision: 'accepted' })).toBe('waiting');
    expect(beeProposalStepOf({ status: 'matched', myDecision: 'accepted' })).toBe('matched');
    expect(beeProposalStepOf({ status: 'declined', myDecision: 'pending' })).toBe('declined');
    expect(beeProposalStepOf({ status: 'expired', myDecision: 'pending' })).toBe('expired');
  });
});
