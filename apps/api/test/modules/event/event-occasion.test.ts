/**
 * TASK-251b (PRD §12 q1479, owner 2026-12-02): a party's or a game's limits
 * are enforced on the Meetup they belong to — the host invites at most one
 * fewer than the most guests or players, and a game short of players inside
 * its call-off window is called off on the organizer's own rule.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';

import type { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import type { EventService } from '../../../src/modules/event/lifecycle/event.service.js';
import { EventOccasionService } from '../../../src/modules/event/occasion/event-occasion.service.js';

const GAME = {
  sport: 'pickleball',
  playersMin: 4,
  playersMax: 8,
  skill: 'any',
  gender: 'any',
  waitlist: true,
  hostApproval: false,
  autoCancelHours: 3,
  racket: { format: 'doubles', partner: 'rotate', courts: 2, ballsProvided: false },
};

function service(rows: unknown[], cancel = vi.fn(async (id: string) => ({ id }))) {
  const dataSource = { query: vi.fn(async () => rows) } as unknown as DataSource;
  const lifecycle = { cancelOnOrganizersRule: cancel } as unknown as EventService;
  return {
    occasions: new EventOccasionService(dataSource, {} as EventAccess, lifecycle),
    cancel,
  };
}

const manager = (rows: unknown[]) =>
  ({ query: vi.fn(async () => rows) }) as unknown as EntityManager;

describe('inviteLimitFor', () => {
  it('is one fewer than the most players, and no limit for a plain event', async () => {
    const { occasions } = service([]);
    expect(
      await occasions.inviteLimitFor('e1', manager([{ occasion: 'game', details: GAME }])),
    ).toBe(7);
    expect(await occasions.inviteLimitFor('e1', manager([]))).toBeNull();
  });

  it('reads a row that no longer parses as no limit, never as zero', async () => {
    const { occasions } = service([]);
    expect(
      await occasions.inviteLimitFor(
        'e1',
        manager([{ occasion: 'game', details: { sport: 'x' } }]),
      ),
    ).toBeNull();
  });
});

describe('callOffShortGames', () => {
  const now = new Date('2026-12-05T16:00:00Z');
  const startsAt = new Date('2026-12-05T18:00:00Z');

  it('cancels a short game inside its window, with a reason attendees can read', async () => {
    const { occasions, cancel } = service([
      { id: 'g1', starts_at: startsAt, details: GAME, accepted: 1 },
    ]);
    expect(await occasions.callOffShortGames(now)).toEqual(['g1']);
    expect(cancel).toHaveBeenCalledWith(
      'g1',
      'Called off automatically: fewer than 4 players had said yes 3 hours before the start.',
    );
  });

  it('leaves a game that has its players, and goes on past one that fails', async () => {
    const cancel = vi.fn(async (id: string) => {
      if (id === 'bad') throw new Error('not cancellable');
      return { id };
    });
    const { occasions } = service(
      [
        { id: 'full', starts_at: startsAt, details: GAME, accepted: 3 },
        { id: 'bad', starts_at: startsAt, details: GAME, accepted: 0 },
        { id: 'short', starts_at: startsAt, details: GAME, accepted: 0 },
      ],
      cancel,
    );
    expect(await occasions.callOffShortGames(now)).toEqual(['short']);
    expect(cancel).not.toHaveBeenCalledWith('full', expect.anything());
  });
});
