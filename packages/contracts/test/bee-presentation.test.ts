/**
 * The client rules for Bee and the experiment arms (TASK-105e · `DATE-7`,
 * `FLAG-1`; ADR-160 §7, ADR-161), moved here from the web so the phone draws
 * the same answers.
 *
 * - Each arm table holds exactly the catalogue's variants; a `null` or unknown
 *   arm draws the control, and an arm never widens its flag.
 * - A proposal card offers both answers exactly where `beeRespondDecision`
 *   would take both — swept over every status × my answer × theirs.
 * - A draft round-trips through `beeAnswersOfDraft`: nothing picked is never
 *   sent, and the list sent is in the questions' order, so a refusal of
 *   `answers.N` lands on the N-th question sent.
 * - Why Bee chose somebody never claims the answers' ranking for a model pick.
 */

import { describe, expect, it } from 'vitest';

import {
  BEE_DECISIONS,
  BEE_PROPOSAL_STATUSES,
  beeRespondDecision,
  type BeeDecision,
  type BeeProposalStatus,
} from '../src/bee.js';
import {
  beeAnswersOfDraft,
  beeDraftOf,
  beeErrorsByQuestion,
  beeProposalStepOf,
  beeText,
  beeUnansweredRequired,
  beeWhyOf,
} from '../src/bee-presentation.js';
import {
  LIKED_YOU_LAYOUTS,
  SUGGEST_A_DATE_OFFERED,
  likedYouLayoutOf,
  suggestADateOffered,
} from '../src/experiment-arms.js';
import {
  EXPERIMENT_SURFACES,
  experimentControl,
  type ExperimentSurface,
} from '../src/experiments.js';

const variantsOf = (surface: ExperimentSurface): readonly string[] =>
  EXPERIMENT_SURFACES.find((definition) => definition.key === surface)?.variants ?? [];

describe('arm tables', () => {
  it.each([
    ['liked_you_layout', LIKED_YOU_LAYOUTS],
    ['suggest_a_date', SUGGEST_A_DATE_OFFERED],
  ] as const)('%s renders exactly the catalogue’s variants, each differently', (surface, table) => {
    expect(Object.keys(table).toSorted()).toEqual([...variantsOf(surface)].toSorted());
    expect(new Set(Object.values(table)).size).toBe(variantsOf(surface).length);
  });

  it('Liked You: list for the list arm, the control otherwise', () => {
    expect(experimentControl('liked_you_layout')).toBe('grid');
    expect(likedYouLayoutOf('list')).toBe('list');
    expect(likedYouLayoutOf('grid')).toBe('grid');
    expect(likedYouLayoutOf(null)).toBe('grid');
    expect(likedYouLayoutOf('carousel')).toBe('grid');
    expect(likedYouLayoutOf('toString')).toBe('grid');
  });

  it('Suggest a Date: held back by the hidden arm, never widened past the flag', () => {
    expect(suggestADateOffered(true, null)).toBe(true);
    expect(suggestADateOffered(true, 'shown')).toBe(true);
    expect(suggestADateOffered(true, 'hidden')).toBe(false);
    expect(suggestADateOffered(true, 'something-new')).toBe(true);
    for (const arm of [null, 'shown', 'hidden', 'something-new']) {
      expect(suggestADateOffered(false, arm)).toBe(false);
    }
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
});

describe('the draft', () => {
  const questions = [
    { key: 'weekend', required: true },
    { key: 'cuisines', required: false },
    { key: 'outdoors', required: true },
    { key: 'pets', required: false },
  ] as const;

  it('round-trips the saved answers in the questions’ order, leaving out nothing picked', () => {
    const saved = [
      { questionKey: 'outdoors', value: 4 },
      { questionKey: 'cuisines', value: ['thai', 'ramen'] },
      { questionKey: 'weekend', value: ['hike'] },
    ];
    const draft = beeDraftOf(questions, saved);
    expect(draft).toEqual({
      weekend: ['hike'],
      cuisines: ['thai', 'ramen'],
      outdoors: 4,
      pets: null,
    });
    expect(beeAnswersOfDraft(questions, draft)).toEqual([
      { questionKey: 'weekend', value: ['hike'] },
      { questionKey: 'cuisines', value: ['thai', 'ramen'] },
      { questionKey: 'outdoors', value: 4 },
    ]);
  });

  it('never sends an emptied multi-choice or a missing scale, and names the required gaps', () => {
    const draft = { weekend: [], cuisines: [], outdoors: null };
    expect(beeAnswersOfDraft(questions, draft)).toEqual([]);
    expect(beeUnansweredRequired(questions, draft)).toEqual(['weekend', 'outdoors']);
  });

  it('copies the picks, so a later edit of the draft cannot change what was sent', () => {
    const picks = ['thai'];
    const [sent] = beeAnswersOfDraft([{ key: 'cuisines' }], { cuisines: picks });
    picks.push('ramen');
    expect(sent?.value).toEqual(['thai']);
  });

  it('lands answers.N on the N-th question sent, and the rest on the form', () => {
    const sent = beeAnswersOfDraft(questions, { weekend: ['hike'], outdoors: 9 });
    expect(
      beeErrorsByQuestion(
        [
          { path: 'answers.1.value', message: 'Pick a point from 1 to 5.' },
          { path: 'answers', message: 'Lost.' },
        ],
        sent,
      ),
    ).toEqual({ outdoors: 'Pick a point from 1 to 5.', '': 'Lost.' });
  });

  it('reads the reader’s language, then English, then whatever there is', () => {
    expect(beeText({ en: 'Hike', es: 'Caminata' }, 'es')).toBe('Caminata');
    expect(beeText({ en: 'Hike' }, 'fr')).toBe('Hike');
    expect(beeText({ de: 'Wandern' }, 'fr')).toBe('Wandern');
  });
});

describe('beeWhyOf', () => {
  it('is the model’s sentence, the answers’ ranking, or nothing — never the answers for a model pick', () => {
    expect(beeWhyOf({ reason: 'You both hike.', rankedBy: 'model' })).toEqual({
      kind: 'model',
      reason: 'You both hike.',
    });
    expect(beeWhyOf({ reason: null, rankedBy: 'answers' })).toEqual({ kind: 'answers' });
    expect(beeWhyOf({ reason: null, rankedBy: 'model' })).toBeNull();
  });
});
