/**
 * TASK-211b · `RPS-5`: the phone's four "who pays?" calls.
 *
 * - Each press goes to the route and body the web action sends it to
 *   (`apps/web/src/actions/rps-payment.actions.ts`), with the decision's key.
 * - The view is parsed with the contracts schema, never cast.
 * - A 409 (already answered, or the other person moved first) answers `null`,
 *   so the screen re-reads; any other refusal throws for the sheet to say.
 * - The read answers `null` for somebody who is not one of the date's two.
 */

import type { ErrorEnvelope, StandardSchemaV1 } from '@jeiger/contracts';

const mockAnswer = jest.fn();
/* `api` runs the real schema over whatever the test answers (the P104d harness). */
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

import { ApiError } from '@/lib/api/client';
import { answerRpsPayment, rpsPayment, rpsPaymentRequest } from '@/lib/api/rps-payment';

const EVENT = '9a111111-0000-4000-8000-000000000211';

function apiError(status: number, code: ErrorEnvelope['code']): ApiError {
  return new ApiError(status, { code, message: 'Refused.', fieldErrors: [] } as ErrorEnvelope);
}

const VIEW = {
  eventId: EVENT,
  stage: 'asked',
  kind: 'result',
  lost: true,
  loserPct: 100,
  splitSteps: [],
  canCancel: true,
  expiresAt: '2026-11-01T10:00:00.000Z',
} as const;

beforeEach(() => mockAnswer.mockReset());

describe('each press goes where the web action sends it', () => {
  it.each([
    [{ answer: 'yes' } as const, `/events/${EVENT}/rps/confirm`, { pay: true }],
    [{ answer: 'no' } as const, `/events/${EVENT}/rps/confirm`, { pay: false }],
    [{ answer: 'split', loserPct: 70 } as const, `/events/${EVENT}/rps/split`, { loserPct: 70 }],
    [{ answer: 'cancel' } as const, `/events/${EVENT}/rps/cancel`, {}],
  ])('%o → %s', (press, path, body) => {
    expect(rpsPaymentRequest(EVENT, press)).toEqual({ path, body });
  });

  it('posts with the decision’s key and answers the parsed view', async () => {
    mockAnswer.mockResolvedValueOnce({ ...VIEW, stage: 'none', kind: null });
    const next = await answerRpsPayment(EVENT, { answer: 'yes' }, 'm-key-0001');
    expect(mockAnswer).toHaveBeenCalledWith({
      method: 'POST',
      path: `/events/${EVENT}/rps/confirm`,
      body: { pay: true },
      idempotencyKey: 'm-key-0001',
    });
    expect(next?.stage).toBe('none');
  });

  it('a wrong shape fails the parse rather than reaching the sheet', async () => {
    mockAnswer.mockResolvedValueOnce({ ...VIEW, stage: 'paid' });
    await expect(answerRpsPayment(EVENT, { answer: 'yes' }, 'm-key-0002')).rejects.toThrow(
      'did not parse',
    );
  });
});

describe('refusals', () => {
  it('a 409 answers null: nothing waits on this person, so the screen re-reads', async () => {
    mockAnswer.mockRejectedValueOnce(apiError(409, 'conflict'));
    await expect(answerRpsPayment(EVENT, { answer: 'no' }, 'm-key-0003')).resolves.toBeNull();
  });

  it('any other refusal throws for the sheet to say', async () => {
    mockAnswer.mockRejectedValueOnce(apiError(400, 'validation_failed'));
    await expect(
      answerRpsPayment(EVENT, { answer: 'split', loserPct: 55 }, 'm-key-0004'),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('the read', () => {
  it('parses the view', async () => {
    mockAnswer.mockResolvedValueOnce(VIEW);
    await expect(rpsPayment(EVENT)).resolves.toEqual(VIEW);
    expect(mockAnswer).toHaveBeenCalledWith({ path: `/events/${EVENT}/rps/payment` });
  });

  it.each([403, 404])('answers null on a %i: not one of the date’s two people', async (status) => {
    mockAnswer.mockRejectedValueOnce(apiError(status, status === 403 ? 'forbidden' : 'not_found'));
    await expect(rpsPayment(EVENT)).resolves.toBeNull();
  });

  it('throws anything else', async () => {
    mockAnswer.mockRejectedValueOnce(apiError(500, 'internal_error'));
    await expect(rpsPayment(EVENT)).rejects.toBeInstanceOf(ApiError);
  });
});
