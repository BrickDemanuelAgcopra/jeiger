/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338): every transition of "will you
 * pay for the date?", with the forged answers the operator's amendment (e)
 * asks to be refused — the winner, a stranger, a second answer: 409.
 *
 * The service runs against an in-memory `rps_payment_confirmations` that keeps
 * the table's one structural rule (one open question per event and person);
 * the binding, the event port and the notifier are recorders. The real tables
 * are in `rps.integration.test.ts` and `rps-challenge.integration.test.ts`.
 */

import { describe, expect, it, vi } from 'vitest';

import { RpsPaymentService } from '../../../src/modules/costshare/binding/rps-payment.service.js';
import type { RpsPaymentConfirmationRow } from '../../../src/modules/costshare/entities/cost-share.entity.js';

const EVENT = 'e2111111-0000-4000-8000-000000000001';
const ORGANIZER = 'a2111111-0000-4000-8000-000000000001';
const INVITEE = 'a2111111-0000-4000-8000-000000000002';
const STRANGER = 'a2111111-0000-4000-8000-0000000000ff';
const PCT_STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

type Question = Pick<RpsPaymentConfirmationRow, 'userId' | 'kind' | 'loserUserId' | 'loserPct'>;

function build(options: { readonly cancel?: 'cancelled' | 'not_cancellable' } = {}) {
  const event = {
    eventId: EVENT,
    type: 'date',
    status: 'published' as string,
    state: 'PartiallyAccepted' as string,
    organizerUserId: ORGANIZER,
    inviteExpiresAt: new Date('2026-11-01T12:00:00Z'),
    participants: [{ id: 'p1', userId: INVITEE }],
  };
  const rows: RpsPaymentConfirmationRow[] = [];
  let clock = 0;

  const store = {
    paymentQuestions: vi.fn(async () => rows.map((row) => ({ ...row }))),
    askPayment: vi.fn(async (questions: readonly (Question & { eventId: string })[]) => {
      for (const question of questions) {
        if (rows.some((row) => row.answer === null && row.userId === question.userId)) continue;
        clock += 1;
        rows.push({
          id: `q${String(clock)}`,
          answer: null,
          askedAt: new Date(clock * 1000),
          answeredAt: null,
          ...question,
        });
      }
    }),
    answerPayment: vi.fn(async (id: string, answer: RpsPaymentConfirmationRow['answer']) => {
      const row = rows.find((candidate) => candidate.id === id && candidate.answer === null);
      if (row === undefined) return false;
      row.answer = answer;
      row.answeredAt = new Date();
      return true;
    }),
  };
  const binding = {
    confirm: vi.fn(async () => {
      event.state = 'Confirmed';
      return true;
    }),
    writeSplit: vi.fn(async () => true),
    announceConfirmed: vi.fn(async () => undefined),
  };
  const events = {
    snapshot: vi.fn(async () => ({ ...event })),
    lockForNegotiation: vi.fn(async () => ({ ...event })),
  };
  const hooks: { beforeGameCancel?: () => Promise<void> } = {};
  const cancels = {
    // The event module re-reads the state under its own row lock (EventService).
    cancelAsGameLoser: vi.fn(async () => {
      await hooks.beforeGameCancel?.();
      if (event.state !== 'PartiallyAccepted') return 'not_cancellable';
      const outcome = options.cancel ?? 'cancelled';
      if (outcome === 'cancelled') event.status = 'cancelled';
      return outcome;
    }),
  };
  const notifier = { rpsPayment: vi.fn(async (..._args: unknown[]) => undefined) };
  const config = { get: vi.fn(async () => PCT_STEPS) };
  const dataSource = {
    transaction: async <T>(run: (manager: never) => Promise<T>) => run({} as never),
  };

  const service = new RpsPaymentService(
    dataSource as never,
    events as never,
    cancels as never,
    store as never,
    binding as never,
    config as never,
    notifier as never,
  );
  /** What the binding does when a game is decided: the loser is asked about 100%. */
  const lose = async (loser: string) =>
    store.askPayment([
      { eventId: EVENT, userId: loser, kind: 'result', loserUserId: loser, loserPct: 100 },
    ]);
  /** What the binding does on the outage fallback: both are asked about 50%. */
  const fallBack = async () =>
    store.askPayment(
      [ORGANIZER, INVITEE].map((userId) => ({
        eventId: EVENT,
        userId,
        kind: 'fallback' as const,
        loserUserId: null,
        loserPct: 50,
      })),
    );
  return { service, event, rows, store, binding, cancels, notifier, hooks, lose, fallBack };
}

const NOT_ASKED = { reason: 'illegal_transition' };

describe('the loser is asked (the result)', () => {
  it('shows the loser the question, the winner a wait, and a stranger nothing (404)', async () => {
    const world = build();
    await world.lose(INVITEE);

    expect(await world.service.view(INVITEE, EVENT)).toEqual({
      eventId: EVENT,
      stage: 'asked',
      kind: 'result',
      lost: true,
      loserPct: 100,
      splitSteps: [],
      canCancel: true,
      expiresAt: '2026-11-01T12:00:00.000Z',
    });
    expect(await world.service.view(ORGANIZER, EVENT)).toMatchObject({
      stage: 'waiting',
      lost: false,
      canCancel: false,
    });
    await expect(world.service.view(STRANGER, EVENT)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('Yes confirms the event (rps_resolved), announces it, and tells the winner', async () => {
    const world = build();
    await world.lose(INVITEE);

    await world.service.confirm(INVITEE, EVENT, true);

    expect(world.binding.confirm).toHaveBeenCalledTimes(1);
    expect(world.binding.announceConfirmed).toHaveBeenCalledWith(EVENT);
    expect(world.notifier.rpsPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: INVITEE,
        recipientUserIds: [ORGANIZER],
        decision: 'confirmed they will pay for the date.',
        stateText: 'The date is confirmed.',
      }),
    );
    expect(world.rows[0]).toMatchObject({ answer: 'yes' });
  });

  it('works the same when the organizer lost', async () => {
    const world = build();
    await world.lose(ORGANIZER);

    await world.service.confirm(ORGANIZER, EVENT, true);

    expect(world.binding.confirm).toHaveBeenCalledTimes(1);
  });

  it('refuses a forged Yes: the winner, a stranger, and a second answer get 409', async () => {
    const world = build();
    await world.lose(INVITEE);

    await expect(world.service.confirm(ORGANIZER, EVENT, true)).rejects.toMatchObject(NOT_ASKED);
    await expect(world.service.confirm(STRANGER, EVENT, true)).rejects.toMatchObject(NOT_ASKED);
    expect(world.binding.confirm).not.toHaveBeenCalled();

    await world.service.confirm(INVITEE, EVENT, true);
    await expect(world.service.confirm(INVITEE, EVENT, true)).rejects.toMatchObject(NOT_ASKED);
    expect(world.binding.confirm).toHaveBeenCalledTimes(1);
  });

  it('No charges nothing and hands the loser the split picker (100 … 50) and Cancel', async () => {
    const world = build();
    await world.lose(INVITEE);

    const view = await world.service.confirm(INVITEE, EVENT, false);

    expect(world.binding.confirm).not.toHaveBeenCalled();
    expect(world.binding.announceConfirmed).not.toHaveBeenCalled();
    expect(view).toMatchObject({
      stage: 'choosing',
      lost: true,
      splitSteps: [100, 90, 80, 70, 60, 50],
      canCancel: true,
    });
    expect(await world.service.view(ORGANIZER, EVENT)).toMatchObject({ stage: 'waiting' });
    expect(world.notifier.rpsPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserIds: [ORGANIZER],
        decision: 'would rather not pay the whole cost, and is choosing another split.',
        stateText: 'Nothing is charged until it is confirmed.',
      }),
    );
  });

  it('an event that moved on (expired, cancelled, confirmed) asks nothing', async () => {
    const world = build();
    await world.lose(INVITEE);
    world.event.state = 'Expired';

    expect(await world.service.view(INVITEE, EVENT)).toMatchObject({ stage: 'none' });
    await expect(world.service.confirm(INVITEE, EVENT, true)).rejects.toMatchObject(NOT_ASKED);
    expect(world.binding.confirm).not.toHaveBeenCalled();
  });
});

describe('a split after No: the loser picks, the winner confirms', () => {
  async function choosing() {
    const world = build();
    await world.lose(INVITEE);
    await world.service.confirm(INVITEE, EVENT, false);
    world.notifier.rpsPayment.mockClear();
    return world;
  }

  it('the loser proposes 70; the winner is asked about it', async () => {
    const world = await choosing();

    await world.service.split(INVITEE, EVENT, 70);

    expect(world.binding.writeSplit).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: EVENT }),
      { winnerUserId: ORGANIZER, loserUserId: INVITEE, loserPct: 70 },
      expect.anything(),
    );
    expect(await world.service.view(ORGANIZER, EVENT)).toMatchObject({
      stage: 'asked',
      kind: 'split',
      lost: false,
      loserPct: 70,
      canCancel: false,
    });
    expect(await world.service.view(INVITEE, EVENT)).toMatchObject({ stage: 'waiting' });
    expect(world.notifier.rpsPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserIds: [ORGANIZER],
        decision: 'proposed a split: they pay 70% and you pay 30%. Open the event to confirm it.',
      }),
    );
  });

  it.each([40, 55, 101])('refuses a split of %i (not a step of 50 and up)', async (pct) => {
    const world = await choosing();

    await expect(world.service.split(INVITEE, EVENT, pct)).rejects.toMatchObject({
      reason: 'invalid',
      details: { splitSteps: [100, 90, 80, 70, 60, 50] },
    });
    expect(world.binding.writeSplit).not.toHaveBeenCalled();
  });

  it('only the loser picks, and only when it is their turn (409)', async () => {
    const world = await choosing();

    await expect(world.service.split(ORGANIZER, EVENT, 70)).rejects.toMatchObject(NOT_ASKED);
    await expect(world.service.split(STRANGER, EVENT, 70)).rejects.toMatchObject(NOT_ASKED);
    await world.service.split(INVITEE, EVENT, 70);
    // While the winner decides, the loser cannot pick again.
    await expect(world.service.split(INVITEE, EVENT, 60)).rejects.toMatchObject(NOT_ASKED);

    const fresh = build();
    await fresh.lose(INVITEE);
    // Before a No there is nothing to pick.
    await expect(fresh.service.split(INVITEE, EVENT, 70)).rejects.toMatchObject(NOT_ASKED);
  });

  it('the winner’s Yes confirms the split', async () => {
    const world = await choosing();
    await world.service.split(INVITEE, EVENT, 70);

    await world.service.confirm(ORGANIZER, EVENT, true);

    expect(world.binding.confirm).toHaveBeenCalledTimes(1);
    expect(world.binding.announceConfirmed).toHaveBeenCalledWith(EVENT);
    expect(world.notifier.rpsPayment).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actorUserId: ORGANIZER,
        recipientUserIds: [INVITEE],
        decision: 'agreed to your split.',
      }),
    );
  });

  it('the winner’s No hands the choice back to the loser, and nothing is charged', async () => {
    const world = await choosing();
    await world.service.split(INVITEE, EVENT, 70);

    await world.service.confirm(ORGANIZER, EVENT, false);

    expect(world.binding.confirm).not.toHaveBeenCalled();
    expect(await world.service.view(INVITEE, EVENT)).toMatchObject({
      stage: 'choosing',
      canCancel: true,
    });
    // …and the loser may pick again.
    await world.service.split(INVITEE, EVENT, 60);
    expect(await world.service.view(ORGANIZER, EVENT)).toMatchObject({
      stage: 'asked',
      kind: 'split',
      loserPct: 60,
    });
  });

  it('the loser cannot answer the winner’s question for them (409)', async () => {
    const world = await choosing();
    await world.service.split(INVITEE, EVENT, 70);

    await expect(world.service.confirm(INVITEE, EVENT, true)).rejects.toMatchObject(NOT_ASKED);
    expect(world.binding.confirm).not.toHaveBeenCalled();
  });
});

describe('Cancel the date (amendment d)', () => {
  it('the loser cancels from the result: the event module cancels, nobody pays, both hear', async () => {
    const world = build();
    await world.lose(INVITEE);

    const view = await world.service.cancel(INVITEE, EVENT);

    expect(world.cancels.cancelAsGameLoser).toHaveBeenCalledWith(
      EVENT,
      INVITEE,
      'The date was cancelled after the Rock-Paper-Scissors match.',
    );
    expect(world.binding.confirm).not.toHaveBeenCalled();
    expect(world.rows[0]).toMatchObject({ answer: 'cancel' });
    expect(view).toMatchObject({ stage: 'none' });
    expect(world.notifier.rpsPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: INVITEE,
        recipientUserIds: [INVITEE, ORGANIZER],
        decision: 'cancelled the date. Nobody is charged.',
        stateText: 'The date is cancelled.',
      }),
    );
  });

  it('the loser may cancel while choosing a split, too', async () => {
    const world = build();
    await world.lose(ORGANIZER);
    await world.service.confirm(ORGANIZER, EVENT, false);

    await world.service.cancel(ORGANIZER, EVENT);

    expect(world.cancels.cancelAsGameLoser).toHaveBeenCalledWith(
      EVENT,
      ORGANIZER,
      expect.any(String),
    );
  });

  it('the winner and a stranger cannot cancel through it, nor can a second cancel (409)', async () => {
    const world = build();
    await world.lose(INVITEE);

    await expect(world.service.cancel(ORGANIZER, EVENT)).rejects.toMatchObject(NOT_ASKED);
    await expect(world.service.cancel(STRANGER, EVENT)).rejects.toMatchObject(NOT_ASKED);
    expect(world.cancels.cancelAsGameLoser).not.toHaveBeenCalled();

    await world.service.cancel(INVITEE, EVENT);
    await expect(world.service.cancel(INVITEE, EVENT)).rejects.toMatchObject(NOT_ASKED);
    expect(world.cancels.cancelAsGameLoser).toHaveBeenCalledTimes(1);
  });

  it('Yes first, then Cancel: 409, and the date stays confirmed', async () => {
    const world = build();
    await world.lose(INVITEE);

    await world.service.confirm(INVITEE, EVENT, true);

    await expect(world.service.cancel(INVITEE, EVENT)).rejects.toMatchObject(NOT_ASKED);
    expect(world.event).toMatchObject({ status: 'published', state: 'Confirmed' });
  });

  it('a Yes landing between Cancel’s check and the event’s cancel wins: 409, nothing cancelled', async () => {
    const world = build();
    await world.lose(INVITEE);
    world.hooks.beforeGameCancel = async () => {
      await world.service.confirm(INVITEE, EVENT, true);
    };

    await expect(world.service.cancel(INVITEE, EVENT)).rejects.toMatchObject(NOT_ASKED);

    expect(world.event).toMatchObject({ status: 'published', state: 'Confirmed' });
    expect(world.binding.confirm).toHaveBeenCalledTimes(1);
    expect(world.rows[0]).toMatchObject({ answer: 'yes' });
    expect(world.notifier.rpsPayment).not.toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'cancelled the date. Nobody is charged.' }),
    );
  });

  it('the winner cannot cancel while deciding a split (409)', async () => {
    const world = build();
    await world.lose(INVITEE);
    await world.service.confirm(INVITEE, EVENT, false);
    await world.service.split(INVITEE, EVENT, 70);

    await expect(world.service.cancel(ORGANIZER, EVENT)).rejects.toMatchObject(NOT_ASKED);
  });

  it('past the cancel cutoff, it is refused (409) and the question stays open', async () => {
    const world = build({ cancel: 'not_cancellable' });
    await world.lose(INVITEE);

    await expect(world.service.cancel(INVITEE, EVENT)).rejects.toMatchObject(NOT_ASKED);
    expect(world.rows[0]).toMatchObject({ answer: null });
  });
});

describe('the outage fallback: both are asked about 50/50', () => {
  it('confirms only on the second Yes', async () => {
    const world = build();
    await world.fallBack();

    expect(await world.service.view(INVITEE, EVENT)).toMatchObject({
      stage: 'asked',
      kind: 'fallback',
      lost: null,
      loserPct: 50,
      canCancel: false,
    });

    await world.service.confirm(INVITEE, EVENT, true);
    expect(world.binding.confirm).not.toHaveBeenCalled();
    expect(await world.service.view(INVITEE, EVENT)).toMatchObject({ stage: 'waiting' });

    await world.service.confirm(ORGANIZER, EVENT, true);
    expect(world.binding.confirm).toHaveBeenCalledTimes(1);
  });

  it('one No ends it for both: nobody pays it, and the other question is moot (409)', async () => {
    const world = build();
    await world.fallBack();

    await world.service.confirm(ORGANIZER, EVENT, false);

    expect(await world.service.view(INVITEE, EVENT)).toMatchObject({ stage: 'none' });
    await expect(world.service.confirm(INVITEE, EVENT, true)).rejects.toMatchObject(NOT_ASKED);
    expect(world.binding.confirm).not.toHaveBeenCalled();
  });

  it('offers no Cancel the date and no split: nobody lost', async () => {
    const world = build();
    await world.fallBack();

    await expect(world.service.cancel(INVITEE, EVENT)).rejects.toMatchObject(NOT_ASKED);
    await expect(world.service.split(INVITEE, EVENT, 70)).rejects.toMatchObject(NOT_ASKED);
  });
});
