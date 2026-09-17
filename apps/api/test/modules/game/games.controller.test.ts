/**
 * `GamesController.view` — the one read a client renders from (P62 · TASK-062).
 *
 * The body must parse with the contracts wire schema the web and the app use
 * (`GameViewSchema`), and it must carry the three `rps.*` rows a client
 * renders by, read from `ConfigStore` rather than held anywhere as constants.
 */

import { GameViewSchema } from '@jeiger/contracts';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { GamesController } from '../../../src/modules/game/games.controller.js';
import type { GameService } from '../../../src/modules/game/game.service.js';
import type { EnvService } from '../../../src/env/env.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { RoomTokenPort } from '../../../src/modules/identity/tokens/room-token.port.js';
import type { RpsStandingsService } from '../../../src/modules/game/standings/rps-standings.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const EVENT = '5f2d0a44-8a3b-4c61-b2b7-9e6f4c3d2a10';
const CHALLENGER = '11111111-1111-4111-8111-111111111111';
const CHALLENGEE = '22222222-2222-4222-8222-222222222222';

const RULES: Record<string, unknown> = {
  'rps.render_mode': '2d',
  'rps.reminders': [10, 1],
  'rps.outage_grace_minutes': 45,
};

function principal(id: string): Principal {
  return { id } as Principal;
}

function build(overrides: { state?: string; currentCycle?: number; score?: object } = {}) {
  const game = {
    id: GAME,
    eventId: EVENT,
    challengerId: CHALLENGER,
    challengeeId: CHALLENGEE,
    bestOf: 3,
    state: overrides.state ?? 'InProgress',
    currentCycle: overrides.currentCycle ?? 1,
    score: overrides.score ?? { challenger: 0, challengee: 0 },
  };
  const games = {
    byId: async (id: string) => (id === GAME ? game : null),
    cycleView: async (_game: unknown, _seat: string, cycleNo: number) => ({
      cycleNo,
      opensAt: '2026-09-17T10:00:00.000Z',
      closesAt: '2026-09-17T10:30:00.000Z',
      committed: false,
      revealed: false,
    }),
  } as unknown as GameService;
  const env = { get: () => 'ws://colyseus:2567' } as unknown as EnvService;
  const config = {
    get: async (key: string) => {
      if (!(key in RULES)) throw new Error(`unexpected config read: ${key}`);
      return RULES[key];
    },
  } as unknown as ConfigStore;
  const tokens = {
    mint: async () => ({ token: 'jwt', expiresAt: new Date('2026-09-17T10:05:00.000Z') }),
  } as unknown as RoomTokenPort;
  const standings = {} as unknown as RpsStandingsService;
  return new GamesController(games, env, config, standings, tokens);
}

describe('GET /games/:gameId', () => {
  it('answers a body the client wire schema parses, with the rules from ConfigStore', async () => {
    const body = await build().view(principal(CHALLENGEE), { gameId: GAME });
    const parsed = GameViewSchema.parse(body);
    expect(parsed.seat).toBe('challengee');
    expect(parsed.rules).toStrictEqual({
      renderMode: '2d',
      reminders: [10, 1],
      outageGraceMinutes: 45,
    });
    expect(parsed.currentCycle?.cycleNo).toBe(1);
    expect(parsed.outcome).toBeUndefined();
  });

  it('names the outcome from the caller’s side once the match is decided', async () => {
    const controller = build({
      state: 'Finished',
      currentCycle: 0,
      score: { challenger: 2, challengee: 0 },
    });
    const winner = GameViewSchema.parse(
      await controller.view(principal(CHALLENGER), { gameId: GAME }),
    );
    const loser = GameViewSchema.parse(
      await controller.view(principal(CHALLENGEE), { gameId: GAME }),
    );
    expect(winner.outcome).toBe('win');
    expect(loser.outcome).toBe('loss');
    expect(winner.currentCycle).toBeUndefined();
  });

  it('is 404 for somebody who is not in the game', async () => {
    await expect(
      build().view(principal('33333333-3333-4333-8333-333333333333'), { gameId: GAME }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('route order (RPS-7, P64)', () => {
  it('declares GET history, me/stats and leaderboard before GET :gameId', () => {
    /*
     * P54's defect, asserted rather than remembered: Nest registers routes in
     * declaration order, so a literal segment beside a parameterised one is
     * only reachable if it comes first. With `:gameId` first, `/games/history`
     * would be a lookup of a game called "history" and 404 forever.
     */
    const methods = Object.getOwnPropertyNames(GamesController.prototype);
    for (const literal of ['history', 'stats', 'leaderboard']) {
      expect(methods.indexOf(literal)).toBeGreaterThanOrEqual(0);
      expect(methods.indexOf(literal)).toBeLessThan(methods.indexOf('view'));
    }
  });
});
