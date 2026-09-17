/**
 * `RpsResultListener` — a decided match recomputes both players (`RPS-7`; P64).
 *
 * The bus is at-least-once, so the same envelope is delivered twice and the
 * stats row must be the same row afterwards; a failing recompute is logged
 * and acknowledged, never rethrown, because the nightly job covers it.
 */

import type { DomainEventEnvelope } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { RpsResultListener } from '../../../src/modules/game/standings/rps-result.listener.js';
import type { RpsStandingsService } from '../../../src/modules/game/standings/rps-standings.service.js';
import { CHALLENGEE, CHALLENGER, GAME_ID } from './support/game-fakes.js';

function envelope(payload: Record<string, unknown>): DomainEventEnvelope {
  return {
    id: 'env-64',
    name: 'rps.result',
    actor: { type: 'system' },
    subject: { type: 'game', id: GAME_ID },
    payload: { gameId: GAME_ID, ...payload },
  } as DomainEventEnvelope;
}

describe('RpsResultListener', () => {
  it('recomputes the winner and the loser, and again on a redelivery', async () => {
    const recomputeFor = vi.fn(async (ids: readonly string[]) => ids.map((userId) => ({ userId })));
    const listener = new RpsResultListener({ recomputeFor } as unknown as RpsStandingsService);
    const message = envelope({ winnerId: CHALLENGER, loserId: CHALLENGEE, byForfeit: false });

    expect(await listener.handle(message)).toEqual([CHALLENGER, CHALLENGEE]);
    expect(await listener.handle(message)).toEqual([CHALLENGER, CHALLENGEE]);
    expect(recomputeFor).toHaveBeenCalledTimes(2);
    expect(recomputeFor).toHaveBeenLastCalledWith([CHALLENGER, CHALLENGEE]);
  });

  it('ignores an envelope that names nobody', async () => {
    const recomputeFor = vi.fn();
    const listener = new RpsResultListener({ recomputeFor } as unknown as RpsStandingsService);
    expect(await listener.handle(envelope({}))).toEqual([]);
    expect(recomputeFor).not.toHaveBeenCalled();
  });

  it('acknowledges a failed recompute rather than rethrowing', async () => {
    const recomputeFor = vi.fn(async () => {
      throw new Error('pool exhausted');
    });
    const listener = new RpsResultListener({ recomputeFor } as unknown as RpsStandingsService);
    await expect(
      listener.handle(envelope({ winnerId: CHALLENGER, loserId: CHALLENGEE })),
    ).resolves.toEqual([]);
  });
});
