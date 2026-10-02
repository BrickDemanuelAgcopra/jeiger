/**
 * P102a · `RPS-8`: the economy's edges that need no database — the earn
 * listener's reading of `rps.result`, the refusals as HTTP, and the room's
 * join-time cosmetics read. The rules themselves are `@jeiger/contracts`'
 * (property-tested there) and the service is proved against PostgreSQL in
 * `test/integration/virtual-goods.integration.test.ts`.
 */

import {
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SEAT_COSMETICS, type DomainEventEnvelope } from '@jeiger/contracts';

import { RpsEarnListener } from '../../../src/modules/game/economy/earn.listener.js';
import { asEconomyHttp } from '../../../src/modules/game/economy/virtual-goods.controller.js';
import {
  VirtualGoodsRefusedError,
  dropRollOf,
} from '../../../src/modules/game/economy/virtual-goods.service.js';
import { GameInternalController } from '../../../src/modules/game/internal/game-internal.controller.js';

const GAME = '0e0e0e0e-1010-4010-8010-101010101010';
const WINNER = '0e0e0e0e-2020-4020-8020-202020202020';
const LOSER = '0e0e0e0e-3030-4030-8030-303030303030';

const envelope = (payload: Record<string, unknown>): DomainEventEnvelope =>
  ({ name: 'rps.result', subject: { type: 'game', id: GAME }, payload }) as never;

const listenerWith = (
  earnFromGame = vi.fn(async () => [{ userId: WINNER, coins: 5, dropped: null }]),
) => ({
  earnFromGame,
  listener: new RpsEarnListener({ earnFromGame } as never),
});

describe('RpsEarnListener', () => {
  it('hands a decided game to the service', async () => {
    const { earnFromGame, listener } = listenerWith();
    expect(
      await listener.handle(
        envelope({ gameId: GAME, winnerId: WINNER, loserId: LOSER, byForfeit: false }),
      ),
    ).toBe(1);
    expect(earnFromGame).toHaveBeenCalledWith({
      gameId: GAME,
      winnerId: WINNER,
      loserId: LOSER,
      byForfeit: false,
    });
  });

  it('treats an envelope that does not say how the game ended as a forfeit — unknown earns nothing', async () => {
    const { earnFromGame, listener } = listenerWith();
    await listener.handle(envelope({ gameId: GAME, winnerId: WINNER, loserId: LOSER }));
    expect(earnFromGame).toHaveBeenCalledWith(expect.objectContaining({ byForfeit: true }));
  });

  it('ignores a malformed envelope and acknowledges a failure', async () => {
    const { earnFromGame, listener } = listenerWith(
      vi.fn(async () => Promise.reject(new Error('down'))),
    );
    expect(await listener.handle(envelope({ gameId: GAME }))).toBe(0);
    expect(earnFromGame).not.toHaveBeenCalled();
    expect(
      await listener.handle(
        envelope({ gameId: GAME, winnerId: WINNER, loserId: LOSER, byForfeit: false }),
      ),
    ).toBe(0);
  });
});

describe('the refusals as HTTP', () => {
  it('is 404 for an unknown item, 403 for the age gate, 422 for the rest, with the guard’s reasons', () => {
    expect(asEconomyHttp(new VirtualGoodsRefusedError('unknown_item', 'x'))).toBeInstanceOf(
      NotFoundException,
    );
    expect(asEconomyHttp(new VirtualGoodsRefusedError('age', 'x'))).toBeInstanceOf(
      ForbiddenException,
    );
    expect(asEconomyHttp(new VirtualGoodsRefusedError('age_unknown', 'x'))).toBeInstanceOf(
      ForbiddenException,
    );
    const refused = asEconomyHttp(
      new VirtualGoodsRefusedError('compliance', 'x', [
        { reason: 'cash_out_semantics', detail: 'cash' },
      ]),
    );
    expect(refused).toBeInstanceOf(UnprocessableEntityException);
    expect((refused as UnprocessableEntityException).getResponse()).toEqual({
      message: 'x',
      reason: 'compliance',
      violations: [{ reason: 'cash_out_semantics', detail: 'cash' }],
    });
    const other = new Error('boom');
    expect(asEconomyHttp(other)).toBe(other);
  });
});

describe('GET /internal/game/rooms/:gameId/cosmetics', () => {
  const controllerWith = (game: unknown) => {
    const seats = new Map([
      [WINNER, { ...DEFAULT_SEAT_COSMETICS, arenaSkin: 'phobos' }],
      [LOSER, DEFAULT_SEAT_COSMETICS],
    ]);
    const cosmeticsOf = vi.fn(async () => seats);
    const controller = new GameInternalController(
      { byId: async () => game } as never,
      {} as never,
      {} as never,
      { cosmeticsOf } as never,
    );
    return { controller, cosmeticsOf };
  };

  it('answers each seat by its player', async () => {
    const { controller, cosmeticsOf } = controllerWith({
      id: GAME,
      challengerId: WINNER,
      challengeeId: LOSER,
    });
    expect(await controller.cosmetics({ gameId: GAME })).toEqual({
      challenger: { ...DEFAULT_SEAT_COSMETICS, arenaSkin: 'phobos' },
      challengee: DEFAULT_SEAT_COSMETICS,
    });
    expect(cosmeticsOf).toHaveBeenCalledWith([WINNER, LOSER]);
  });

  it('is 404 for a game that does not exist', async () => {
    const { controller } = controllerWith(null);
    await expect(controller.cosmetics({ gameId: GAME })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('dropRollOf', () => {
  it('is the same for a redelivery, different per player and game, and in [0, 1)', () => {
    expect(dropRollOf(GAME, WINNER)).toBe(dropRollOf(GAME, WINNER));
    expect(dropRollOf(GAME, WINNER)).not.toBe(dropRollOf(GAME, LOSER));
    const rolls = Array.from({ length: 500 }, (_, index) =>
      dropRollOf(`game-${String(index)}`, WINNER),
    );
    expect(rolls.every((roll) => roll >= 0 && roll < 1)).toBe(true);
    // Spread, not stuck: a fair roll puts roughly half below one half.
    const below = rolls.filter((roll) => roll < 0.5).length;
    expect(below).toBeGreaterThan(200);
    expect(below).toBeLessThan(300);
  });
});
