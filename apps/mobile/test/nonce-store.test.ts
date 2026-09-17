/**
 * The sealed pick between commit and reveal, and where it survives a cold
 * start (P63 · TASK-063).
 *
 * The mockKeychain is stood in for by a map behind the one module allowed to
 * import `expo-secure-store`, so what is asserted is the contract with it:
 * one entry per game and cycle, written on remember, read back only when
 * memory has nothing, removed on forget, and a corrupt entry treated as none.
 */

const mockKeychain = new Map<string, string>();

jest.mock('@/lib/session/secure-store', () => ({
  loadSealedPick: async (gameId: string, cycleNo: number) =>
    mockKeychain.get(`${gameId}:${String(cycleNo)}`) ?? null,
  saveSealedPick: async (gameId: string, cycleNo: number, json: string) => {
    mockKeychain.set(`${gameId}:${String(cycleNo)}`, json);
  },
  forgetSealedPick: async (gameId: string, cycleNo: number) => {
    mockKeychain.delete(`${gameId}:${String(cycleNo)}`);
  },
}));

import {
  forgetAllSealed,
  forgetSealed,
  recallSealed,
  rememberSealed,
  restoreSealed,
} from '@/lib/game/nonce-store';

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const SEALED = { pick: 'paper', nonce: 'c'.repeat(64) } as const;

describe('nonce-store', () => {
  beforeEach(() => {
    forgetAllSealed();
    mockKeychain.clear();
  });

  it('remembers a pick per game and cycle, and forgets it once revealed', async () => {
    await rememberSealed(GAME, 1, SEALED);
    expect(recallSealed(GAME, 1)).toStrictEqual(SEALED);
    expect(recallSealed(GAME, 2)).toBeUndefined();
    expect(mockKeychain.size).toBe(1);
    forgetSealed(GAME, 1);
    expect(recallSealed(GAME, 1)).toBeUndefined();
    await Promise.resolve();
    expect(mockKeychain.size).toBe(0);
  });

  it('survives a cold start through the mockKeychain', async () => {
    await rememberSealed(GAME, 3, SEALED);
    forgetAllSealed(); // the process was killed: memory is gone
    expect(recallSealed(GAME, 3)).toBeUndefined();
    expect(await restoreSealed(GAME, 3)).toStrictEqual(SEALED);
    // And is back in memory for the synchronous read the arena makes.
    expect(recallSealed(GAME, 3)).toStrictEqual(SEALED);
  });

  it('treats a corrupt or foreign entry as no pick', async () => {
    mockKeychain.set(`${GAME}:4`, '{not json');
    expect(await restoreSealed(GAME, 4)).toBeUndefined();
    mockKeychain.set(`${GAME}:5`, JSON.stringify({ pick: 'lizard', nonce: 'x' }));
    expect(await restoreSealed(GAME, 5)).toBeUndefined();
  });

  it('never lets a pick from one cycle answer for another', async () => {
    await rememberSealed(GAME, 2, SEALED);
    expect(await restoreSealed(GAME, 3)).toBeUndefined();
  });
});
