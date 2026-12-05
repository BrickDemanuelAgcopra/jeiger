/**
 * TASK-262 / TASK-262b (`EVT-24`, PRD §12 q1486): a friendly game's scores.
 *
 * - Only a game takes them, only after it has started, only from the people
 *   playing.
 * - A confirmed result of a competitive game goes to the ratings; a friendly
 *   game's never does.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventGameResultsService } from '../../../src/modules/event/results/event-game-results.service.js';
import { GameResultRatingsRegistry } from '../../../src/modules/event/results/game-result-ratings.port.js';
import { EventGuestListRegistry } from '../../../src/modules/event/access/event-guest-list.registry.js';
import { eventRow } from './support/event-fakes.js';

const HOST = '0b1c2d3e-4f50-4617-8829-3a4b5c6d7e80';
const PLAYER = '1c2d3e4f-5061-4728-893a-4b5c6d7e8f90';
const STRANGER = '3e4f5061-7283-494a-ab5c-6d7e8f900112';
const RESULT = '4f506172-8394-4a5b-bc6d-7e8f90011223';
const START = new Date('2027-03-06T18:00:00.000Z');
const AFTER = new Date('2027-03-06T19:00:00.000Z');

const row = {
  id: RESULT,
  round: 1,
  sides: [
    { label: 'Ana & Ben', userIds: [HOST] },
    { label: 'Cy & Di', userIds: [PLAYER] },
  ],
  score: [11, 7],
  entered_by: HOST,
  confirmed_by: PLAYER,
  confirmed_at: AFTER,
  created_at: AFTER,
};

function build(options: { competitive?: boolean; occasion?: 'game' | 'party' } = {}) {
  const event = eventRow({ type: 'meetup', status: 'published', startsAt: START });
  const query = vi.fn(async () => [row]);
  const access = {
    loadVisible: vi.fn(async () => event),
    canEdit: vi.fn(async (userId: string) => userId === HOST),
  };
  const store = { participantsFor: vi.fn(async () => [{ userId: PLAYER }]) };
  const occasions = {
    occasionOf: vi.fn(async () => ({
      occasion:
        options.occasion === 'party'
          ? { occasion: 'party', details: {} }
          : {
              occasion: 'game',
              details: { sport: 'pickleball', competitive: options.competitive },
            },
    })),
  };
  const ratings = new GameResultRatingsRegistry();
  const recordConfirmed = vi.fn(async () => undefined);
  ratings.register({ recordConfirmed });
  const service = new EventGameResultsService(
    { query } as never,
    access as never,
    store as never,
    occasions as never,
    new EventGuestListRegistry(),
    ratings,
  );
  return { service, query, recordConfirmed };
}

const write = {
  round: 1,
  sides: [
    { label: 'Ana & Ben', userIds: [] },
    { label: 'Cy & Di', userIds: [] },
  ],
  score: [11, 7],
} as const;

describe('entering a result (TASK-262)', () => {
  it('takes one from somebody playing, after the start', async () => {
    const { service, query } = build();
    await service.enter(PLAYER, 'e', { ...write, sides: [...write.sides] } as never, AFTER);
    expect(query).toHaveBeenCalledOnce();
  });

  it('refuses before the start, a stranger, and a party', async () => {
    const before = new Date(START.getTime() - 60_000);
    await expect(build().service.enter(PLAYER, 'e', write as never, before)).rejects.toThrow(
      /once the game has started/u,
    );
    await expect(build().service.enter(STRANGER, 'e', write as never, AFTER)).rejects.toThrow();
    await expect(
      build({ occasion: 'party' }).service.enter(HOST, 'e', write as never, AFTER),
    ).rejects.toThrow(/Only a friendly game/u);
  });
});

describe('confirming a result (TASK-262b)', () => {
  it('sends a competitive game’s confirmed result to the ratings', async () => {
    const { service, recordConfirmed } = build({ competitive: true });
    const result = await service.confirm(PLAYER, 'e', RESULT, AFTER);
    expect(result.confirmedBy).toBe(PLAYER);
    expect(recordConfirmed).toHaveBeenCalledWith(
      expect.objectContaining({ sport: 'pickleball', result }),
    );
  });

  it('never sends a friendly game’s', async () => {
    const { service, recordConfirmed } = build({ competitive: false });
    await service.confirm(PLAYER, 'e', RESULT, AFTER);
    expect(recordConfirmed).not.toHaveBeenCalled();
  });

  it('refuses when nothing was left to confirm (already, or one’s own)', async () => {
    const { service, query } = build({ competitive: true });
    query.mockResolvedValueOnce([]);
    await expect(service.confirm(HOST, 'e', RESULT, AFTER)).rejects.toThrow(/somebody else/u);
  });
});
