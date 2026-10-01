/**
 * The phone's RSVP write carries the registration answers, and a refusal is
 * read for the question it names (P100j · TASK-100j; ADR-139).
 */

import type { ErrorEnvelope } from '@jeiger/contracts';

const mockApiVoid = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiVoid: (...args: unknown[]) => mockApiVoid(...args) };
});

import { ApiError } from '@/lib/api/client';
import { setRsvp } from '@/lib/api/events';
import { answerProblemOf } from '@/lib/registration-copy';

beforeEach(() => mockApiVoid.mockReset().mockResolvedValue(undefined));

describe('setRsvp', () => {
  it('sends the answers with Going, and none by default', async () => {
    const answers = [{ questionId: 'terms', value: true }];
    await setRsvp('e-1', 'going', 2, answers);
    await setRsvp('e-1', 'maybe');
    expect(mockApiVoid.mock.calls.map(([request]) => (request as { body: unknown }).body)).toEqual([
      { response: 'going', guests: 2, answers },
      { response: 'maybe', guests: 0, answers: [] },
    ]);
  });

  it('withdraws with a DELETE that carries nothing', async () => {
    await setRsvp('e-1', 'not_going', 0, [{ questionId: 'terms', value: true }]);
    expect(mockApiVoid).toHaveBeenCalledWith({ method: 'DELETE', path: '/events/e-1/rsvp' });
  });
});

const refusal = (details: Record<string, unknown>) =>
  new ApiError(400, {
    code: 'validation_failed',
    message: 'Refused.',
    fieldErrors: [],
    details,
  } as ErrorEnvelope);

describe('answerProblemOf', () => {
  it('names the question and its problem, and nothing for any other refusal', () => {
    expect(
      answerProblemOf(refusal({ reason: 'invalid', questionId: 'tel', problem: 'not_a_phone' })),
    ).toEqual({ fieldId: 'tel', code: 'not_a_phone' });
    expect(answerProblemOf(refusal({ reason: 'capacity_reached' }))).toBeNull();
    expect(answerProblemOf(new Error('offline'))).toBeNull();
  });
});
