/**
 * Bee and the experiment arms on the phone — the API layer and the words
 * (TASK-105e · `DATE-7`, `FLAG-1`; ADR-160 §3, §7; ADR-161).
 *
 * - `myArms` asks with the phone's platform, parses the answer, and is the
 *   status quo for every surface on any failure or unknown shape — it never
 *   throws, so no screen is taken down by an experiment.
 * - An exposure sends **no arm**: the surface in the path and the platform
 *   hint only; the API's answer is parsed.
 * - Bee's reads are `Read<T>` (a refusal keeps `can()`'s step, a 404 is a
 *   missing section); its writes are checked by the contracts schemas before
 *   any request and their answers parsed.
 * - Every step, page reason and why has a sentence of its own.
 */

import {
  BEE_PROPOSAL_STATUSES,
  BEE_DECISIONS,
  EXPERIMENT_SURFACES,
  beeProposalStepOf,
  type ErrorEnvelope,
  type StandardSchemaV1,
} from '@jeiger/contracts';

const mockAnswer = jest.fn();
/*
 * `api` runs the real schema over whatever the test answers, so a test that
 * answers a wrong shape proves the parse rather than a cast.
 */
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {
    ...actual,
    api: async (request: unknown, schema: StandardSchemaV1) => {
      const value: unknown = await mockAnswer(request);
      const result = await schema['~standard'].validate(value);
      if (result.issues !== undefined) throw new Error('The answer did not parse.');
      return result.value;
    },
  };
});
jest.mock('@/lib/platform', () => ({ clientPlatform: () => 'ios' }));

import { ApiError } from '@/lib/api/client';
import { beeHome, beeProposals, respondToBee, saveBeeAnswers } from '@/lib/api/bee';
import { myArmOf, myArms, noArms, postExposure } from '@/lib/api/experiments';
import { isRefused } from '@/lib/api/refusal';
import { BEE_PAGE_REASON_COPY, BEE_STEP_COPY, beeWhySentence } from '@/lib/bee-copy';

const PROPOSAL_ID = '9b000000-0000-4000-8000-000000000001';
const OTHER = '9b000000-0000-4000-8000-000000000002';
const AT = '2026-10-04T12:00:00.000Z';

const proposal = {
  id: PROPOSAL_ID,
  counterpartId: OTHER,
  reason: null,
  rankedBy: 'answers',
  status: 'open',
  myDecision: 'pending',
  matchId: null,
  expiresAt: AT,
  createdAt: AT,
} as const;

function refusal(status: number, details: Record<string, unknown> = {}): ApiError {
  const envelope: ErrorEnvelope = {
    code: 'forbidden',
    message: 'Not for you.',
    fieldErrors: [],
    details,
  } as ErrorEnvelope;
  return new ApiError(status, envelope);
}

beforeEach(() => {
  mockAnswer.mockReset();
});

describe('experiment arms', () => {
  it('asks with the phone’s platform and reads every surface’s arm', async () => {
    // The contracts record is keyed by the catalogue's enum, so the API answers every surface.
    mockAnswer.mockResolvedValueOnce({
      assignments: { bee_pilot: null, suggest_a_date: null, liked_you_layout: 'list' },
    });
    const arms = await myArms();
    expect(mockAnswer).toHaveBeenCalledWith({ path: '/experiments/assignments?platform=ios' });
    expect(arms).toEqual({ ...noArms(), liked_you_layout: 'list' });
    expect(Object.keys(arms).toSorted()).toEqual(
      EXPERIMENT_SURFACES.map((surface) => surface.key).toSorted(),
    );
  });

  it('is the status quo everywhere when the read fails or answers a shape it does not know', async () => {
    mockAnswer.mockRejectedValueOnce(refusal(401));
    expect(await myArms()).toEqual(noArms());
    mockAnswer.mockResolvedValueOnce({ assignments: { liked_you_layout: 'list' }, extra: 1 });
    expect(await myArms()).toEqual(noArms());
    mockAnswer.mockResolvedValueOnce({ assignments: { not_a_surface: 'x' } });
    expect(await myArmOf('suggest_a_date')).toBeNull();
    expect(Object.values(noArms()).every((arm) => arm === null)).toBe(true);
  });

  it('posts an exposure with the platform only — never an arm — and parses the answer', async () => {
    mockAnswer.mockResolvedValueOnce({ surface: 'suggest_a_date', variant: 'hidden' });
    expect(await postExposure('suggest_a_date')).toEqual({
      surface: 'suggest_a_date',
      variant: 'hidden',
    });
    expect(mockAnswer).toHaveBeenCalledWith({
      method: 'POST',
      path: '/experiments/suggest_a_date/exposures',
      body: { platform: 'ios' },
    });
    mockAnswer.mockResolvedValueOnce({ surface: 'suggest_a_date', variant: 'hidden', arm: 'x' });
    await expect(postExposure('suggest_a_date')).rejects.toThrow('did not parse');
  });
});

describe('Bee', () => {
  it('reads the home and the proposals, parsed', async () => {
    mockAnswer.mockResolvedValueOnce({ offered: false });
    expect(await beeHome()).toEqual({ offered: false });
    expect(mockAnswer).toHaveBeenLastCalledWith({ path: '/me/dating/bee' });

    mockAnswer.mockResolvedValueOnce({ day: '2026-10-04', items: [proposal], reason: null });
    expect(await beeProposals()).toEqual({ day: '2026-10-04', items: [proposal], reason: null });
    expect(mockAnswer).toHaveBeenLastCalledWith({ path: '/me/dating/bee/proposals' });

    // An `offered: false` that carries the questions is not a shape this app draws.
    mockAnswer.mockResolvedValueOnce({ offered: false, questions: [] });
    await expect(beeHome()).rejects.toThrow('did not parse');
  });

  it('keeps can()’s step on a refused read, and a missing section is null', async () => {
    mockAnswer.mockRejectedValueOnce(refusal(403, { reason: 'mode' }));
    const refused = await beeHome();
    expect(refused !== null && isRefused(refused) ? refused.reason : 'not refused').toBe('mode');
    mockAnswer.mockRejectedValueOnce(refusal(404));
    expect(await beeProposals()).toBeNull();
  });

  it('checks the answers before any request, then sends them as given', async () => {
    await expect(saveBeeAnswers([])).rejects.toThrow();
    await expect(
      saveBeeAnswers([
        { questionKey: 'weekend', value: ['hike'] },
        { questionKey: 'weekend', value: ['read'] },
      ]),
    ).rejects.toThrow('Answer each question once.');
    expect(mockAnswer).not.toHaveBeenCalled();

    mockAnswer.mockResolvedValueOnce({ offered: true, questions: [], answers: [], complete: true });
    await saveBeeAnswers([{ questionKey: 'outdoors', value: 4 }]);
    expect(mockAnswer).toHaveBeenCalledWith({
      method: 'PUT',
      path: '/me/dating/bee/answers',
      body: { answers: [{ questionKey: 'outdoors', value: 4 }] },
    });
  });

  it('answers a proposal at its own path and parses whether it matched', async () => {
    mockAnswer.mockResolvedValueOnce({
      proposal: { ...proposal, status: 'matched', myDecision: 'accepted' },
      matched: true,
    });
    expect((await respondToBee(PROPOSAL_ID, 'accept')).matched).toBe(true);
    expect(mockAnswer).toHaveBeenCalledWith({
      method: 'POST',
      path: `/me/dating/bee/proposals/${PROPOSAL_ID}`,
      body: { response: 'accept' },
    });
    mockAnswer.mockResolvedValueOnce({ proposal, matched: 'yes' });
    await expect(respondToBee(PROPOSAL_ID, 'decline')).rejects.toThrow('did not parse');
  });
});

describe('Bee’s words', () => {
  it('has a sentence for every step a card without buttons can be in', () => {
    const steps = new Set(
      BEE_PROPOSAL_STATUSES.flatMap((status) =>
        BEE_DECISIONS.map((myDecision) => beeProposalStepOf({ status, myDecision })),
      ).filter((step) => step !== 'answer'),
    );
    expect([...steps].toSorted()).toEqual(Object.keys(BEE_STEP_COPY).toSorted());
    for (const step of steps) expect(BEE_STEP_COPY[step]('Ben').length).toBeGreaterThan(0);
  });

  it('words each page reason, and why Bee chose somebody', () => {
    expect(Object.keys(BEE_PAGE_REASON_COPY).toSorted()).toEqual([
      'no_location',
      'questionnaire_incomplete',
    ]);
    expect(beeWhySentence({ kind: 'model', reason: 'You both hike.' })).toBe('Bee: You both hike.');
    expect(beeWhySentence({ kind: 'answers' })).toBe('Proposed because your answers are alike.');
    expect(beeWhySentence(null)).toBeNull();
  });
});
